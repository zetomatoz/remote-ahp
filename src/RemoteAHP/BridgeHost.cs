using System.Net.WebSockets;
using System.Security.Cryptography;
using RemoteAHP.Commands;
using RemoteAHP.Integrations;
using RemoteAHP.Models;
using RemoteAHP.Transport;

namespace RemoteAHP;

/// <summary>Owns the local listener, endpoint discovery and optional model registration.</summary>
internal static class BridgeHost
{
    private const string ListenerStage = "loopback listener";

    /// <param name="command">Selects client discovery and optional model registration.</param>
    /// <param name="open">Creates a new authenticated upstream for each client or registration.</param>
    public static async Task<int> Run(ConnectCommand command, Func<CancellationToken, Task<ClientWebSocket>> open)
    {
        var stage = ListenerStage;
        try
        {
            await using var app = WebSocketBridge.Create();
            var shutdown = app.Lifetime.ApplicationStopping;
            var account = command.Azure?.FoundryAccount;

            // Only a model source needs a socket before the first local client arrives.
            stage = "remote Agent Host connection";
            using var registration = account == null ? null : await open(shutdown);
            var foundry = registration == null ? null : new FoundryRegistration(registration);
            stage = "Foundry registration";
            if (foundry != null)
                await foundry.Register(account!, shutdown);

            stage = ListenerStage;
            var secret = Convert.ToHexString(RandomNumberGenerator.GetBytes(32));
            WebSocketBridge.Map(app, secret, open);
            await app.StartAsync();

            stage = command.Stdio ? "local endpoint pipe"
                : command.EndpointPath != null ? "local endpoint file" : "VS Code profile";
            DeliverEndpoint(command, WebSocketBridge.LocalAddress(app), secret);

            stage = "bridge lifetime";
            if (foundry == null)
                await app.WaitForShutdownAsync();
            else
                await KeepRegistrationAlive(app, foundry, shutdown);

            return 0;
        }
        catch (Exception error)
        {
            return ReportFailure(stage, error);
        }
    }

    private static void DeliverEndpoint(ConnectCommand command, string address, string secret)
    {
        if (command.Stdio)
        {
            using var output = Console.OpenStandardOutput();
            EndpointFile.Write(output, address, secret);
            output.WriteByte((byte)'\n');
            output.Flush();
        }
        else if (command.EndpointPath is string path)
        {
            EndpointFile.Create(path, address, secret);
            Console.Error.WriteLine("Local WebSocket endpoint ready. Keep the endpoint file private.");
        }
        else
        {
            VSCodeProfile.LaunchInstructions(address, secret);
        }
    }

    private static async Task KeepRegistrationAlive(
        WebApplication app, FoundryRegistration foundry, CancellationToken shutdown)
    {
        try
        {
            await foundry.Maintain(shutdown);
        }
        catch (OperationCanceledException) when (shutdown.IsCancellationRequested)
        {
            // Normal application shutdown interrupted the receive loop.
        }
        finally
        {
            await app.StopAsync();
        }
    }

    // Exception messages may contain a URL, credential or local path.
    public static int ReportFailure(string stage, Exception error)
    {
        Console.Error.WriteLine($"remote-ahp: {stage} failed ({error.GetBaseException().GetType().Name})");
        return 1;
    }
}
