using System.Text.Json.Nodes;

namespace RemoteAHP.Demo;

public sealed partial class SandboxDemo
{
    private string BuildRelay()
    {
        Phase("Building relay");
        Run("dotnet", "publish", Asset("../shared/aca/private-networking/relay.cs"), "-o", Local("out"), "--nologo");
        Run("tar", "-czf", Local("bundle.tar.gz"), "-C", Local("out"),
            "relay.dll", "relay.deps.json", "relay.runtimeconfig.json");

        return Convert.ToBase64String(File.ReadAllBytes(Local("bundle.tar.gz")));
    }

    private void DeployRelay(string subnetId, string ip, string host, string bundle)
    {
        Phase("Starting disposable private VNet relay");
        var inputs = new JsonObject();
        void Param(string key, string value) => inputs[key] = new JsonObject { ["value"] = value };

        Param("runId", run);
        Param("location", DemoAzure.Region);
        Param("subnetId", subnetId);
        Param("ip", ip);
        Param("host", host);
        Param("bundle", bundle);

        var parameters = new JsonObject { ["parameters"] = inputs };
        File.WriteAllText(Local("deployment.json"), parameters.ToJsonString());
        Az("deployment", "group", "create", "-g", rg, "-n", deployment,
            "--template-file", Asset("../shared/aca/private-networking/client.bicep"), "--parameters", "@" + Local("deployment.json"));

        var aci = Az("container", "show", "-g", rg, "-n", client);
        Check(aci["tags"]!["acawssRun"]!.ToString() == run &&
            aci["subnetIds"]!.AsArray().Single()!["id"]!.ToString().Equals(subnetId, StringComparison.OrdinalIgnoreCase) &&
            aci["ipAddress"]?["type"]?.ToString() != "Public" &&
            aci["containers"]![0]!["instanceView"]!["currentState"]!["state"]!.ToString() == "Running");

        File.WriteAllText(Local("relay.id"), aci["id"]!.ToString());
    }
}
