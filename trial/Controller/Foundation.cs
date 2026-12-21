using System.Net;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;

namespace RemoteAHP.Trial;

// Read-only checks before provisioning resources in an existing private test environment.
public sealed partial class SandboxTrial
{
    private sealed record Foundation(
        string Domain, string IngressIp, string ModelIp, string IdentityId, string Principal, string SubnetId);

    private string VerifyScope()
    {
        Check(Regex.IsMatch(run, @"\A[a-f0-9]{12}\z") && Regex.IsMatch(account, @"\A[a-z][a-z0-9]{2,40}\z")
            && Regex.IsMatch(group, @"\Aacawss-sg-[a-z0-9]{13}\z") && Regex.IsMatch(rg, @"\A[A-Za-z0-9_.-]+\z"));
        var active = Parse(Run("az", "account", "show", "-o", "json"));
        Check(active["id"]!.ToString() == sub && active["environmentName"]!.ToString() == "AzureCloud");
        return active["tenantId"]!.ToString();
    }

    private Foundation VerifyFoundation()
    {
        Phase("Verifying private foundation");
        var network = Output("acawss-network");
        Check(network["sandboxGroup"]!["value"]!.ToString() == group &&
            Output("acawss-sandbox")["sandboxGroup"]!["value"]!.ToString() == group);
        var resource = Az("resource", "show", "-g", rg, "-n", group,
            "--resource-type", "Microsoft.App/sandboxGroups", "--api-version", TrialAzure.ResourceApi);
        var props = resource["properties"]!;
        var env = network["environmentId"]!["value"]!.ToString();
        var suffix = props["defaultDomain"]!.ToString();

        Check(resource["location"]!.ToString() == TrialAzure.Region && props["publicNetworkAccess"]!.ToString() == "Disabled" &&
            props["environmentId"]!.ToString().Equals(env, StringComparison.OrdinalIgnoreCase) &&
            suffix.EndsWith(TrialAzure.SandboxDomain, StringComparison.Ordinal));

        var environment = Az("resource", "show", "--ids", env, "--api-version", TrialAzure.ResourceApi)["properties"]!;
        Check(environment["publicNetworkAccess"]!.ToString() == "Disabled" && environment["environmentMode"]!.ToString() == "Express");
        var ip = Address(TrialAzure.PrivateEndpoint, env);

        Phase("Verifying private Foundry and managed identity");
        var foundry = Az("cognitiveservices", "account", "show", "-g", rg, "-n", account);
        var identity = Az("identity", "show", "-g", rg, "-n", account);

        Check(foundry["properties"]!["publicNetworkAccess"]!.ToString() == "Disabled" &&
            (bool)foundry["properties"]!["disableLocalAuth"]! && foundry["tags"]!["acaTaskTrial"]!.ToString() == account &&
            identity["tags"]!["acaTaskTrial"]!.ToString() == account);
        var modelIp = Address(account, foundry["id"]!.ToString());
        var principal = Guid.Parse(Run("az", "ad", "signed-in-user", "show", "--query", "id", "-o", "tsv")).ToString();

        Check(Rows().Count == 0 && Clients().Count == 0 && Deployments().Count == 0);
        return new Foundation(suffix, ip, modelIp, identity["id"]!.ToString(), principal,
            network["probeSubnetId"]!["value"]!.ToString());
    }

    private string Address(string name, string expected)
    {
        var pe = Az("network", "private-endpoint", "show", "-g", rg, "-n", name);
        Check(pe["privateLinkServiceConnections"]!.AsArray().Any(x =>
            x!["privateLinkServiceConnectionState"]!["status"]!.ToString() == "Approved" &&
            string.Equals(x["privateLinkServiceId"]!.ToString(), expected, StringComparison.OrdinalIgnoreCase)));

        var entries = Az("network", "nic", "show", "--ids", pe["networkInterfaces"]![0]!["id"]!.ToString())["ipConfigurations"]!.AsArray();
        var match = entries.Single(x => name == TrialAzure.PrivateEndpoint ||
            x!["privateLinkConnectionProperties"]?["fqdns"]?.AsArray().Any(d => d!.ToString() == domain) == true);

        var value = match!["privateIPAddress"]!.ToString();
        Check(IPAddress.Parse(value).GetAddressBytes() is [10, 203, _, _]);
        return value;
    }
}
