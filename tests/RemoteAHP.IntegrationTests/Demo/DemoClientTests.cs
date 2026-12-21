using System.Diagnostics;

namespace RemoteAHP.IntegrationTests.Demo;

public class DemoClientTests
{
    [Test]
    [Arguments("other.example.org", "public")]
    [Arguments("sandbox.eastus2.adcproxy.io.example.org", "public")]
    [Arguments("sandbox.westus.adcproxy.io", "public")]
    [Arguments("test.env.azurecontainerapps.io", "public")]
    [Arguments("test.env.azurecontainerapps.io", "unknown")]
    [Arguments("test.env.azurecontainerapps.io/redirect", "public")]
    public async Task RejectsUntrustedPublicSession(string host, string network)
    {
        var file = Path.GetTempFileName();
        try
        {
            File.WriteAllText(file, $$"""
                {"demo":{"sandbox_id":"aaaaaaaa-1111-4111-8111-111111111111","host":"{{host}}","network":"{{network}}" } }
                """);
            await Assert.That(() => RemoteAHP.Demo.DemoSession.Read(file)).Throws<InvalidDataException>();
        }
        finally { File.Delete(file); }
    }

    [Test, Timeout(30000)]
    [Arguments("other", false)]
    [Arguments("demo", true)]
    public async Task RejectsUnknownAliasOrUntrustedRelayWithoutLeakingKey(string alias, bool reachedRelay, CancellationToken ct)
    {
        const string key = "synthetic-demo-key";
        var dir = Directory.CreateTempSubdirectory("demo-client-");
        var name = OperatingSystem.IsWindows() ? "RemoteAHP.Demo.exe" : "RemoteAHP.Demo";
        var info = new ProcessStartInfo(Path.Combine(AppContext.BaseDirectory, name))
        {
            UseShellExecute = false,
            RedirectStandardOutput = true,
            RedirectStandardInput = true,
            RedirectStandardError = true,
            WorkingDirectory = dir.FullName,
            ArgumentList = { "connect", alias, "--sessions-file", "sessions.json", "--stdio" }
        };
        info.Environment["PATH"] = dir.FullName;
        try
        {
            File.WriteAllText(Path.Combine(dir.FullName, "sessions.json"), """
                {"demo":{"sandbox_id":"aaaaaaaa-1111-4111-8111-111111111111","host":"test.env.azurecontainerapps.io","ip":"10.203.1.4"}}
                """);
            File.WriteAllText(Path.Combine(dir.FullName, "relay.id"), "invalid-id");
            using var process = Process.Start(info)!;
            try
            {
                if (reachedRelay) await process.StandardInput.WriteLineAsync(key);
                process.StandardInput.Close();
                var output = process.StandardOutput.ReadToEndAsync(ct);
                var errors = process.StandardError.ReadToEndAsync(ct);
                await process.WaitForExitAsync(ct);
                var diagnostics = await errors;
                await Assert.That(process.ExitCode).IsEqualTo(1);
                await Assert.That((await output).Length).IsEqualTo(0);
                await Assert.That(diagnostics.Contains("Demo only:")).IsEqualTo(reachedRelay);
                await Assert.That(diagnostics.Contains("demo setup failed")).IsTrue();
                await Assert.That(diagnostics.Contains(key) || diagnostics.Contains("invalid-id")).IsFalse();
            }
            finally
            {
                if (!process.HasExited) process.Kill(true);
            }
        }
        finally { dir.Delete(true); }
    }
}
