using System.Diagnostics;

namespace RemoteAHP.IntegrationTests;

internal static class ClientShutdown
{
    // Let Kestrel stop and coverage collectors flush before the process exits.
    public static async Task Stop(Process client)
    {
        if (client.HasExited) return;
        try
        {
            if (!OperatingSystem.IsWindows())
            {
                using var signal = Process.Start("/bin/kill", ["-TERM", client.Id.ToString()])!;
                await signal.WaitForExitAsync();
                await client.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(12));
                if (client.ExitCode != 0) throw new InvalidOperationException("Bridge shutdown failed.");
            }
        }
        finally
        {
            if (!client.HasExited) client.Kill(true);
            await client.WaitForExitAsync();
        }
    }
}
