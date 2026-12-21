using System.Diagnostics;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace RemoteAHP.IntegrationTests.Cli;

// Each case launches a separate process. Bound resource use on smaller CI runners.
[ParallelLimiter<CliTests.ProcessLimit>]
public partial class CliTests
{
    public class ProcessLimit : TUnit.Core.Interfaces.IParallelLimit
    {
        public int Limit => 4;
    }

    private const string Marker = "local-test-value-never-log";
    private const string Host = "test--8080.env.eastus2.azurecontainerapps.io";
    private const string Ip = "10.203.1.4";
    private const string Identity = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
    private const string Direct = "wss://agent.example.org/v1/ahp";
    private const string Entry = """
        {"sandbox_id":"aaaaaaaa-1111-4111-8111-111111111111","host":"test.env.azurecontainerapps.io","ip":"10.203.1.4"}
        """;
    private const string First = "{\"fix\":" + Entry;
    private DirectoryInfo dir = null!;
    private string Map => Path.Combine(dir.FullName, "map.json");

    [Before(Test)]
    public void WriteMap()
    {
        dir = Directory.CreateTempSubdirectory("agent check-");
        File.WriteAllText(Map, First + "}");
    }

    [After(Test)]
    public void Cleanup() => dir?.Delete(true);

    [Test]
    [Arguments("--session")]
    [Arguments("Remote - AHP")]
    public Task HelpDocumentsUsage(string text) => Check(0, text, "--help");

    [Test]
    [Arguments("--sessions-file")]
    [Arguments("--host", "--ip")]
    [Arguments("--self-test")]
    [Arguments("--host", Host, "--ip", Ip, "--trial-aci", "test")]
    [Arguments("--host", Host, "--ip", Ip, "--verify-ingress")]
    [Arguments("--token", Marker)]
    [Arguments("--host", Host, "--ip", Ip, "--identity", "invalid")]
    [Arguments("--host", Host, "--ip", Ip, "--identity", Identity, "--trial-aci", "test")]
    [Arguments("--host", Host, "--ip", Ip, "--ip", Ip)]
    [Arguments("--host", Host, "--ip", Ip, "--session", "fix")]
    [Arguments("--host", Host, "--ip", Ip, "--foundry-account", "invalid/account")]
    [Arguments("--host", Host + ".example.com", "--ip", Ip)]
    [Arguments("connect")]
    [Arguments("connect", Direct, "--verify-ingress")]
    public Task RejectsInvalidOptions(params string[] options) => Reject(options);

    [Test]
    [Arguments("127.0.0.1")]
    [Arguments("8.8.8.8")]
    [Arguments("172.32.1.1")]
    [Arguments("169.254.169.254")]
    [Arguments("::1")]
    [Arguments("10.1")]
    public Task RejectsInvalidAddress(string ip) => Reject("--host", Host, "--ip", ip);

    [Test]
    [Arguments("missing")]
    [Arguments("duplicate alias")]
    [Arguments("duplicate session")]
    [Arguments("unknown property")]
    [Arguments("duplicate property")]
    public Task RejectsInvalidSessionMap(string problem)
    {
        var json = problem switch
        {
            "missing" => "{}",
            "duplicate alias" => First + ",\"fix\":" + Entry + "}",
            "duplicate session" => First + ",\"other\":" + Entry + "}",
            "unknown property" => First.Replace("sandbox_id", "token") + "}",
            "duplicate property" => First.Replace("ip", "ip\":\"10.203.1.4\",\"ip") + "}",
            _ => throw new ArgumentException(nameof(problem))
        };
        File.WriteAllText(Map, json);
        return Reject("--session", "fix", "--sessions-file", Map);
    }

    [Test]
    [Arguments("https://agent.example.org")]
    [Arguments("ws://agent.example.org")]
    [Arguments("ws://localhost.example.org")]
    [Arguments("ws://10.1.2.3")]
    [Arguments("wss://user@agent.example.org")]
    [Arguments(Direct + "?tkn=" + Marker)]
    [Arguments(Direct + "#" + Marker)]
    [Arguments("wss://")]
    [Arguments("ws://127.0.0.1:0")]
    public Task RejectsInvalidDirectUrl(string url) => Reject("connect", url);

    [Test]
    [Arguments("--sessions-file")]
    [Arguments("--identity")]
    [Arguments("--foundry-account")]
    [Arguments("--trial-aci")]
    [Arguments("--host")]
    [Arguments("--auth")]
    public Task RejectsInvalidDirectOption(string option) => Reject("connect", Direct, option, Marker);

    [Test]
    [Arguments("--auth", "none")]
    [Arguments("--vscode", "--endpoint-file", Marker)]
    [Arguments("--vscode", "--stdio")]
    [Arguments("--endpoint-file", Marker, "--stdio")]
    public Task RejectsConflictingOptions(params string[] extra) =>
        Reject(["connect", "fix", "--sessions-file", Map, .. extra]);

    [Test]
    [Arguments("--host", Host, "--ip", Ip, "--identity", Identity)]
    [Arguments("--host", Host, "--ip", Ip)]
    [Arguments("connect", Direct, "--auth", "bearer")]
    [Arguments("connect", "ws://[::1]:8080/", "--auth", "token")]
    public Task RequiresCredential(params string[] options) => Check(1, "Agent Host credential", options);

    [Test]
    [Arguments("--session")]
    [Arguments("connect")]
    [Arguments("connect", "--vscode")]
    [Arguments("connect", "--endpoint-file", Marker)]
    [Arguments("connect", "--stdio")]
    public Task ResolvesSessionBeforeReadingCredential(string command, params string[] extra) =>
        Check(1, "Agent Host credential", [command, "fix", "--sessions-file", Map, .. extra]);

    [Test]
    [Arguments(null)]
    [Arguments("AzureCliCredential")]
    [Arguments("EnvironmentCredential")]
    [Arguments("ManagedIdentityCredential")]
    [Arguments("WorkloadIdentityCredential")]
    [Arguments("VisualStudioCredential")]
    [Arguments("AzureDeveloperCliCredential")]
    [Arguments("AzurePowerShellCredential")]
    [Arguments("InteractiveBrowserCredential")]
    public Task DiscoversEndpointWithoutAzureAccess(string? selector) => CheckPipe(selector, true);

    [Test]
    [Arguments("VisualStudioCodeCredential")]
    [Arguments("BrokerCredential")]
    public Task RequiresBrokerBuild(string selector) => CheckPipe(selector, ClientBinary.HasBroker);

    [Test]
    [Arguments(null, true)]
    [Arguments("ManagedIdentityCredential", true)]
    [Arguments("AzureCliCredential", false)]
    public Task PinsManagedIdentity(string? selector, bool accepted) =>
        CheckPipe(selector, accepted, "--identity", Identity);

    [Test]
    public Task RejectsUnknownCredential() => CheckPipe(Marker, false);

    private Task Reject(params string[] options) => Check(1, "arguments or session map failed", options);

    private ProcessStartInfo StartInfo(params string[] options)
    {
        var info = new ProcessStartInfo(ClientBinary.Path)
        {
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            RedirectStandardInput = true,
            UseShellExecute = false
        };
        foreach (var option in options) info.ArgumentList.Add(option);
        info.Environment["PATH"] = dir.FullName;
        foreach (var name in info.Environment.Keys.Where(k => k.StartsWith("AZURE_")).ToArray())
            info.Environment.Remove(name);
        return info;
    }

    private async Task Check(int expected, string message, params string[] options)
    {
        using var process = Process.Start(StartInfo(options))!;
        process.StandardInput.Close();
        var stdout = process.StandardOutput.ReadToEndAsync();
        var stderr = process.StandardError.ReadToEndAsync();
        try { await process.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(20)); }
        finally { if (!process.HasExited) process.Kill(true); }
        var output = await stdout;
        var diagnostics = await stderr;
        var correctStream = expected == 0
            ? output.Contains(message) && diagnostics.Length == 0
            : diagnostics.Contains(message) && output.Length == 0;
        await Assert.That(process.ExitCode).IsEqualTo(expected);
        // Keep the process output out of assertion reports, even on failure.
        await Assert.That(correctStream).IsTrue();
        await Assert.That(output.Contains(Marker) || diagnostics.Contains(Marker)).IsFalse();
    }

    // No upstream can open until a client connects to the advertised endpoint.
    // Test credential construction and private discovery without contacting Azure.
    private async Task CheckPipe(string? selector, bool shouldStart, params string[] extra)
    {
        var info = StartInfo("connect", "fix", "--sessions-file", Map, "--stdio");
        foreach (var arg in extra) info.ArgumentList.Add(arg);
        if (selector != null) info.Environment["AZURE_TOKEN_CREDENTIALS"] = selector;
        using var process = Process.Start(info)!;
        var errors = process.StandardError.ReadToEndAsync();
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(15));
        try
        {
            await process.StandardInput.WriteAsync(Marker + "\r\n");
            process.StandardInput.Close();
            var line = await process.StandardOutput.ReadLineAsync(timeout.Token);
            if (shouldStart)
            {
                if (line == null || line.Contains(Marker)) throw new Exception("Missing or unsafe endpoint.");
                using var document = JsonDocument.Parse(line);
                var url = document.RootElement.GetProperty("url").GetString()!;
                if (document.RootElement.EnumerateObject().Count() != 1 ||
                    !Regex.IsMatch(url, @"\Aws://127\.0\.0\.1:[0-9]+/\?tkn=[0-9A-F]{64}\z"))
                    throw new Exception("Unexpected endpoint format.");
                await ClientShutdown.Stop(process);
            }
            await process.WaitForExitAsync(timeout.Token);
            var diagnostics = await errors;
            if ((!shouldStart && (line != null || process.ExitCode != 1 || !diagnostics.Contains("Azure credential configuration"))) ||
                diagnostics.Contains(Marker) || diagnostics.Contains("tkn=") ||
                (await process.StandardOutput.ReadToEndAsync()).Length != 0)
                throw new Exception("Endpoint output or credential selection failed.");
        }
        finally
        {
            if (!process.HasExited) process.Kill(true);
        }
    }
}
