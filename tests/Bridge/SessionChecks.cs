using System.Net;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Text.Json;
using RemoteAHP.Integrations;
using RemoteAHP.Sessions;

namespace RemoteAHP.Checks;

internal static class SessionChecks
{
    static void CheckPrivateFile(string path)
    {
        if (OperatingSystem.IsWindows())
        {
            using var identity = WindowsIdentity.GetCurrent();
            var acl = new FileInfo(path).GetAccessControl();
            var rules = acl.GetAccessRules(true, true, typeof(SecurityIdentifier));
            if (!acl.AreAccessRulesProtected || rules.Count != 1 ||
                rules[0] is not FileSystemAccessRule rule || rule.AccessControlType != AccessControlType.Allow ||
                !rule.IdentityReference.Equals(identity.User)) throw new InvalidOperationException();
        }
        else if (File.GetUnixFileMode(path) != (UnixFileMode.UserRead | UnixFileMode.UserWrite))
            throw new InvalidOperationException();
    }

    public static void CheckMap()
    {
        const string row = """
            {"sandbox_id":"aaaaaaaa-1111-4111-8111-111111111111","host":"fix--8080.env.eastus2.azurecontainerapps.io","ip":"10.203.1.4"}
            """;
        var map = "{\"fix\":" + row + "}";
        var selected = SessionResolver.Resolve(Encoding.UTF8.GetBytes(map), "fix");
        if (!selected.Ip.Equals(IPAddress.Parse("10.203.1.4"))) throw new InvalidOperationException();

        var differentHost = row.Replace("fix--", "other--");
        var differentId = row.Replace("aaaaaaaa", "bbbbbbbb");
        string WithOther(string other) => "{\"fix\":" + row + ",\"other\":" + other + "}";
        var valid = WithOther(differentHost.Replace("aaaaaaaa", "bbbbbbbb"));
        var other = SessionResolver.Resolve(Encoding.UTF8.GetBytes(valid), "other");
        if (other.Host != "other--8080.env.eastus2.azurecontainerapps.io")
            throw new InvalidOperationException("Selected the wrong session.");

        foreach (var invalid in new[]
        {
            map.Replace("10.203.1.4", "127.0.0.1"),
            map.Replace("azurecontainerapps.io", "example.org"),
            WithOther(differentHost), // Duplicate ID alone, after the requested alias.
            WithOther(differentId)    // Duplicate host alone.
        })
        {
            try
            {
                SessionResolver.Resolve(Encoding.UTF8.GetBytes(invalid), "fix");
                throw new InvalidOperationException("Accepted an invalid session map.");
            }
            catch (InvalidDataException) { }
        }
    }

    public static void CheckFiles(string address)
    {
        var token = Convert.ToHexString(RandomNumberGenerator.GetBytes(32));
        using var profile = new MemoryStream();
        VSCodeProfile.Write(profile, address, token);
        using var settings = JsonDocument.Parse(profile.ToArray());
        var remote = settings.RootElement.GetProperty("chat.remoteAgentHosts")[0];

        var dir = Directory.CreateTempSubdirectory("endpoint test-");
        var path = Path.Combine(dir.FullName, "endpoint.json");

        try
        {
            EndpointFile.Create(path, address, token);
            try
            {
                EndpointFile.Create(path, address, "replacement");
                throw new InvalidOperationException("Overwrote an existing endpoint file.");
            }
            catch (IOException) { }

            CheckPrivateFile(path);
            using var json = JsonDocument.Parse(File.ReadAllBytes(path));
            var endpoint = new Uri(json.RootElement.GetProperty("url").GetString()!);
            if (endpoint.AbsoluteUri != remote.GetProperty("address").GetString() + "/?tkn=" +
                remote.GetProperty("connectionToken").GetString()) throw new InvalidDataException();
        }
        finally
        {
            dir.Delete(true);
        }
    }
}
