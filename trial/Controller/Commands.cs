using System.Diagnostics;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;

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

    private static string Run(string file, params string[] words)
    {
        var start = new ProcessStartInfo(file)
        {
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            UseShellExecute = false
        };
        foreach (var word in words)
            start.ArgumentList.Add(word);

        start.Environment["AZURE_LOGGING_ENABLE_LOG_FILE"] = "false";
        using var process = Process.Start(start)!;
        var stdout = process.StandardOutput.ReadToEndAsync();
        var stderr = process.StandardError.ReadToEndAsync();

        if (!process.WaitForExit(TimeSpan.FromMinutes(7)))
        {
            process.Kill(true);
            throw new TimeoutException();
        }

        if (process.ExitCode != 0)
        {
            var code = Regex.Match(stderr.Result, @"\b(?:[A-Z][A-Za-z]+(?:Failed|Error|Forbidden|NotFound)|AADSTS\d+)\b");
            Console.Error.WriteLine($"{file} {words[0]} exit {process.ExitCode} {code.Value}");
            throw new IOException();
        }

        return stdout.Result.Trim();
    }
}
