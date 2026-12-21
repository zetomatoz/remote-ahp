using System.Diagnostics;
using System.Text.RegularExpressions;

namespace RemoteAHP.Trial;

/// <summary>Shared only by the trial tools. Never print arguments, stdout or raw stderr.</summary>
internal static class TrialCommand
{
    public static async Task<string> RunAsync(string file, CancellationToken ct, params string[] args)
    {
        ct.ThrowIfCancellationRequested();
        var start = new ProcessStartInfo(file)
        {
            RedirectStandardInput = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            UseShellExecute = false
        };
        if (OperatingSystem.IsWindows() && file == "az")
        {
            // The trial bridge invokes az.cmd with fixed operations and a validated resource ID.
            start.FileName = "cmd.exe";
            start.ArgumentList.Add("/d");
            start.ArgumentList.Add("/c");
            start.ArgumentList.Add("az");
        }
        foreach (var arg in args)
            start.ArgumentList.Add(arg);

        start.Environment["AZURE_LOGGING_ENABLE_LOG_FILE"] = "false";
        start.Environment["AZURE_CORE_COLLECT_TELEMETRY"] = "false";
        using var process = Process.Start(start)!;
        process.StandardInput.Close();
        var stdout = process.StandardOutput.ReadToEndAsync(ct);
        var stderr = process.StandardError.ReadToEndAsync(ct);
        try
        {
            await Task.WhenAll(stdout, stderr, process.WaitForExitAsync(ct));
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested)
        {
            try { process.Kill(entireProcessTree: true); }
            catch (InvalidOperationException) when (process.HasExited) { }
            throw;
        }

        if (process.ExitCode != 0)
        {
            var code = Regex.Match(await stderr, @"\b(?:[A-Z][A-Za-z]+(?:Failed|Error|Forbidden|NotFound)|AADSTS\d+)\b");
            Console.Error.WriteLine($"{file} {args[0]} exit {process.ExitCode} {code.Value}");
            throw new IOException();
        }

        return (await stdout).TrimEnd('\r', '\n');
    }
}
