using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text.Json;
using RemoteAHP.Integrations;

namespace RemoteAHP.IntegrationTests.Bridge;

public class EndpointFileTests
{
    internal static void CheckPrivateFile(string path)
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

    [Test]
    public async Task EndpointMatchesProfileAndCannotBeOverwritten()
    {
        const string address = "ws://127.0.0.1:4321";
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
            await Assert.That(() => EndpointFile.Create(path, address, "replacement")).Throws<IOException>();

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
