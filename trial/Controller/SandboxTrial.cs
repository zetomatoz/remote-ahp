using System.Security.Cryptography;
using System.Text.Json.Nodes;

namespace RemoteAHP.Trial;

// One invocation owns one labelled sandbox, its local files and a disposable relay.
public sealed partial class SandboxTrial
{
    private readonly string sub, group, rg, account;
    private readonly Func<string, string[], string> execute;
    internal Action<TimeSpan> Delay { get; init; } = Thread.Sleep;
    internal string ManifestPath { get; init; } = "sandbox.yaml";
    private readonly string run;
    private readonly string dir;
    private readonly string client;
    private readonly string deployment;
    private readonly string label;
    private readonly string domain;

    private string stage = "scope verification";
    private string? sid;
    private bool created;

    public SandboxTrial(string? runId) : this(runId, Env, Path.GetTempPath(), RunProcess) { }

    internal SandboxTrial(string? runId, Func<string, string> env, string root, Func<string, string[], string> execute)
    {
        this.execute = execute;
        sub = Guid.Parse(env("SUBSCRIPTION")).ToString();
        group = env("GROUP");
        rg = env("RG");
        account = env("FOUNDRY");
        run = runId ?? Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(6));
        client = "acawss-pair-" + run;
        deployment = "ahp-" + run;
        dir = Path.Combine(root, deployment);
        label = run + "-ahp";
        domain = account + TrialAzure.FoundrySuffix;
    }

    /// <summary>Verify the subscription even for cleanup. Never tear down shared resources.</summary>
    public int Execute(string command)
    {
        try
        {
            var tenant = VerifyScope();
            Console.WriteLine($"Trial {run}");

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
            Console.Error.WriteLine($"Failure at {stage}: {error.GetType().Name}. Check trial {run}.");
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
        var bundle = BuildRelay();

        CreateSandbox();
        StageWorkspace();
        ConfigureInference(foundation.IdentityId, foundation.ModelIp);
        var host = ConfigureIngress(tenant, foundation.Principal, foundation.Domain);
        DeployRelay(foundation.SubnetId, foundation.IngressIp, host, bundle);

        Console.WriteLine($"Ready {dir}. Use down {run} after testing.");
    }

    private int CountFoundryRequests()
    {
        var row = Rows().Single()!;
        Check(row["labels"]!["trial"]!.ToString() == label);

        var decisions = Sandbox("egress", "decisions", "--id", row["id"]!.ToString(), "-o", "json");
        var allowed = Parse(decisions)["networkEgress"]!["allowed"]!.AsArray();
        var hits = allowed.Count(x =>
            x!["host"]?.ToString() == domain &&
            x["path"]?.ToString() == TrialAzure.ResponsesPath &&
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
