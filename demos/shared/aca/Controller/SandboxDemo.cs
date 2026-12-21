using System.Security.Cryptography;
using System.Text.Json.Nodes;

namespace RemoteAHP.Demo;

// One invocation owns one labelled sandbox, its local files and an optional disposable relay.
public sealed partial class SandboxDemo
{
    private readonly string sub, group, rg, account;
    private readonly Func<string, string[], string> execute;
    internal Action<TimeSpan> Delay { get; init; } = Thread.Sleep;
    internal string DemoDirectory { get; init; } = Directory.GetCurrentDirectory();
    private string Asset(string path) => Path.GetFullPath(path, DemoDirectory);
    private readonly bool privateNetworking;
    private string RunId => (privateNetworking ? "private-" : "public-") + run;
    private readonly string run;
    private readonly string dir;
    private readonly string client;
    private readonly string deployment;
    private readonly string domain;

    private string stage = "scope verification";
    private string? sid;
    private bool created;

    public SandboxDemo(string? runId, bool privateNetworking) : this(runId, privateNetworking, Env, Path.GetTempPath(), RunProcess) { }

    internal SandboxDemo(string? runId, bool privateNetworking, Func<string, string> env, string root, Func<string, string[], string> execute)
    {
        this.execute = execute;
        this.privateNetworking = privateNetworking;
        sub = Guid.Parse(env("SUBSCRIPTION")).ToString();
        group = env("GROUP");
        rg = env("RG");
        account = env("FOUNDRY");
        run = runId ?? Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(6));
        client = "acawss-pair-" + run;
        deployment = "ahp-" + run;
        dir = Path.Combine(root, "ahp-" + RunId);
        domain = account + DemoAzure.FoundrySuffix;
    }

    /// <summary>Verify the subscription even for cleanup. Never tear down shared resources.</summary>
    public int Execute(string command)
    {
        try
        {
            var tenant = VerifyScope();
            Console.WriteLine($"Demo {RunId}");

            switch (command)
            {
                case "down":
                    return Cleanup() ? 0 : 1;
                case "evidence":
                    return CountFoundryRequests() >= 2 ? 0 : 1;
                case "check":
                    VerifyFoundation();
                    Console.WriteLine("PASS preflight");
                    return 0;
                case "up":
                    Start(tenant);
                    return 0;
                default:
                    throw new ArgumentException("Unknown command.");
            }
        }
        catch (Exception error)
        {
            Console.Error.WriteLine($"Failure at {stage}: {error.GetType().Name}. Check demo {RunId}.");
            if (created)
                Cleanup();

            return 1;
        }
    }

    private void Start(string tenant)
    {
        if (OperatingSystem.IsWindows())
            throw new PlatformNotSupportedException();

        var foundation = VerifyFoundation();
        Check(!Directory.Exists(dir));
        Directory.CreateDirectory(dir, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
        var bundle = privateNetworking ? BuildRelay() : null;

        CreateSandbox();
        StageWorkspace();
        ConfigureInference(foundation.IdentityId, foundation.Network?.ModelIp);
        var host = ConfigureIngress(tenant, foundation.Principal, foundation.Domain);
        var entry = new JsonObject { ["host"] = host, ["sandbox_id"] = sid };
        if (foundation.Network is { } network)
        {
            DeployRelay(network.SubnetId, network.IngressIp, host, bundle!);
            entry["ip"] = network.IngressIp;
        }
        else
        {
            entry["network"] = "public";
        }
        File.WriteAllText(Local("sessions.json"), new JsonObject { ["demo"] = entry }.ToJsonString());

        Console.WriteLine($"Ready {dir}. Use down {RunId} after testing.");
    }

    private int CountFoundryRequests()
    {
        var row = Rows().Single()!;
        Check(row["labels"]!["demo"]!.ToString() == RunId);

        var decisions = Sandbox("egress", "decisions", "--id", row["id"]!.ToString(), "-o", "json");
        var allowed = Parse(decisions)["networkEgress"]!["allowed"]!.AsArray();
        var hits = allowed.Count(x =>
            x!["host"]?.ToString() == domain &&
            x["path"]?.ToString() == DemoAzure.ResponsesPath &&
            x["method"]?.ToString() == "POST" &&
            x["scheme"]?.ToString() == "https");

        Console.WriteLine($"Foundry Responses POSTs: {hits}");
        return hits;
    }

    private static string Env(string key) =>
        Environment.GetEnvironmentVariable(key) ?? throw new ArgumentException(key);

    private string Local(string file) => Path.Combine(dir, file);

    private void Phase(string title)
    {
        stage = title;
        Console.WriteLine(title);
    }

    private void Check(bool condition)
    {
        if (!condition)
            throw new InvalidOperationException(stage);
    }
}
