#:property PublishAot=false
#:property SelfContained=true
#:property RuntimeFrameworkVersion=10.0.16

using System.Diagnostics;

if (args.Length != 1) throw new ArgumentException("Pass the native executable path.");
string exe = Path.GetFullPath(args[0]);
var dir = Directory.CreateTempSubdirectory("agent-check-");
var map = Path.Combine(dir.FullName, "map.json");
const string marker = "local-test-value-never-log";
int count = 0;

async Task Check(int expected, string message, params string[] options)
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
    using var process = Process.Start(info)!;
    process.StandardInput.Close();
    var stdout = process.StandardOutput.ReadToEndAsync();
    var stderr = process.StandardError.ReadToEndAsync();
    try { await process.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(20)); }
    finally { if (!process.HasExited) process.Kill(true); }
    var result = await stdout + await stderr;
    if (process.ExitCode != expected || !result.Contains(message) || result.Contains(marker))
        throw new Exception($"Case {count + 1} failed, exit {process.ExitCode}");
    count++;
}

try
{
    const string bad = "arguments or session map failed";
    const string host = "test--8080.env.eastus2.azurecontainerapps.io";
    const string ip = "10.203.1.4";
    await Check(0, "--session", "--help");
    await Check(0, "PASS session validation", "--self-test");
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
    Console.WriteLine($"PASS {count} native CLI checks");
}
finally { dir.Delete(true); }
