using System.Net;
using System.Net.WebSockets;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Http.Features;

namespace RemoteAHP.Transport;

/// <summary>
/// A loopback WebSocket endpoint shared by all AHP clients and upstream providers.
/// Each authenticated client gets one upstream. Either socket closing ends both directions.
/// The bridge checks JSON-RPC framing but leaves AHP semantics and tool approval to the peers.
/// </summary>
internal static class WebSocketBridge
{
    /// <summary>Bind an ephemeral IPv4 port. Suppress access logs containing connection tokens.</summary>
    public static WebApplication Create()
    {
        var builder = WebApplication.CreateEmptyBuilder(new WebApplicationOptions());
        builder.WebHost.UseKestrelCore().ConfigureKestrel(options =>
        {
            options.AddServerHeader = false;
            options.Listen(IPAddress.Loopback, 0);
        });
        builder.Logging.ClearProviders();

        var app = builder.Build();
        app.UseWebSockets(new WebSocketOptions { KeepAliveInterval = WebSocketTransport.KeepAliveInterval });
        return app;
    }

    /// <summary>Read the assigned port after Kestrel starts, without exposing the secret.</summary>
    public static string LocalAddress(WebApplication app) =>
        new UriBuilder(app.Urls.Single()) { Scheme = Uri.UriSchemeWs }.Uri.GetLeftPart(UriPartial.Authority);

    /// <summary>Require the exact local token before opening any remote connection.</summary>
    public static void Map(WebApplication app, string secret, Func<CancellationToken, Task<ClientWebSocket>> connect)
    {
        var expected = Encoding.UTF8.GetBytes(WebSocketTransport.LocalTarget(secret));
        app.Run(async context =>
        {
            var target = context.Features.Get<IHttpRequestFeature>()?.RawTarget ?? string.Empty;
            if (!context.WebSockets.IsWebSocketRequest ||
                !CryptographicOperations.FixedTimeEquals(Encoding.UTF8.GetBytes(target), expected))
            {
                context.Response.StatusCode = StatusCodes.Status403Forbidden;
                return;
            }

            using var local = await context.WebSockets.AcceptWebSocketAsync();
            using var stop = CancellationTokenSource.CreateLinkedTokenSource(
                context.RequestAborted, app.Lifetime.ApplicationStopping);
            try
            {
                using var upstream = await connect(stop.Token);
                Console.Error.WriteLine("Connected client to remote Agent Host.");

                await Relay(local, upstream, stop);
            }
            catch (OperationCanceledException) when (stop.IsCancellationRequested)
            {
                // The other direction closed or the application stopped.
            }
            catch (Exception error)
            {
                Console.Error.WriteLine($"remote-ahp: AHP relay ended ({error.GetBaseException().GetType().Name})");
            }
        });
    }

    private static async Task Relay(WebSocket local, WebSocket upstream, CancellationTokenSource pair)
    {
        var outgoing = Pump(local, upstream, pair);
        var incoming = Pump(upstream, local, pair);
        var first = await Task.WhenAny(outgoing, incoming);
        if (!first.IsCompletedSuccessfully)
            pair.Cancel();

        // A normal close leaves the reverse pump alive to carry the acknowledgement.
        await Task.WhenAll(outgoing, incoming);
    }

    /// <summary>Forward the original bytes after validation, preserving unknown fields and JSON formatting.</summary>
    private static async Task Pump(WebSocket from, WebSocket to, CancellationTokenSource pair)
    {
        var ct = pair.Token;
        var chunk = new byte[JsonRpc.ChunkBytes];
        using var buffer = new MemoryStream();

        while (await JsonRpc.Receive(from, buffer, chunk, ct))
        {
            if (to.State == WebSocketState.CloseReceived)
                continue; // Only drain in-flight data until the peer acknowledges close.

            var message = buffer.GetBuffer().AsMemory(0, (int)buffer.Length);
            using (var json = JsonDocument.Parse(message))
            {
                if (json.RootElement.GetProperty(JsonRpc.VersionField).GetString() != JsonRpc.Version)
                    throw new FormatException("Expected JSON-RPC 2.0.");
            }

            await to.SendAsync(message, WebSocketMessageType.Text, true, ct);
        }

        // Only this pump writes to "to". Bound both the close send and the peer's reply.
        // Peer-supplied reasons can contain private diagnostics.
        pair.CancelAfter(TimeSpan.FromSeconds(5));
        var status = from.CloseStatus is null or WebSocketCloseStatus.Empty
            ? WebSocketCloseStatus.NormalClosure : from.CloseStatus.Value;
        await to.CloseOutputAsync(status, null, ct);
    }
}
