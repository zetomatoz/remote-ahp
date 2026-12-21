using System.Net.WebSockets;
using System.Threading.Channels;
using Microsoft.AspNetCore.Builder;
using RemoteAHP.Transport;

namespace RemoteAHP.IntegrationTests.Bridge;

// Exercise real loopback sockets. Each upstream is handed to the test in connection order.
[Timeout(45_000)]
public class RelayTests
{
    private readonly Channel<WebSocket> peers = Channel.CreateUnbounded<WebSocket>();
    private readonly TaskCompletionSource release = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private WebApplication host = null!;
    private DirectServer target = null!;

    [Before(Test)]
    public async Task StartPeer(CancellationToken ct)
    {
        host = WebSocketBridge.Create();
        host.Run(async context =>
        {
            using var peer = await context.WebSockets.AcceptWebSocketAsync();
            await peers.Writer.WriteAsync(peer, ct);
            await release.Task.WaitAsync(ct);
        });
        await host.StartAsync(ct);
        target = DirectServer.Parse(WebSocketBridge.LocalAddress(host), null);
    }

    [After(Test)]
    public async Task StopPeer(CancellationToken ct)
    {
        release.TrySetResult();
        await host.StopAsync(ct);
        await host.DisposeAsync();
    }

    [Test]
    public async Task ClientAndUpstreamCloseIndependently(CancellationToken ct)
    {
        await using var bridge = WebSocketBridge.Create();
        WebSocketBridge.Map(bridge, "test", token => target.Open(null, token));
        await bridge.StartAsync(ct);
        try
        {
            using var first = await Connect(bridge, ct);
            var firstHost = await peers.Reader.ReadAsync(ct);
            using var second = await Connect(bridge, ct);
            var secondHost = await peers.Reader.ReadAsync(ct);
            await CheckClose(firstHost, first, ct);

            // Closing one upstream must leave the other pair usable and independent.
            var ping = """{"jsonrpc":"2.0","id":2,"method":"ping"}"""u8.ToArray();
            await second.SendAsync(ping.AsMemory(), WebSocketMessageType.Text, true, ct);
            using var buffer = new MemoryStream();
            if (!await JsonRpc.Receive(secondHost, buffer, new byte[16], ct) || !ping.SequenceEqual(buffer.ToArray()))
                throw new InvalidDataException("Second connection lost its message.");
            await CheckClose(second, secondHost, ct);
            if (peers.Reader.TryRead(out _))
                throw new InvalidOperationException("Relay unexpectedly reconnected.");
        }
        finally
        {
            await bridge.StopAsync(ct);
        }
    }

    static Task<ClientWebSocket> Connect(WebApplication app, CancellationToken ct) =>
        WebSocketTransport.Open(new Uri(WebSocketBridge.LocalAddress(app) + "/?tkn=test"),
            null, WebSocketTransport.CreateHandler(), ct);

    static async Task CheckClose(WebSocket sender, WebSocket receiver, CancellationToken ct)
    {
        await sender.CloseOutputAsync(WebSocketCloseStatus.NormalClosure, "private reason", ct);
        await ExpectClose(receiver, ct);
        await receiver.CloseOutputAsync(WebSocketCloseStatus.NormalClosure, "", ct);
        await ExpectClose(sender, ct);
    }

    static async Task ExpectClose(WebSocket socket, CancellationToken ct)
    {
        var part = await socket.ReceiveAsync(new byte[128].AsMemory(), ct);
        if (part.MessageType != WebSocketMessageType.Close || socket.CloseStatus != WebSocketCloseStatus.NormalClosure ||
            !string.IsNullOrEmpty(socket.CloseStatusDescription))
            throw new InvalidDataException("Expected a clean close without forwarding peer diagnostics.");
    }

    [Test]
    public async Task ShutdownCancelsPendingConnection(CancellationToken ct)
    {
        var started = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var cancelled = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        await using var app = WebSocketBridge.Create();
        WebSocketBridge.Map(app, "test", async token =>
        {
            using var registration = token.Register(() => cancelled.TrySetResult());
            started.SetResult();
            await Task.Delay(Timeout.Infinite, token);
            throw new InvalidOperationException();
        });
        await app.StartAsync(ct);
        using var client = await Connect(app, ct);
        await started.Task.WaitAsync(ct);
        await app.StopAsync(ct);
        await cancelled.Task.WaitAsync(ct);
    }

    [Test]
    [Arguments(false)]
    [Arguments(true)]
    public async Task EnforcesMessageLimit(bool extra, CancellationToken ct)
    {
        using var sender = await target.Open(null, ct);
        var receiver = await peers.Reader.ReadAsync(ct);
        const int limit = 16 * 1024 * 1024;
        var chunk = new byte[16 * 1024];
        using var data = new MemoryStream();
        var read = JsonRpc.Receive(receiver, data, new byte[chunk.Length], ct);
        for (int sent = 0; sent < limit; sent += chunk.Length)
            await sender.SendAsync(chunk.AsMemory(), WebSocketMessageType.Text, !extra && sent + chunk.Length == limit, ct);

        if (!extra)
        {
            if (!await read || data.Length != limit)
                throw new InvalidDataException("Rejected an exact-limit message.");
            return;
        }

        await sender.SendAsync(chunk.AsMemory(0, 1), WebSocketMessageType.Text, true, ct);
        await Assert.That(() => read).Throws<InvalidDataException>();
    }

    [Test]
    [Arguments("binary", true)]
    [Arguments("malformed", false)]
    [Arguments("version", true)]
    [Arguments("version", false)]
    public async Task InvalidFrameEndsBothPumpsWithoutForwarding(string problem, bool outbound, CancellationToken ct)
    {
        await using var bridge = WebSocketBridge.Create();
        WebSocketBridge.Map(bridge, "test", token => target.Open(null, token));
        await bridge.StartAsync(ct);
        try
        {
            using var client = await Connect(bridge, ct);
            var peer = await peers.Reader.ReadAsync(ct);
            var from = outbound ? (WebSocket)client : peer;
            var to = outbound ? peer : client;
            var payload = problem == "malformed" ? "{"u8.ToArray() : """{"jsonrpc":"1.0"}"""u8.ToArray();
            var kind = problem == "binary" ? WebSocketMessageType.Binary : WebSocketMessageType.Text;
            await from.SendAsync(payload.AsMemory(), kind, true, ct);
            await ExpectDisconnect(to, ct);
            await ExpectDisconnect(from, ct);
        }
        finally { await bridge.StopAsync(ct); }
    }

    [Test, Timeout(15000)]
    public async Task MissingCloseAcknowledgementIsBounded(CancellationToken ct)
    {
        await using var bridge = WebSocketBridge.Create();
        WebSocketBridge.Map(bridge, "test", token => target.Open(null, token));
        await bridge.StartAsync(ct);
        try
        {
            using var client = await Connect(bridge, ct);
            var peer = await peers.Reader.ReadAsync(ct);
            await client.CloseOutputAsync(WebSocketCloseStatus.NormalClosure, "sensitive", ct);
            await ExpectClose(peer, ct);
            await peer.SendAsync("""{"jsonrpc":"2.0"}"""u8.ToArray().AsMemory(), WebSocketMessageType.Text, true, ct);
            await ExpectDisconnect(client, ct);
        }
        finally { await bridge.StopAsync(ct); }
    }

    [Test]
    public async Task OrdinaryHttpRequestCannotStartUpstream(CancellationToken ct)
    {
        using var http = new HttpClient(new SocketsHttpHandler { UseProxy = false });
        await using var bridge = WebSocketBridge.Create();
        var attempts = 0;
        WebSocketBridge.Map(bridge, "test", token =>
        {
            attempts++;
            return target.Open(null, token);
        });
        await bridge.StartAsync(ct);
        try
        {
            using var response = await http.GetAsync(bridge.Urls.Single() + "/?tkn=test", ct);
            await Assert.That((int)response.StatusCode).IsEqualTo(403);
            await Assert.That(attempts).IsEqualTo(0);
        }
        finally { await bridge.StopAsync(ct); }
    }

    private static async Task ExpectDisconnect(WebSocket socket, CancellationToken ct)
    {
        try
        {
            var frame = await socket.ReceiveAsync(new byte[128].AsMemory(), ct);
            await Assert.That(frame.MessageType).IsEqualTo(WebSocketMessageType.Close);
        }
        catch (WebSocketException) when (!ct.IsCancellationRequested) { }
    }
}
