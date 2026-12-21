using System.Text.Json.Nodes;

namespace RemoteAHP.Trial;

// Keep subscription selection explicit. Command output can include credentials.
public sealed partial class SandboxTrial
{
    private static JsonNode Parse(string text) => JsonNode.Parse(text)!;

    private JsonNode Az(params string[] args)
    {
        var result = Run("az", [.. args, "--subscription", sub, "--only-show-errors", "-o", "json"]);
        return Parse(result.Length > 0 ? result : "null");
    }

    private string Sandbox(params string[] args) =>
        Run("aca", ["-s", sub, "-g", rg, "--region", TrialAzure.Region, "--sandbox-group", group, "sandbox", .. args]);

    private JsonArray Rows() =>
        Parse(Sandbox("list", "--selector", "trial=" + label, "-o", "json")).AsArray();

    private string Remote(string script) => Sandbox("exec", "--id", sid!, "-c", script);

    private JsonNode Output(string name) =>
        Az("deployment", "group", "show", "-g", rg, "-n", name)["properties"]!["outputs"]!;

    private string Run(string file, params string[] words) => execute(file, words);

    private static string RunProcess(string file, string[] words)
    {
        using var timeout = new CancellationTokenSource(TimeSpan.FromMinutes(7));
        try
        {
            return TrialCommand.RunAsync(file, timeout.Token, words).GetAwaiter().GetResult().Trim();
        }
        catch (OperationCanceledException error) when (timeout.IsCancellationRequested)
        {
            throw new TimeoutException("Trial command timed out.", error);
        }
    }
}
