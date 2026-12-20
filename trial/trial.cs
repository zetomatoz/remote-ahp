#:property PublishAot=false
#:property SelfContained=true
#:property RuntimeFrameworkVersion=10.0.16

using System.Diagnostics;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using System.Security.Cryptography;
using System.Net;

if (args is not (["up"] or ["down", _] or ["evidence", _] or ["check"]))
{
    Console.WriteLine("From trial/: dotnet run --file trial.cs -- check | up | evidence RUN | down RUN");
    return 2;
}
string Env(string key) => Environment.GetEnvironmentVariable(key) ?? throw new ArgumentException(key);
var sub = Guid.Parse(Env("SUBSCRIPTION")).ToString();
var group = Env("GROUP");
var rg = Env("RG");
var account = Env("FOUNDRY");
var run = args.Length > 1 ? args[1] : Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(6));
var client = "acawss-pair-" + run;
var deployment = "ahp-" + run;
var dir = Path.Combine(Path.GetTempPath(), deployment);
var stage = "scope verification";
var domain = account + ".services.ai.azure.com";
var label = run + "-ahp";
const string path = "/openai/v1/responses";
string? sid = null;
bool created = false;

void Check(bool ok) { if (!ok) throw new InvalidOperationException(stage); }
string Run(string file, params string[] words)
{
    var start = new ProcessStartInfo(file) { RedirectStandardOutput = true, RedirectStandardError = true, UseShellExecute = false };
    foreach (var word in words) start.ArgumentList.Add(word);
    start.Environment["AZURE_LOGGING_ENABLE_LOG_FILE"] = "false";
    using var process = Process.Start(start)!;
    var stdout = process.StandardOutput.ReadToEndAsync();
    var stderr = process.StandardError.ReadToEndAsync();
    if (!process.WaitForExit(420000)) { process.Kill(true); throw new TimeoutException(); }
    if (process.ExitCode != 0)
    {
        var code = Regex.Match(stderr.Result, @"\b(?:[A-Z][A-Za-z]+(?:Failed|Error|Forbidden|NotFound)|AADSTS\d+)\b");
        Console.Error.WriteLine($"{file} {words[0]} exit {process.ExitCode} {code.Value}");
        throw new IOException();
    }
    return stdout.Result.Trim();
}
JsonNode Parse(string text) => JsonNode.Parse(text)!;
JsonNode Az(params string[] a) => Parse(Run("az", [.. a, "--subscription", sub, "--only-show-errors", "-o", "json"]) is { Length: > 0 } s ? s : "null");
string Sandbox(params string[] a) => Run("aca", ["-s", sub, "-g", rg, "--region", "eastus2", "--sandbox-group", group, "sandbox", .. a]);
JsonArray Rows() => Parse(Sandbox("list", "--selector", "trial=" + label, "-o", "json")).AsArray();
string Remote(string script) => Sandbox("exec", "--id", sid!, "-c", script);
JsonNode Output(string name) => Az("deployment", "group", "show", "-g", rg, "-n", name)["properties"]!["outputs"]!;
string Address(string name, string expected)
{
    var pe = Az("network", "private-endpoint", "show", "-g", rg, "-n", name);
    Check(pe["privateLinkServiceConnections"]!.AsArray().Any(x =>
        x!["privateLinkServiceConnectionState"]!["status"]!.ToString() == "Approved" &&
        string.Equals(x["privateLinkServiceId"]!.ToString(), expected, StringComparison.OrdinalIgnoreCase)));
    var entries = Az("network", "nic", "show", "--ids", pe["networkInterfaces"]![0]!["id"]!.ToString())["ipConfigurations"]!.AsArray();
    var match = entries.Single(x => name == "acawss-pe" ||
        x!["privateLinkConnectionProperties"]?["fqdns"]?.AsArray().Any(d => d!.ToString() == domain) == true);
    var value = match!["privateIPAddress"]!.ToString();
    Check(IPAddress.Parse(value).GetAddressBytes() is [10, 203, _, _]);
    return value;
}
void Phase(string title) { stage = title; Console.WriteLine(title); }
JsonArray Clients() => Az("container", "list", "-g", rg, "--query", $"[?name=='{client}'].tags").AsArray();
JsonArray Deployments() => Az("deployment", "group", "list", "-g", rg, "--query", $"[?name=='{deployment}'].name").AsArray();
void Cleanup()
{
    var errors = new List<string>();
    void Attempt(string what, Action action)
    {
        try { Phase("Removing " + what); action(); }
        catch { errors.Add(what); }
    }
    Attempt("temporary client", () =>
    {
        foreach (var item in Clients())
        {
            Check(item!["acawssRun"]!.ToString() == run);
            Az("container", "delete", "-g", rg, "-n", client, "--yes");
        }
        Check(Clients().Count == 0);
    });
    Attempt("trial sandbox", () =>
    {
        var rows = Rows();
        Check(rows.Count <= 1);
        foreach (var item in rows)
        {
            var id = Guid.Parse(item!["id"]!.ToString()).ToString();
            Check((sid == null || id == sid) && item["labels"]!["trial"]!.ToString() == label);
            Sandbox("delete", "--id", id, "--yes", "--wait-timeout", "90");
        }
        Check(Rows().Count == 0);
    });
    Attempt("trial deployment", () =>
    {
        if (Deployments().Count > 0)
        {
            Check(Az("deployment", "group", "show", "-g", rg, "-n", deployment)["properties"]!["parameters"]!["runId"]!["value"]!.ToString() == run);
            Az("deployment", "group", "delete", "-g", rg, "-n", deployment);
        }
        Check(Deployments().Count == 0);
    });
    if (errors.Count > 0) throw new Exception("Inspect: " + string.Join(", ", errors));
    if (Directory.Exists(dir) && new DirectoryInfo(dir).LinkTarget == null)
        File.Delete(Path.Combine(dir, "host.key"));
    Console.WriteLine($"PASS cleanup {run}");
}

try
{
    Check(Regex.IsMatch(run, @"\A[a-f0-9]{12}\z") && Regex.IsMatch(account, @"\A[a-z][a-z0-9]{2,40}\z")
        && Regex.IsMatch(group, @"\Aacawss-sg-[a-z0-9]{13}\z") && Regex.IsMatch(rg, @"\A[A-Za-z0-9_.-]+\z"));
    var active = Parse(Run("az", "account", "show", "-o", "json"));
    Check(active["id"]!.ToString() == sub && active["environmentName"]!.ToString() == "AzureCloud");
    Console.WriteLine($"Trial {run}");
    if (args[0] == "down") { Cleanup(); return 0; }
    if (args[0] == "evidence")
    {
        var row = Rows().Single()!;
        Check(row["labels"]!["trial"]!.ToString() == label);
        var hits = Parse(Sandbox("egress", "decisions", "--id", row["id"]!.ToString(), "-o", "json"))["networkEgress"]!["allowed"]!.AsArray()
            .Count(x => x!["host"]?.ToString() == domain && x["path"]?.ToString() == path && x["method"]?.ToString() == "POST" && x["scheme"]?.ToString() == "https");
        Console.WriteLine($"Foundry Responses POSTs: {hits}");
        return hits >= 2 ? 0 : 1;
    }
    Phase("Verifying private foundation");
    var network = Output("acawss-network");
    Check(network["sandboxGroup"]!["value"]!.ToString() == group && Output("acawss-sandbox")["sandboxGroup"]!["value"]!.ToString() == group);
    var resource = Az("resource", "show", "-g", rg, "-n", group, "--resource-type", "Microsoft.App/sandboxGroups", "--api-version", "2026-07-01");
    var props = resource["properties"]!;
    var env = network["environmentId"]!["value"]!.ToString();
    var suffix = props["defaultDomain"]!.ToString();
    Check(resource["location"]!.ToString() == "eastus2" && props["publicNetworkAccess"]!.ToString() == "Disabled" &&
        props["environmentId"]!.ToString().Equals(env, StringComparison.OrdinalIgnoreCase) &&
        suffix.EndsWith(".eastus2.azurecontainerapps.io"));
    var environment = Az("resource", "show", "--ids", env, "--api-version", "2026-07-01")["properties"]!;
    Check(environment["publicNetworkAccess"]!.ToString() == "Disabled" && environment["environmentMode"]!.ToString() == "Express");
    var ip = Address("acawss-pe", env);
    Phase("Verifying private Foundry and managed identity");
    var foundry = Az("cognitiveservices", "account", "show", "-g", rg, "-n", account);
    var identity = Az("identity", "show", "-g", rg, "-n", account);
    Check(foundry["properties"]!["publicNetworkAccess"]!.ToString() == "Disabled" &&
        (bool)foundry["properties"]!["disableLocalAuth"]! && foundry["tags"]!["acaTaskTrial"]!.ToString() == account &&
        identity["tags"]!["acaTaskTrial"]!.ToString() == account);
    var modelIp = Address(account, foundry["id"]!.ToString());
    var principal = Guid.Parse(Run("az", "ad", "signed-in-user", "show", "--query", "id", "-o", "tsv")).ToString();
    var tenant = active["tenantId"]!.ToString();
    Check(Rows().Count == 0 && Clients().Count == 0 && Deployments().Count == 0);
    if (args[0] == "check") { Console.WriteLine("PASS preflight"); return 0; }
    Phase("Building relay");
    if (OperatingSystem.IsWindows()) throw new PlatformNotSupportedException();
    Check(!Directory.Exists(dir));
    Directory.CreateDirectory(dir, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
    string Local(string file) => Path.Combine(dir, file);
    Run("dotnet", "publish", "relay.cs", "-o", Local("out"), "--nologo");
    Run("tar", "-czf", Local("bundle.tar.gz"), "-C", Local("out"), "relay.dll", "relay.deps.json", "relay.runtimeconfig.json");
    var blob = Convert.ToBase64String(File.ReadAllBytes(Local("bundle.tar.gz")));
    Phase("Starting isolated sandbox");
    File.WriteAllText(Local("manifest.yaml"), File.ReadAllText("sandbox.yaml") + $"\nlabels:\n  trial: \"{label}\"\ncustomerVnetConnectionName: \"{account}\"\n");
    created = true;
    Sandbox("apply", "--file", Local("manifest.yaml"));
    var fresh = Rows().Single()!;
    Check(fresh["labels"]!["trial"]!.ToString() == label);
    sid = Guid.Parse(fresh["id"]!.ToString()).ToString();
    Remote("mkdir -m 700 /opt/acawss");
    Sandbox("egress", "set", "--id", sid, "--default", "Deny", "--rule", "mcr.microsoft.com:Allow", "--rule", "*.data.mcr.microsoft.com:Allow",
        "--rule", "update.code.visualstudio.com:Allow", "--rule", "vscode.download.prss.microsoft.com:Allow", "--rule", "api.nuget.org:Allow");
    Phase("Staging VS Code and .NET fixture");
    File.WriteAllText(Local("host.key"), Convert.ToHexString(RandomNumberGenerator.GetBytes(32)));
    File.SetUnixFileMode(Local("host.key"), UnixFileMode.UserRead | UnixFileMode.UserWrite);
    foreach (string file in new[] { "stage-code.sh", Local("host.key"), "setup.sh", "start.sh", "fixture/AccessTests.cs", "fixture/Sample.csproj" })
        Sandbox("fs", "write", "--id", sid, "--path", "/opt/acawss/" + Path.GetFileName(file), "--file", file);
    Remote("cd /opt/acawss && (nohup bash -c 'bash setup.sh; echo $? >status' >setup.log 2>&1 </dev/null & echo started)");
    string status = "";
    for (int i = 0; i < 75; i++)
    {
        Thread.Sleep(4000);
        status = Remote("cd /opt/acawss; cat status 2>/dev/null || echo waiting");
        if (status != "waiting") break;
    }
    Check(status == "0");
    Phase("Applying managed identity to the Foundry Responses route");
    var policy = Parse("""
    {"defaultAction":"Deny","trafficInspection":"Full","rules":[{
      "match":{"methods":["POST"],"path":"/openai/v1/responses"},
      "action":{"type":"Transform","headers":[
        {"name":"api-key","operation":"Remove"},
        {"name":"Authorization","operation":"Set","valueRef":{"managedIdentityRef":{
           "type":"UserAssigned","resource":"https://cognitiveservices.azure.com","format":"Bearer {value}"}}}
      ]}}]}
    """);
    policy["rules"]![0]!["match"]!["host"] = domain;
    policy["rules"]![0]!["action"]!["headers"]![1]!["valueRef"]!["managedIdentityRef"]!["identityResourceId"] = identity["id"]!.ToString();
    File.WriteAllText(Local("policy.json"), policy.ToJsonString());
    Sandbox("egress", "apply", "--id", sid, "--file", Local("policy.json"));
    Thread.Sleep(5000);
    var resolutions = Remote("docker exec acawss-dotnet getent ahostsv4 " + domain).Split('\n');
    Check(resolutions.All(r => r.Split(' ')[0] == modelIp));
    Check(Remote("cd /opt/acawss && bash start.sh") == "Agent Host ready");
    Phase("Restricting private ingress to the signed-in developer");
    string url = $"https://management.eastus2.azuredevcompute.io/subscriptions/{sub}/resourceGroups/{rg}/sandboxGroups/{group}/sandboxes/{sid}/ports";
    const string api = "?api-version=2026-09-01-preview";
    const string audience = "https://dynamicsessions.io";
    JsonArray Ports() => Az("rest", "--resource", audience, "-m", "get", "-u", url + api)["ports"]!.AsArray();
    Check(Ports().Count == 0);
    var entra = new JsonObject { ["enabled"] = true, ["tenantIds"] = new JsonArray(tenant), ["objectIds"] = new JsonArray(principal) };
    var body = new JsonObject { ["port"] = 8080, ["protocol"] = "Http", ["auth"] = new JsonObject { ["anonymous"] = false, ["entraId"] = entra } };
    Az("rest", "--resource", audience, "-m", "post", "-u", url + "/add" + api, "--body", body.ToJsonString());
    var port = Ports().Single()!;
    var auth = port["auth"]!;
    var actual = auth["entraId"]!;
    Check((int)port["port"]! == 8080 && !(bool)auth["anonymous"]! && (bool?)auth["github"]?["enabled"] != true &&
        (bool)actual["enabled"]! && JsonNode.DeepEquals(actual["tenantIds"], entra["tenantIds"]) &&
        JsonNode.DeepEquals(actual["objectIds"], entra["objectIds"]) && !(actual["emails"]?.AsArray().Count > 0) &&
        !(actual["emailSuffixes"]?.AsArray().Count > 0));
    var uri = new Uri(port["url"]!.ToString());
    Check(uri.Scheme == "https" && uri.IsDefaultPort && uri.Host.EndsWith("." + suffix) && uri.UserInfo == "");
    Phase("Starting disposable private VNet relay");
    var inputs = new JsonObject();
    void Param(string key, string value) => inputs[key] = new JsonObject { ["value"] = value };
    Param("runId", run); Param("location", "eastus2"); Param("subnetId", network["probeSubnetId"]!["value"]!.ToString());
    Param("ip", ip); Param("host", uri.Host); Param("bundle", blob);
    File.WriteAllText(Local("deployment.json"), new JsonObject { ["parameters"] = inputs }.ToJsonString());
    Az("deployment", "group", "create", "-g", rg, "-n", deployment, "--template-file", "client.bicep", "--parameters", "@" + Local("deployment.json"));
    var aci = Az("container", "show", "-g", rg, "-n", client);
    Check(aci["tags"]!["acawssRun"]!.ToString() == run && aci["subnetIds"]!.AsArray().Single()!["id"]!.ToString()
        .Equals(network["probeSubnetId"]!["value"]!.ToString(), StringComparison.OrdinalIgnoreCase) &&
        aci["ipAddress"]?["type"]?.ToString() != "Public" && aci["containers"]![0]!["instanceView"]!["currentState"]!["state"]!.ToString() == "Running");
    var session = new JsonObject { ["trial"] = new JsonObject { ["host"] = uri.Host, ["ip"] = ip, ["sandbox_id"] = sid } };
    File.WriteAllText(Local("sessions.json"), session.ToJsonString());
    File.WriteAllText(Local("relay.id"), aci["id"]!.ToString());
    Console.WriteLine($"Ready {dir}. Use down {run} after testing.");
    return 0;
}
catch (Exception error)
{
    Console.Error.WriteLine($"Failure at {stage}: {error.GetType().Name}. Check trial {run}.");
    if (created) Cleanup();
    return 1;
}
