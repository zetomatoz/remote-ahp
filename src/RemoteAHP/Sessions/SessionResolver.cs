using System.Net;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace RemoteAHP.Sessions;

/// <summary>Validates the whole ACA session map before selecting a private destination.</summary>
internal static class SessionResolver
{
    private const string SandboxId = "sandbox_id";
    private const string Host = "host";
    private const string Address = "ip";
    private const string SessionName = @"\A[a-z0-9][a-z0-9-]{0,62}\z";

    // Only this Azure domain may receive a sandbox ingress bearer. Other platforms
    // use DirectServer, which never obtains a token from Azure Identity.
    private static readonly string SandboxHostname =
        @"\A(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.){2,}" + Regex.Escape(AzureEndpoints.SandboxDomain) + @"\z";

    public static string DefaultPath => Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".config", "remote-ahp", "sessions.json");

    internal static void ValidateHost(string host)
    {
        if (host.Length > 253 || !Regex.IsMatch(host, SandboxHostname, RegexOptions.NonBacktracking))
            throw new InvalidDataException("Invalid ACA hostname.");
    }

    /// <summary>Only accept canonical private IPv4 addresses, including when passed on the CLI.</summary>
    public static (string Host, IPAddress Ip) Destination(string host, string address)
    {
        ValidateHost(host);
        var ip = IPAddress.Parse(address);
        if (ip.ToString() != address || ip.GetAddressBytes() is not
            ([10, _, _, _] or [172, >= 16 and <= 31, _, _] or [192, 168, _, _]))
            throw new InvalidDataException("Expected a private IPv4 address.");

        return (host, ip);
    }

    /// <summary>Reject duplicate aliases, hosts or sandbox IDs, even in unselected entries.</summary>
    public static (string Host, IPAddress Ip) Resolve(byte[] data, string name)
    {
        using var map = JsonDocument.Parse(data, new JsonDocumentOptions { AllowDuplicateProperties = false });
        var hosts = new HashSet<string>();
        var ids = new HashSet<Guid>();
        (string Host, IPAddress Ip)? selected = null;

        foreach (var row in map.RootElement.EnumerateObject())
        {
            var entry = row.Value;
            if (!Regex.IsMatch(row.Name, SessionName) ||
                entry.EnumerateObject().Count() != 3 ||
                !ids.Add(entry.GetProperty(SandboxId).GetGuid()))
                throw new InvalidDataException("Invalid session entry.");

            var target = Destination(entry.GetProperty(Host).GetString()!, entry.GetProperty(Address).GetString()!);
            if (!hosts.Add(target.Host))
                throw new InvalidDataException("Duplicate session host.");

            // Keep validating the remaining entries even after finding the requested alias.
            if (row.Name == name)
                selected = target;
        }

        return selected ?? throw new KeyNotFoundException("Unknown session.");
    }
}
