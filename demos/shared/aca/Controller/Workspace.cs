using System.Security.Cryptography;
using System.Text.Json.Nodes;

namespace RemoteAHP.Demo;

// Bootstrap downloads are permitted only until the narrower inference policy is installed.
public sealed partial class SandboxDemo
{
    private void CreateSandbox()
    {
        Phase("Starting isolated sandbox");
        var manifest = File.ReadAllText(Asset("../shared/aca/sandbox.yaml")) +
            $"\nlabels:\n  demo: \"{RunId}\"\n";
        if (privateNetworking) manifest += $"customerVnetConnectionName: \"{account}\"\n";
        File.WriteAllText(Local("manifest.yaml"), manifest);

        // An interrupted apply can leave resources behind even if the CLI reports failure.
        created = true;
        Sandbox("apply", "--file", Local("manifest.yaml"));
        var fresh = Rows().Single()!;
        Check(fresh["labels"]!["demo"]!.ToString() == RunId);
        sid = Guid.Parse(fresh["id"]!.ToString()).ToString();

        Remote("mkdir -m 700 /opt/acawss");
        var hosts = File.ReadAllLines(Asset("bootstrap-hosts.txt"));
        var rules = hosts.SelectMany(host => new[] { "--rule", host + ":Allow" });
        Sandbox(["egress", "set", "--id", sid, "--default", "Deny", .. rules]);
    }

    private void StageWorkspace()
    {
        Phase("Staging Agent Host and .NET fixture");
        if (OperatingSystem.IsWindows())
            throw new PlatformNotSupportedException();

        var key = Local("host.key");
        File.WriteAllText(key, Convert.ToHexString(RandomNumberGenerator.GetBytes(32)));
        File.SetUnixFileMode(key, UnixFileMode.UserRead | UnixFileMode.UserWrite);

        List<string> files =
        [
            "stage-host.sh", key, "setup.sh", "start.sh",
            "../../Directory.Packages.props", "../shared/fixture/AccessTests.cs", "../shared/fixture/Sample.csproj"
        ];
        if (privateNetworking) files.Add("resolve.sh");
        foreach (var file in files)
            Sandbox("fs", "write", "--id", sid!, "--path", "/opt/acawss/" + Path.GetFileName(file), "--file", Asset(file));

        Remote("cd /opt/acawss && (nohup bash -c 'bash setup.sh; echo $? >status' >setup.log 2>&1 </dev/null & echo started)");
        for (int attempt = 0; attempt < 75; attempt++)
        {
            Delay(TimeSpan.FromSeconds(4));
            var status = Remote("cd /opt/acawss; cat status 2>/dev/null || echo waiting");
            if (status == "waiting")
                continue;

            Check(status == "0");
            return;
        }

        throw new TimeoutException("Workspace setup timed out.");
    }

    private void ConfigureInference(string identityId, string? modelIp)
    {
        Phase("Applying managed identity to the Foundry Responses route");
        var policy = Parse("""
            {
              "defaultAction": "Deny",
              "trafficInspection": "Full",
              "rules": [{
                "match": { "methods": ["POST"] },
                "action": {
                  "type": "Transform",
                  "headers": [
                    { "name": "api-key", "operation": "Remove" },
                    { "name": "Authorization", "operation": "Set",
                      "valueRef": { "managedIdentityRef": { "type": "UserAssigned", "format": "Bearer {value}" } } }
                  ]
                }
              }]
            }
            """);

        var rule = policy["rules"]![0]!;
        rule["match"]!["host"] = domain;
        rule["match"]!["path"] = DemoAzure.ResponsesPath;
        var identity = rule["action"]!["headers"]![1]!["valueRef"]!["managedIdentityRef"]!;
        identity["resource"] = DemoAzure.ModelAudience;
        identity["identityResourceId"] = identityId;

        File.WriteAllText(Local("policy.json"), policy.ToJsonString());
        Sandbox("egress", "apply", "--id", sid!, "--file", Local("policy.json"));
        Delay(TimeSpan.FromSeconds(5));

        if (modelIp != null)
        {
            var resolutions = Remote($"bash /opt/acawss/resolve.sh {domain}").Split('\n');
            Check(resolutions.Length == 1 && resolutions[0] == modelIp);
        }
        Check(Remote("cd /opt/acawss && bash start.sh") == "Agent Host ready");
    }
}
