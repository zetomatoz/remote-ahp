using System.Net;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace RemoteAHP.Sessions;

internal static class SessionResolver
{
    public static (string Host, IPAddress Ip) Destination(string host, string address)
    {
        if (host.Length > 253 || !Regex.IsMatch(host,
            @"\A(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.){2,}azurecontainerapps\.io\z",
            RegexOptions.NonBacktracking)) throw new InvalidDataException();
        var ip = IPAddress.Parse(address);
        if (ip.ToString() != address || ip.GetAddressBytes() is not
            ([10, _, _, _] or [172, >= 16 and <= 31, _, _] or [192, 168, _, _]))
            throw new InvalidDataException();
        return (host, ip);
    }

    public static (string Host, IPAddress Ip) Resolve(byte[] data, string name)
    {
        using var map = JsonDocument.Parse(data, new JsonDocumentOptions { AllowDuplicateProperties = false });
        var hosts = new HashSet<string>();
        var ids = new HashSet<Guid>();
        var targets = new Dictionary<string, (string, IPAddress)>();
        foreach (var row in map.RootElement.EnumerateObject())
        {
            var entry = row.Value;
            if (!Regex.IsMatch(row.Name, @"\A[a-z0-9][a-z0-9-]{0,62}\z") ||
                entry.EnumerateObject().Count() != 3 ||
                !ids.Add(entry.GetProperty("sandbox_id").GetGuid())) throw new InvalidDataException();
            var target = Destination(entry.GetProperty("host").GetString()!, entry.GetProperty("ip").GetString()!);
            if (!hosts.Add(target.Host)) throw new InvalidDataException();
            targets.Add(row.Name, target);
        }
        return targets[name];
    }
}
