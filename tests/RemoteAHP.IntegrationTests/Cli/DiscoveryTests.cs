using System.Diagnostics;
using System.Text.Json;
using RemoteAHP.IntegrationTests.Bridge;

namespace RemoteAHP.IntegrationTests.Cli;

public partial class CliTests
{
    [Test, Timeout(30000)]
    public async Task DefaultProfileIsPrivateAndSafelyQuoted(CancellationToken ct)
    {
        var temp = dir.CreateSubdirectory("O'Brien profile");
        var info = StartInfo("connect", Direct, "--auth", "token");
        foreach (var name in new[] { "TEMP", "TMP", "TMPDIR" }) info.Environment[name] = temp.FullName;
        using var child = Process.Start(info)!;
        try
        {
            await child.StandardInput.WriteLineAsync(Marker);
            child.StandardInput.Close();
            string line = await child.StandardError.ReadLineAsync(ct) ?? throw new EndOfStreamException();
            var profile = temp.GetDirectories("remote-ahp-*").Single();
            var path = Path.Combine(profile.FullName, "User", "settings.json");
            EndpointFileTests.CheckPrivateFile(path);
            using var doc = JsonDocument.Parse(await File.ReadAllBytesAsync(path, ct));
            var settings = doc.RootElement;
            var entry = settings.GetProperty("chat.remoteAgentHosts")[0];
            string token = entry.GetProperty("connectionToken").GetString()!;
            if (token.Length != 64 || token == Marker || line.Contains(token) || line.Contains(Marker))
                throw new InvalidOperationException("Unsafe launch output.");
            await Assert.That(settings.GetProperty("chat.tools.terminal.enableAutoApprove").GetBoolean()).IsFalse();
            await Assert.That(entry.GetProperty("address").GetString()!.StartsWith("ws://127.0.0.1:")).IsTrue();
            string Quote(string value) => "'" + value.Replace("'", OperatingSystem.IsWindows() ? "''" : "'\\''") + "'";
            var expected = $"code --agents --user-data-dir {Quote(profile.FullName)} --extensions-dir {Quote(Path.Combine(profile.FullName, "extensions"))}";
            await Assert.That(line == expected).IsTrue();
            await ClientShutdown.Stop(child);
            await Assert.That((await child.StandardOutput.ReadToEndAsync(ct)).Length).IsEqualTo(0);
        }
        finally
        {
            if (!child.HasExited) child.Kill(true);
        }
    }

    [Test, Timeout(30000)]
    [Arguments(false, 15, false)]
    [Arguments(false, 16, true)]
    [Arguments(false, 1024, true)]
    [Arguments(false, 1025, false)]
    [Arguments(true, 16384, true)]
    [Arguments(true, 16385, false)]
    [Arguments(true, -1, false)]
    [Arguments(false, -1, false)]
    public async Task EnforcesCredentialBounds(bool direct, int length, bool valid, CancellationToken ct)
    {
        var info = direct ? StartInfo("connect", Direct, "--auth", "bearer", "--stdio")
            : StartInfo("connect", "fix", "--sessions-file", Map, "--stdio");
        var secret = length < 0 ? Marker + "\nsecond" : new string('x', length);
        using var child = Process.Start(info)!;
        try
        {
            await child.StandardInput.WriteAsync(secret + "\r\n");
            child.StandardInput.Close();
            var line = await child.StandardOutput.ReadLineAsync(ct);
            if (valid)
            {
                if (line == null || line.Contains(secret)) throw new InvalidOperationException("Invalid endpoint output.");
                await ClientShutdown.Stop(child);
            }
            else
            {
                await child.WaitForExitAsync(ct);
                await Assert.That(line == null && child.ExitCode == 1).IsTrue();
            }
            var diagnostics = await child.StandardError.ReadToEndAsync(ct);
            await Assert.That(diagnostics.Contains(length < 0 ? Marker : secret)).IsFalse();
            if (!valid) await Assert.That(diagnostics.Contains("Agent Host credential")).IsTrue();
        }
        finally
        {
            if (!child.HasExited) child.Kill(true);
        }
    }
}
