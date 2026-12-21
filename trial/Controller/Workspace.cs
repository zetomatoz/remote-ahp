using System.Security.Cryptography;
using System.Text.Json.Nodes;

namespace RemoteAHP.Trial;

// Bootstrap downloads are permitted only until the narrower inference policy is installed.
public sealed partial class SandboxTrial
{
    private void CreateSandbox()
    {
        Phase("Starting isolated sandbox");
        var manifest = File.ReadAllText("sandbox.yaml") +
            $"\nlabels:\n  trial: \"{label}\"\ncustomerVnetConnectionName: \"{account}\"\n";
        File.WriteAllText(Local("manifest.yaml"), manifest);

        // An interrupted apply can leave resources behind even if the CLI reports failure.
        created = true;
        Sandbox("apply", "--file", Local("manifest.yaml"));
        var fresh = Rows().Single()!;
        Check(fresh["labels"]!["trial"]!.ToString() == label);
        sid = Guid.Parse(fresh["id"]!.ToString()).ToString();

        Remote("mkdir -m 700 /opt/acawss");
        Sandbox("egress", "set", "--id", sid, "--default", "Deny",
            "--rule", "mcr.microsoft.com:Allow",
            "--rule", "*.data.mcr.microsoft.com:Allow",
            "--rule", "update.code.visualstudio.com:Allow",
            "--rule", "vscode.download.prss.microsoft.com:Allow",
            "--rule", "api.nuget.org:Allow");
    }

    private void StageWorkspace()
    {
        Phase("Staging VS Code and .NET fixture");
        if (OperatingSystem.IsWindows())
            throw new PlatformNotSupportedException();

        var key = Local("host.key");
        File.WriteAllText(key, Convert.ToHexString(RandomNumberGenerator.GetBytes(32)));
        File.SetUnixFileMode(key, UnixFileMode.UserRead | UnixFileMode.UserWrite);

        string[] files =
        [
            "stage-code.sh", key, "setup.sh", "start.sh",
            "../Directory.Packages.props", "fixture/AccessTests.cs", "fixture/Sample.csproj"
        ];
        foreach (var file in files)
            Sandbox("fs", "write", "--id", sid!, "--path", "/opt/acawss/" + Path.GetFileName(file), "--file", file);

        Remote("cd /opt/acawss && (nohup bash -c 'bash setup.sh; echo $? >status' >setup.log 2>&1 </dev/null & echo started)");
        for (int attempt = 0; attempt < 75; attempt++)
        {
            Thread.Sleep(TimeSpan.FromSeconds(4));
            var status = Remote("cd /opt/acawss; cat status 2>/dev/null || echo waiting");
            if (status == "waiting")
                continue;

            Check(status == "0");
            return;
        }

        throw new TimeoutException("Workspace setup timed out.");
    }

    private void ConfigureInference(string identityId, string modelIp)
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
        rule["match"]!["path"] = TrialAzure.ResponsesPath;
        var identity = rule["action"]!["headers"]![1]!["valueRef"]!["managedIdentityRef"]!;
        identity["resource"] = TrialAzure.ModelAudience;
        identity["identityResourceId"] = identityId;

        File.WriteAllText(Local("policy.json"), policy.ToJsonString());
        Sandbox("egress", "apply", "--id", sid!, "--file", Local("policy.json"));
        Thread.Sleep(TimeSpan.FromSeconds(5));

        var resolutions = Remote("docker exec acawss-dotnet getent ahostsv4 " + domain).Split('\n');
        Check(resolutions.All(row => row.Split(' ')[0] == modelIp));
        Check(Remote("cd /opt/acawss && bash start.sh") == "Agent Host ready");
    }
}
