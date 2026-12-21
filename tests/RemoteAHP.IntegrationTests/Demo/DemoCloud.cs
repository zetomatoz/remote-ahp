using System.Text.Json;
using System.Text.Json.Nodes;
using RemoteAHP.Demo;

namespace RemoteAHP.IntegrationTests.Demo;

// Each test owns an isolated filesystem and a command runner with no fallback to the real CLI.
internal sealed class DemoCloud : IDisposable
{
    private const string Run = "abcdef123456";
    private const string Sub = "aaaaaaaa-1111-4111-8111-111111111111";
    private const string Group = "acawss-sg-1234567890123";
    private const string SandboxId = "aaaaaaaa-2222-4222-8222-222222222222";
    private const string Domain = "test.eastus2.azurecontainerapps.io";
    private readonly DirectoryInfo root = Directory.CreateTempSubdirectory("demo tests-");
    private bool client, sandbox, deployment, changedId;
    private JsonNode? port;

    public bool Public { get; init; }
    private string Access => Public ? "Enabled" : "Disabled";
    public static string Root => Path.GetFullPath("../../..", Path.GetDirectoryName(SourceFile())!);
    private static string SourceFile([System.Runtime.CompilerServices.CallerFilePath] string file = "") => file;

    public string? Foreign { get; set; }
    public string? Failure { get; init; }
    public List<string> Deleted { get; } = [];
    public List<string> Staged { get; } = [];
    public int Polls { get; private set; }
    private string Prefix => Public ? "public-" : "private-";
    public string DirectoryPath => Path.Combine(root.FullName, "ahp-" + Prefix + Run);
    public string Key => Path.Combine(DirectoryPath, "host.key");

    public SandboxDemo Controller() => new(Run, !Public, key => key switch
    {
        "SUBSCRIPTION" => Sub,
        "GROUP" => Group,
        "RG" => "offline",
        "FOUNDRY" => "offline",
        _ => throw new ArgumentException(key)
    }, root.FullName, Execute)
    {
        Delay = _ => { },
        DemoDirectory = Path.Combine(Root, "demos", "vscode-aca")
    };

    public void Provision()
    {
        client = sandbox = deployment = true;
        Directory.CreateDirectory(DirectoryPath);
        File.WriteAllText(Key, "synthetic");
    }

    public void Dispose() => root.Delete(true);

    private string Owner(string kind) => kind == Foreign ? "other" : Run;

    private string Delete(string kind, ref bool exists)
    {
        if (Failure == "delete-" + kind) throw new IOException();
        Deleted.Add(kind);
        exists = false;
        return "";
    }

    private string Execute(string tool, string[] args)
    {
        if (Public && (tool is "tar" or "dotnet" || args[0] is "container" or "deployment" or "network" ||
            args.Contains("--ids") || args[^1].Contains("resolve.sh")))
            throw new InvalidOperationException("Unexpected private network dependency.");
        if (tool == "aca") return Sandbox(args[9..]);
        if (tool == "dotnet" && args[0] == "publish" && File.Exists(args[1])) return "";
        if (tool == "tar")
        {
            File.WriteAllBytes(args[1], [1, 2]);
            return "";
        }
        if (tool != "az") throw new InvalidOperationException(tool);
        string Flag(string name) => args[Array.IndexOf(args, name) + 1];
        switch (args)
        {
            case ["account", "show", ..]:
                return Json(new { id = Failure == "subscription" ? "other" : Sub, environmentName = "AzureCloud", tenantId = "tenant" });
            case ["container", "list", ..]:
                return client ? Json(new[] { new { acawssRun = Owner("client") } }) : "[]";
            case ["container", "delete", ..]:
                return Delete("client", ref client);
            case ["deployment", "group", "list", ..]:
                return deployment ? "[\"ahp-abcdef123456\"]" : "[]";
            case ["deployment", "group", "delete", ..]:
                return Delete("deployment", ref deployment);
            case ["deployment", "group", "show", ..] when Flag("-n").StartsWith("ahp-"):
                return Json(new { properties = new { parameters = new { runId = new { value = Owner("deployment") } } } });
            case ["deployment", "group", "show", ..]:
                var outputs = new { sandboxGroup = new { value = Group }, environmentId = new { value = "env" }, probeSubnetId = new { value = "subnet" } };
                return Json(new { properties = new { outputs } });
            case ["resource", "show", "--ids", ..]:
                return Json(new { properties = new { publicNetworkAccess = "Disabled", environmentMode = "Express" } });
            case ["resource", "show", ..] when Public && Failure != "linked":
                return Json(new { location = "eastus2", properties = new { provisioningState = "Succeeded" } });
            case ["resource", "show", ..]:
                return Json(new
                {
                    location = "eastus2",
                    properties = new { publicNetworkAccess = Failure == "public" ? "Enabled" : Access, environmentId = "env", defaultDomain = Domain }
                });
            case ["cognitiveservices", ..]:
                return Json(new { id = "model", properties = new { publicNetworkAccess = Failure == "private-model" ? "Disabled" : Access, disableLocalAuth = Failure != "keys" }, tags = new { acaTaskDemo = "offline" } });
            case ["identity", ..]:
                return Json(new { id = "identity", tags = new { acaTaskDemo = Failure == "identity" ? "other" : "offline" } });
            case ["network", "private-endpoint", ..]:
                var id = Flag("-n") == "offline" ? "model" : "env";
                var link = new { privateLinkServiceId = id, privateLinkServiceConnectionState = new { status = Failure == "endpoint" ? "Pending" : "Approved" } };
                return Json(new { privateLinkServiceConnections = new[] { link }, networkInterfaces = new[] { new { id } } });
            case ["network", "nic", ..]:
                var details = new { fqdns = new[] { "offline.services.ai.azure.com" } };
                return Json(new { ipConfigurations = new[] { new { privateIPAddress = "10.203.0.4", privateLinkConnectionProperties = details } } });
            case ["ad", ..]:
                return Sub;
            case ["rest", ..] when Flag("-m") == "post":
                port = JsonNode.Parse(Flag("--body"))!;
                port["url"] = "https://sandbox." + (Public ? "eastus2.adcproxy.io" : Domain);
                if (Failure == "anonymous") port["auth"]!["anonymous"] = true;
                if (Failure == "principal") port["auth"]!["entraId"]!["objectIds"] = new JsonArray("other");
                if (Failure == "domain") port["url"] = "https://unexpected.example.org";
                return "{}";
            case ["rest", ..]:
                return port == null ? """{"ports":[]}""" : Json(new { ports = new[] { port } });
            case ["deployment", "group", "create", ..]:
                if (!File.Exists(Flag("--template-file"))) throw new FileNotFoundException();
                deployment = client = true;
                return "{}";
            case ["container", "show", ..]:
                var instanceView = new { currentState = new { state = "Running" } };
                return Json(new
                {
                    id = "relay-id",
                    tags = new { acawssRun = Run },
                    subnetIds = new[] { new { id = "subnet" } },
                    ipAddress = new { type = Failure == "public-relay" ? "Public" : "Private" },
                    containers = new[] { new { instanceView } }
                });
            default:
                throw new InvalidOperationException(args[0]);
        }
    }

    private string Sandbox(string[] args)
    {
        switch (args)
        {
            case ["list", "--selector", var selector, ..] when selector == "demo=" + Prefix + Run:
                var id = changedId ? Sub : SandboxId;
                return sandbox ? Json(new[] { new { id, labels = new { demo = Prefix + Owner("sandbox") } } }) : "[]";
            case ["apply", ..]:
                var manifest = File.ReadAllText(args[^1]);
                if (!manifest.Contains($"demo: \"{Prefix}{Run}\"") || manifest.Contains("customerVnetConnectionName") == Public)
                    throw new InvalidDataException();
                sandbox = true;
                if (Failure == "apply") throw new IOException();
                return "";
            case ["delete", "--id", SandboxId, ..]:
                return Delete("sandbox", ref sandbox);
            case ["fs", "write", ..]:
                Staged.Add(args[^1]);
                return "";
            case ["exec", .., var command] when command.Contains("cat status"):
                Polls++;
                changedId = Failure == "changed-id";
                if (changedId || Failure == "setup-error") return "1";
                return Failure == "timeout" ? "waiting" : "0";
            case ["exec", .., var command] when command.Contains("resolve.sh"):
                return Failure == "dns" ? "10.203.0.4\n10.203.0.5" : "10.203.0.4";
            case ["exec", .., var command] when command.Contains("bash start.sh"):
                return "Agent Host ready";
            case ["egress", "decisions", ..]:
                var hit = new { host = "offline.services.ai.azure.com", path = "/openai/v1/responses", method = "POST", scheme = "https" };
                return Json(new { networkEgress = new { allowed = new[] { hit, hit } } });
            case ["exec", ..] or ["egress", ..]:
                return "";
            default:
                throw new InvalidOperationException(args[0]);
        }
    }

    private static string Json(object value) => JsonSerializer.Serialize(value);
}
