using System.Net;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;

namespace RemoteAHP.Demo;

// Read-only checks before provisioning resources in an existing test environment.
public sealed partial class SandboxDemo
{
    private sealed record PrivateNetwork(string IngressIp, string ModelIp, string SubnetId);
    private sealed record Foundation(string Domain, string IdentityId, string Principal, PrivateNetwork? Network);

    private string VerifyScope()
    {
        var groupPattern = privateNetworking ? @"\Aacawss-sg-[a-z0-9]{13}\z" : @"\A[a-z][a-z0-9-]{1,62}\z";
        Check(Regex.IsMatch(run, @"\A[a-f0-9]{12}\z") && Regex.IsMatch(account, @"\A[a-z][a-z0-9]{2,40}\z")
            && Regex.IsMatch(group, groupPattern) && Regex.IsMatch(rg, @"\A[A-Za-z0-9_.-]+\z"));
        var active = Parse(Run("az", "account", "show", "-o", "json"));
        Check(active["id"]!.ToString() == sub && active["environmentName"]!.ToString() == "AzureCloud");
        return active["tenantId"]!.ToString();
    }

    private Foundation VerifyFoundation()
    {
        var access = privateNetworking ? "Disabled" : "Enabled";
        Phase("Verifying sandbox group");
        var resource = Az("resource", "show", "-g", rg, "-n", group,
            "--resource-type", "Microsoft.App/sandboxGroups", "--api-version", DemoAzure.ResourceApi);
        var props = resource["properties"]!;
        Check(resource["location"]!.ToString() == DemoAzure.Region);
        var suffix = DemoAzure.PublicDomain;
        if (privateNetworking)
        {
            suffix = props["defaultDomain"]!.ToString();
            Check(props["publicNetworkAccess"]!.ToString() == "Disabled" &&
                suffix.EndsWith(DemoAzure.SandboxDomain, StringComparison.Ordinal));
        }
        else
        {
            // Unlinked groups use regional public ingress and omit environment-specific fields.
            Check(props["environmentId"] == null && props["defaultDomain"] == null &&
                props["publicNetworkAccess"]?.ToString() is null or "Enabled");
        }

        Phase("Verifying Foundry and managed identity");
        var foundry = Az("cognitiveservices", "account", "show", "-g", rg, "-n", account);
        var identity = Az("identity", "show", "-g", rg, "-n", account);

        Check(foundry["properties"]!["publicNetworkAccess"]!.ToString() == access &&
            (bool)foundry["properties"]!["disableLocalAuth"]! && foundry["tags"]!["acaTaskDemo"]!.ToString() == account &&
            identity["tags"]!["acaTaskDemo"]!.ToString() == account);
        var network = privateNetworking ? VerifyPrivateNetwork(props["environmentId"]!.ToString(), foundry["id"]!.ToString()) : null;
        var principal = Guid.Parse(Run("az", "ad", "signed-in-user", "show", "--query", "id", "-o", "tsv")).ToString();

        Check(Rows().Count == 0);
        if (privateNetworking) Check(Clients().Count == 0 && Deployments().Count == 0);
        return new Foundation(suffix, identity["id"]!.ToString(), principal, network);
    }

    private PrivateNetwork VerifyPrivateNetwork(string env, string model)
    {
        Phase("Verifying private foundation");
        var network = Output("acawss-network");
        Check(network["sandboxGroup"]!["value"]!.ToString() == group &&
            Output("acawss-sandbox")["sandboxGroup"]!["value"]!.ToString() == group);
        Check(env.Equals(network["environmentId"]!["value"]!.ToString(), StringComparison.OrdinalIgnoreCase));
        var environment = Az("resource", "show", "--ids", env, "--api-version", DemoAzure.ResourceApi)["properties"]!;
        Check(environment["publicNetworkAccess"]!.ToString() == "Disabled" && environment["environmentMode"]!.ToString() == "Express");
        return new PrivateNetwork(Address(DemoAzure.PrivateEndpoint, env), Address(account, model),
            network["probeSubnetId"]!["value"]!.ToString());
    }

    private string Address(string name, string expected)
    {
        var pe = Az("network", "private-endpoint", "show", "-g", rg, "-n", name);
        Check(pe["privateLinkServiceConnections"]!.AsArray().Any(x =>
            x!["privateLinkServiceConnectionState"]!["status"]!.ToString() == "Approved" &&
            string.Equals(x["privateLinkServiceId"]!.ToString(), expected, StringComparison.OrdinalIgnoreCase)));

        var entries = Az("network", "nic", "show", "--ids", pe["networkInterfaces"]![0]!["id"]!.ToString())["ipConfigurations"]!.AsArray();
        var match = entries.Single(x => name == DemoAzure.PrivateEndpoint ||
            x!["privateLinkConnectionProperties"]?["fqdns"]?.AsArray().Any(d => d!.ToString() == domain) == true);

        var value = match!["privateIPAddress"]!.ToString();
        Check(IPAddress.Parse(value).GetAddressBytes() is [10, 203, _, _]);
        return value;
    }
}
