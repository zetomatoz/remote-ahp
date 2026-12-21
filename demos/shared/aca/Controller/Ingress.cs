using System.Text.Json.Nodes;

namespace RemoteAHP.Demo;

// Expose only the Agent Host port, then verify the effective policy returned by ACA.
public sealed partial class SandboxDemo
{
    private string ConfigureIngress(string tenant, string principal, string suffix)
    {
        Phase("Restricting ingress to the signed-in developer");
        var url = $"{DemoAzure.ManagementUrl}/subscriptions/{sub}/resourceGroups/{rg}" +
            $"/sandboxGroups/{group}/sandboxes/{sid}/ports";

        JsonArray Ports() => Az("rest", "--resource", DemoAzure.ManagementAudience,
            "-m", "get", "-u", url + DemoAzure.PortApi)["ports"]!.AsArray();

        Check(Ports().Count == 0);
        var entra = new JsonObject
        {
            ["enabled"] = true,
            ["tenantIds"] = new JsonArray(tenant),
            ["objectIds"] = new JsonArray(principal)
        };
        var body = new JsonObject
        {
            ["port"] = DemoAzure.AgentPort,
            ["protocol"] = "Http",
            ["auth"] = new JsonObject { ["anonymous"] = false, ["entraId"] = entra }
        };

        Az("rest", "--resource", DemoAzure.ManagementAudience, "-m", "post",
            "-u", url + "/add" + DemoAzure.PortApi, "--body", body.ToJsonString());

        var port = Ports().Single()!;
        var auth = port["auth"]!;
        var actual = auth["entraId"]!;
        Check((int)port["port"]! == DemoAzure.AgentPort && !(bool)auth["anonymous"]! &&
            (bool?)auth["github"]?["enabled"] != true && (bool)actual["enabled"]! &&
            JsonNode.DeepEquals(actual["tenantIds"], entra["tenantIds"]) &&
            JsonNode.DeepEquals(actual["objectIds"], entra["objectIds"]) &&
            !(actual["emails"]?.AsArray().Count > 0) && !(actual["emailSuffixes"]?.AsArray().Count > 0));

        var uri = new Uri(port["url"]!.ToString());
        Check(uri.Scheme == Uri.UriSchemeHttps && uri.IsDefaultPort &&
            uri.Host.EndsWith("." + suffix, StringComparison.Ordinal) && uri.UserInfo == "");
        return uri.Host;
    }
}
