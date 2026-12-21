#:property TargetFramework=net10.0
#:property PublishAot=false
#:property SelfContained=true
#:property RuntimeFrameworkVersion=$(RemoteAhpRuntimeVersion)

using System.Diagnostics;
using System.Text.Json;
using System.Text.RegularExpressions;

if (args is not ([_] or [_, "--broker"]))
    throw new ArgumentException("Pass the native executable path and optionally --broker.");
string exe = Path.GetFullPath(args[0]);
var dir = Directory.CreateTempSubdirectory("agent check-");
var map = Path.Combine(dir.FullName, "map.json");
const string marker = "local-test-value-never-log";
int count = 0;

ProcessStartInfo StartInfo(params string[] options)
{
    var info = new ProcessStartInfo(exe)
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

async Task Check(int expected, string message, params string[] options)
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
    if (process.ExitCode != expected || !correctStream || output.Contains(marker) || diagnostics.Contains(marker))
        throw new Exception($"Case {count + 1} expected {message}, exit {process.ExitCode}");
    count++;
}

// No upstream can open until a client connects to the advertised endpoint.
// Test credential construction and private discovery without contacting Azure.
async Task CheckPipe(string? selector, bool shouldStart, params string[] extra)
{
    var info = StartInfo("connect", "fix", "--sessions-file", map, "--stdio");
    foreach (var arg in extra) info.ArgumentList.Add(arg);
    if (selector != null) info.Environment["AZURE_TOKEN_CREDENTIALS"] = selector;
    using var process = Process.Start(info)!;
    var errors = process.StandardError.ReadToEndAsync();
    using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(15));
    try
    {
        await process.StandardInput.WriteAsync(marker + "\r\n");
        process.StandardInput.Close();
        var line = await process.StandardOutput.ReadLineAsync(timeout.Token);
        if (shouldStart)
        {
            if (line == null || line.Contains(marker)) throw new Exception("Missing or unsafe endpoint.");
            using var document = JsonDocument.Parse(line);
            var url = document.RootElement.GetProperty("url").GetString()!;
            if (document.RootElement.EnumerateObject().Count() != 1 ||
                !Regex.IsMatch(url, @"\Aws://127\.0\.0\.1:[0-9]+/\?tkn=[0-9A-F]{64}\z"))
                throw new Exception("Unexpected endpoint format.");
            process.Kill();
        }
        await process.WaitForExitAsync(timeout.Token);
        var diagnostics = await errors;
        if ((!shouldStart && (line != null || process.ExitCode != 1 || !diagnostics.Contains("Azure credential configuration"))) ||
            diagnostics.Contains(marker) || diagnostics.Contains("tkn=") ||
            (await process.StandardOutput.ReadToEndAsync()).Length != 0)
            throw new Exception("Endpoint output or credential selection failed.");
        count++;
    }
    finally
    {
        if (!process.HasExited) process.Kill(true);
    }
}

try
{
    const string bad = "arguments or session map failed";
    const string host = "test--8080.env.eastus2.azurecontainerapps.io";
    const string ip = "10.203.1.4";

    // Release builds must reject all historical test entry points.
    await Check(0, "--session", "--help");
    await Check(1, bad, "--self-test");
    await Check(1, bad, "--host", host, "--ip", ip, "--trial-aci", "test");
    await Check(1, bad, "--host", host, "--ip", ip, "--verify-ingress");

    // Explicit ACA destinations and identity selection.
    await Check(1, bad, "--token", marker);
    await Check(1, bad, "--host", host, "--ip", ip, "--identity", "invalid");
    await Check(1, bad, "--host", host, "--ip", ip, "--identity", Guid.NewGuid().ToString(), "--trial-aci", "test");
    await Check(1, "Agent Host credential", "--host", host, "--ip", ip, "--identity", Guid.NewGuid().ToString());
    await Check(1, bad, "--host", host, "--ip", ip, "--ip", ip);
    await Check(1, bad, "--host", host, "--ip", ip, "--session", "fix");
    await Check(1, bad, "--host", host, "--ip", ip, "--foundry-account", "invalid/account");
    await Check(1, bad, "--host", host + ".example.com", "--ip", ip);
    foreach (var invalid in new[] { "127.0.0.1", "8.8.8.8", "172.32.1.1", "169.254.169.254", "::1", "10.1" })
        await Check(1, bad, "--host", host, "--ip", invalid);
    await Check(1, "Agent Host credential", "--host", host, "--ip", ip);

    // Session maps are validated in full before reading a secret.
    const string entry = """
        {"sandbox_id":"aaaaaaaa-1111-4111-8111-111111111111","host":"test.env.azurecontainerapps.io","ip":"10.203.1.4"}
        """;
    var first = "{\"fix\":" + entry;
    foreach (var invalid in new[] { "{}", first + ",\"fix\":" + entry + "}", first + ",\"other\":" + entry + "}",
        first.Replace("sandbox_id", "token") + "}", first.Replace("ip", "ip\":\"10.203.1.4\",\"ip") + "}" })
    {
        File.WriteAllText(map, invalid);
        await Check(1, bad, "--session", "fix", "--sessions-file", map);
    }
    File.WriteAllText(map, first + "}");
    await Check(1, "Agent Host credential", "--session", "fix", "--sessions-file", map);
    await Check(0, "Remote - AHP", "--help");
    await Check(1, bad, "connect");
    await Check(1, "Agent Host credential", "connect", "fix", "--sessions-file", map);

    // Direct hosts accept no Azure options or embedded credentials.
    const string direct = "wss://agent.example.org/v1/ahp";
    foreach (var invalid in new[] { "https://agent.example.org", "ws://agent.example.org",
        "ws://localhost.example.org", "ws://10.1.2.3", "wss://user@agent.example.org",
        direct + "?tkn=" + marker, direct + "#" + marker, "wss://", "ws://127.0.0.1:0" })
        await Check(1, bad, "connect", invalid);
    foreach (var option in new[] { "--sessions-file", "--identity", "--foundry-account", "--trial-aci", "--host", "--auth" })
        await Check(1, bad, "connect", direct, option, marker);
    await Check(1, bad, "connect", direct, "--verify-ingress");
    await Check(1, bad, "connect", "fix", "--sessions-file", map, "--auth", "none");
    await Check(1, "Agent Host credential", "connect", direct, "--auth", "bearer");
    await Check(1, "Agent Host credential", "connect", "ws://[::1]:8080/", "--auth", "token");

    // Output modes cannot be combined.
    await Check(1, bad, "connect", "fix", "--sessions-file", map, "--vscode", "--endpoint-file", marker);
    await Check(1, "Agent Host credential", "connect", "fix", "--sessions-file", map, "--vscode");
    await Check(1, "Agent Host credential", "connect", "fix", "--sessions-file", map, "--endpoint-file", marker);
    await Check(1, bad, "connect", "fix", "--sessions-file", map, "--vscode", "--stdio");
    await Check(1, bad, "connect", "fix", "--sessions-file", map, "--endpoint-file", marker, "--stdio");
    await Check(1, "Agent Host credential", "connect", "fix", "--sessions-file", map, "--stdio");

    // Credential construction should not attempt a live Azure connection.
    foreach (var selector in new string?[] { null, "AzureCliCredential", "EnvironmentCredential",
        "ManagedIdentityCredential", "WorkloadIdentityCredential", "VisualStudioCredential",
        "AzureDeveloperCliCredential", "AzurePowerShellCredential", "InteractiveBrowserCredential" })
        await CheckPipe(selector, true);
    var identity = Guid.NewGuid().ToString();
    await CheckPipe("VisualStudioCodeCredential", args.Length == 2);
    await CheckPipe("BrokerCredential", args.Length == 2);
    await CheckPipe(null, true, "--identity", identity);
    await CheckPipe("ManagedIdentityCredential", true, "--identity", identity);
    await CheckPipe("AzureCliCredential", false, "--identity", identity);
    await CheckPipe(marker, false);
    Console.WriteLine($"PASS {count} CLI checks");
}
finally { dir.Delete(true); }
