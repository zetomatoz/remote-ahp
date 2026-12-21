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
    public static Task<int> Run(ConnectCommand command, Func<CancellationToken, Task<ClientWebSocket>> open) =>
        Run(command.Delivery, (command.Target as AzureTarget)?.FoundryAccount, open);

    internal static async Task<int> Run(EndpointDelivery delivery, string? account, Func<CancellationToken, Task<ClientWebSocket>> open)
    {
        var stage = ListenerStage;
        try
        {
            await using var app = WebSocketBridge.Create();
            var shutdown = app.Lifetime.ApplicationStopping;
            stage = "remote Agent Host connection";
            using var socket = account == null ? null : await open(shutdown);
            FoundryRegistration? registration = null;
            if (account != null && socket != null)
            {
                stage = "Foundry registration";
                registration = new FoundryRegistration(socket);
                await registration.Register(account, shutdown);
            }

            stage = ListenerStage;
            var secret = await StartListener(app, open);

            stage = delivery.Stage;
            delivery.Publish(WebSocketBridge.LocalAddress(app), secret);

            stage = "bridge lifetime";
            if (registration == null)
                await app.WaitForShutdownAsync();
            else
                await KeepRegistrationAlive(app, registration, shutdown);

            return 0;
        }
        catch (Exception error)
        {
            return ReportFailure(stage, error);
        }
    }

    private static async Task<string> StartListener(WebApplication app, Func<CancellationToken, Task<ClientWebSocket>> open)
    {
        var secret = Convert.ToHexString(RandomNumberGenerator.GetBytes(32));
        WebSocketBridge.Map(app, secret, open);
        await app.StartAsync();
        return secret;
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
