using System.Net;
using System.Net.WebSockets;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Http.Features;

namespace RemoteAHP.Transport;

internal static class WebSocketBridge
{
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
        app.UseWebSockets(new WebSocketOptions { KeepAliveInterval = TimeSpan.FromSeconds(7) });
        return app;
    }

    public static string LocalAddress(WebApplication app) => app.Urls.Single().Replace("http://", "ws://");

    public static void Map(WebApplication app, string secret, Func<CancellationToken, Task<ClientWebSocket>> connect)
    {
        app.Run(async context =>
        {
            var ct = context.RequestAborted;
            var target = context.Features.Get<IHttpRequestFeature>()?.RawTarget ?? "";
            if (!context.WebSockets.IsWebSocketRequest || !CryptographicOperations.FixedTimeEquals(
                Encoding.UTF8.GetBytes(target), Encoding.UTF8.GetBytes("/?tkn=" + secret)))
            {
                context.Response.StatusCode = 403;
                return;
            }

            using var local = await context.WebSockets.AcceptWebSocketAsync();
            try
            {
                using var stop = CancellationTokenSource.CreateLinkedTokenSource(ct, app.Lifetime.ApplicationStopping);
                using var upstream = await connect(stop.Token);
                var send = Pump(local, upstream, stop.Token);
                var receive = Pump(upstream, local, stop.Token);
                await Task.WhenAny(send, receive);
                stop.Cancel();
                try { await Task.WhenAll(send, receive); } catch (OperationCanceledException) { }
            }
            catch (Exception ex) { Console.Error.WriteLine($"remote-ahp: AHP relay ended ({ex.GetBaseException().GetType().Name})"); }
        });
    }

    internal static async Task Pump(WebSocket from, WebSocket to, CancellationToken ct)
    {
        const int limit = 16 * 1024 * 1024;
        var chunk = new byte[16384];
        using var buffer = new MemoryStream();
        while (true)
        {
            var part = await from.ReceiveAsync(chunk.AsMemory(), ct);
            if (part.MessageType == WebSocketMessageType.Close) return;
            if (part.MessageType != WebSocketMessageType.Text || buffer.Length + part.Count > limit)
                throw new InvalidDataException();
            buffer.Write(chunk, 0, part.Count);
            if (!part.EndOfMessage) continue;
            var message = buffer.GetBuffer().AsMemory(0, (int)buffer.Length);
            using (var json = JsonDocument.Parse(message))
                if (json.RootElement.GetProperty("jsonrpc").GetString() != "2.0") throw new FormatException();
            await to.SendAsync(message, WebSocketMessageType.Text, true, ct);
            buffer.SetLength(0);
        }
    }
}
