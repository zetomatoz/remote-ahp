using System.Net.WebSockets;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using RemoteAHP.IntegrationTests.Foundry;
using RemoteAHP.Transport;

namespace RemoteAHP.IntegrationTests.Bridge;

// TUnit creates one fixture per case, with a fresh loopback port.
public abstract class AgentHostFixture
{
    private protected ModelHost Model { get; } = new();
    private WebApplication server = null!;
    protected string Address => WebSocketBridge.LocalAddress(server);

    [Before(Test)]
    public async Task StartHost(CancellationToken ct)
    {
        server = WebSocketBridge.Create();
        server.Map("/direct", branch => branch.Run(CheckHandshake));
        server.Map("/echo", branch => branch.Run(Echo));
        server.Map("/model", branch => branch.Run(Model.Respond));
        await server.StartAsync(ct);
    }

    [After(Test)]
    public async Task StopHost()
    {
        await server.StopAsync();
        await server.DisposeAsync();
    }

    static async Task CheckHandshake(HttpContext context)
    {
        var request = context.Request;
        var mode = request.Path.Value;
        if (mode is not ("/token" or "/bearer" or "/none") ||
            request.Headers.Authorization.ToString() != (mode == "/bearer" ? "Bearer example" : "") ||
            request.QueryString.Value != (mode == "/token" ? "?tkn=a%2Bb%26c" : ""))
        {
            context.Response.StatusCode = 403;
            return;
        }

        using var accepted = await context.WebSockets.AcceptWebSocketAsync();
        await accepted.CloseOutputAsync(WebSocketCloseStatus.NormalClosure, "", context.RequestAborted);
    }

    // Echo fragments without parsing them so the peer is independent of the bridge implementation.
    static async Task Echo(HttpContext context)
    {
        using var echo = await context.WebSockets.AcceptWebSocketAsync();
        var buffer = new byte[4096];
        var ct = context.RequestAborted;
        try
        {
            while (true)
            {
                var part = await echo.ReceiveAsync(buffer.AsMemory(), ct);
                if (part.MessageType == WebSocketMessageType.Close)
                {
                    await echo.CloseOutputAsync(WebSocketCloseStatus.NormalClosure, "", ct);
                    return;
                }

                await echo.SendAsync(buffer.AsMemory(0, part.Count), part.MessageType, part.EndOfMessage, ct);
            }
        }
        catch (WebSocketException) when (echo.State == WebSocketState.Aborted) { }
    }
}
