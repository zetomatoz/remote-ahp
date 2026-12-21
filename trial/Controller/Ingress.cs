using System.Text.Json.Nodes;

namespace RemoteAHP.Trial;

// Expose only the Agent Host port, then verify the effective policy returned by ACA.
public sealed partial class SandboxTrial
{
    private string ConfigureIngress(string tenant, string principal, string suffix)
    {
        Phase("Restricting private ingress to the signed-in developer");
        var url = $"{TrialAzure.ManagementUrl}/subscriptions/{sub}/resourceGroups/{rg}" +
            $"/sandboxGroups/{group}/sandboxes/{sid}/ports";

        JsonArray Ports() => Az("rest", "--resource", TrialAzure.ManagementAudience,
            "-m", "get", "-u", url + TrialAzure.PortApi)["ports"]!.AsArray();

        Check(Ports().Count == 0);
        var entra = new JsonObject
        {
            ["enabled"] = true,
            ["tenantIds"] = new JsonArray(tenant),
            ["objectIds"] = new JsonArray(principal)
        };
        var body = new JsonObject
        {
            ["port"] = TrialAzure.AgentPort,
            ["protocol"] = "Http",
            ["auth"] = new JsonObject { ["anonymous"] = false, ["entraId"] = entra }
        };

        Az("rest", "--resource", TrialAzure.ManagementAudience, "-m", "post",
            "-u", url + "/add" + TrialAzure.PortApi, "--body", body.ToJsonString());

        var port = Ports().Single()!;
        var auth = port["auth"]!;
        var actual = auth["entraId"]!;
        Check((int)port["port"]! == TrialAzure.AgentPort && !(bool)auth["anonymous"]! &&
            (bool?)auth["github"]?["enabled"] != true && (bool)actual["enabled"]! &&
            JsonNode.DeepEquals(actual["tenantIds"], entra["tenantIds"]) &&
            JsonNode.DeepEquals(actual["objectIds"], entra["objectIds"]) &&
            !(actual["emails"]?.AsArray().Count > 0) && !(actual["emailSuffixes"]?.AsArray().Count > 0));

        var uri = new Uri(port["url"]!.ToString());
        Check(uri.Scheme == Uri.UriSchemeHttps && uri.IsDefaultPort &&
            uri.Host.EndsWith("." + suffix, StringComparison.Ordinal) && uri.UserInfo == "");
        return uri.Host;
    }

    private string BuildRelay()
    {
        Phase("Building relay");
        if (OperatingSystem.IsWindows())
            throw new PlatformNotSupportedException();

        Check(!Directory.Exists(dir));
        Directory.CreateDirectory(dir, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
        Run("dotnet", "publish", "relay.cs", "-o", Local("out"), "--nologo");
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
        Param("location", TrialAzure.Region);
        Param("subnetId", subnetId);
        Param("ip", ip);
        Param("host", host);
        Param("bundle", bundle);

        var parameters = new JsonObject { ["parameters"] = inputs };
        File.WriteAllText(Local("deployment.json"), parameters.ToJsonString());
        Az("deployment", "group", "create", "-g", rg, "-n", deployment,
            "--template-file", "client.bicep", "--parameters", "@" + Local("deployment.json"));

        var aci = Az("container", "show", "-g", rg, "-n", client);
        Check(aci["tags"]!["acawssRun"]!.ToString() == run &&
            aci["subnetIds"]!.AsArray().Single()!["id"]!.ToString().Equals(subnetId, StringComparison.OrdinalIgnoreCase) &&
            aci["ipAddress"]?["type"]?.ToString() != "Public" &&
            aci["containers"]![0]!["instanceView"]!["currentState"]!["state"]!.ToString() == "Running");

        var session = new JsonObject
        {
            ["trial"] = new JsonObject { ["host"] = host, ["ip"] = ip, ["sandbox_id"] = sid }
        };
        File.WriteAllText(Local("sessions.json"), session.ToJsonString());
        File.WriteAllText(Local("relay.id"), aci["id"]!.ToString());
    }
}
