using System.Net;
using System.Net.WebSockets;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Builder;
using RemoteAHP.Authentication;
using RemoteAHP.Transport;
using RemoteAHP.Trial;

namespace RemoteAHP.IntegrationTests.Trial;

[Timeout(15000)]
public class TrialTransportTests
{
    private const string Id = "/subscriptions/aaaaaaaa-1111-4111-8111-111111111111/resourceGroups/offline/providers/Microsoft.ContainerInstance/containerGroups/acawss-pair-abcdef123456";
    private const string Terminal = "wss://test.eastus2.atlas.cloudapp.azure.com:19390/execstream/sessionId/test";
    private readonly TaskCompletionSource<WebSocket> peer = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private readonly TaskCompletionSource done = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private readonly WebApplication app = WebSocketBridge.Create();
    private readonly List<string> requests = [];
    private Uri Address => new(WebSocketBridge.LocalAddress(app));

    [Before(Test)]
    public async Task Start(CancellationToken ct)
    {
        app.Run(async context =>
        {
            var request = context.Request;
            if (request.Path == "/denied")
            {
                var credential = request.Headers.Authorization.ToString();
                requests.Add(credential + request.QueryString);
                if (!request.QueryString.HasValue)
                {
                    context.Response.StatusCode = credential == "Bearer valid" ? 403 : 401;
                    return;
                }
            }
            using var socket = await context.WebSockets.AcceptWebSocketAsync();
            peer.TrySetResult(socket);
            await done.Task.WaitAsync(context.RequestAborted);
        });
        await app.StartAsync(ct);
    }

    [After(Test)]
    public async Task Stop(CancellationToken ct)
    {
        done.TrySetResult();
        await app.StopAsync(ct);
        await app.DisposeAsync();
    }

    private Task<ClientWebSocket> Connect(CancellationToken ct) =>
        WebSocketTransport.Open(Address, null, WebSocketTransport.CreateHandler(), ct);

    private async Task Send(string text, CancellationToken ct) =>
        await (await peer.Task.WaitAsync(ct)).SendAsync(Encoding.ASCII.GetBytes(text).AsMemory(), WebSocketMessageType.Binary, true, ct);

    [Test]
    public async Task DenialsOmitKeyAndRealHandshakeUsesBothCredentials(CancellationToken ct)
    {
        var ingress = new TrialIngress(new Uri(Address, "denied"), "key", new Tokens(), () => WebSocketTransport.CreateHandler());
        await ingress.VerifyDenials();
        using var client = await ingress.Open(ct);
        await Assert.That(string.Join("|", requests)).IsEqualTo("|Bearer invalid|Bearer valid|Bearer valid?tkn=key");
    }

    [Test]
    public async Task UnexpectedUpgradeFailsDenialCheck(CancellationToken ct)
    {
        var ingress = new TrialIngress(Address, "key", new Tokens(), () => WebSocketTransport.CreateHandler());
        await Assert.That(() => ingress.VerifyDenials().WaitAsync(ct)).Throws<InvalidOperationException>();
    }

    [Test]
    public async Task RejectsUnownedTerminal(CancellationToken ct)
    {
        await Assert.That(() => RelayTerminal.Open("not-an-id", ct)).Throws<InvalidDataException>();
        await Assert.That(() => RelayTerminal.Open(Id, ct, (_, _, _) => Task.FromResult("foreign"),
            (_, _, _, _) => throw new IOException())).Throws<InvalidOperationException>();
    }

    [Test]
    [Arguments("ws://test.eastus2.atlas.cloudapp.azure.com:19390/execstream/sessionId/1")]
    [Arguments("wss://test.eastus2.atlas.cloudapp.azure.com:443/execstream/sessionId/1")]
    [Arguments("wss://test.eastus2.atlas.cloudapp.azure.com:19390/other")]
    [Arguments("wss://user@test.eastus2.atlas.cloudapp.azure.com:19390/execstream/sessionId/1")]
    [Arguments("wss://test.example.org:19390/execstream/sessionId/1")]
    public async Task RejectsUnexpectedTerminalBeforeConnecting(string address, CancellationToken ct)
    {
        await Assert.That(() => RelayTerminal.Open(Id, ct, (_, _, args) => Response(args, address),
            (_, _, _, _) => throw new IOException())).Throws<InvalidDataException>();
    }

    private static Task<string> Response(string[] args, string endpoint) =>
        Task.FromResult(args[0] == "container" ? "abcdef123456" :
            JsonSerializer.Serialize(new { webSocketUri = endpoint, password = "one-use" }));

    [Test]
    public async Task ValidatedSessionSendsPasswordToTerminal(CancellationToken ct)
    {
        using var client = await RelayTerminal.Open(Id, ct, (_, _, args) => Response(args, Terminal),
            (uri, bearer, handler, token) => uri.AbsoluteUri == Terminal && bearer == null
                ? WebSocketTransport.Open(Address, null, handler, token) : throw new InvalidOperationException());
        var bytes = new byte[64];
        var frame = await (await peer.Task.WaitAsync(ct)).ReceiveAsync(bytes.AsMemory(), ct);
        await Assert.That(Encoding.ASCII.GetString(bytes, 0, frame.Count)).IsEqualTo("one-use");
    }

    [Test]
    public async Task ReassemblesReadyAndFramesAcrossChunksIgnoringTerminalEcho(CancellationToken ct)
    {
        using var client = await Connect(ct);
        await Send("REA", ct);
        await Send("DY test 127.0.0.1\r\n0:YQ== \r\n0:Y", ct);
        await Send("WJj\n1:ZA==\n", ct);
        using var stream = await TrialStream.Accept(client, "test", IPAddress.Loopback, ct);
        var buffer = new byte[4];
        await stream.ReadExactlyAsync(buffer.AsMemory(0, 1), ct);
        await stream.ReadExactlyAsync(buffer.AsMemory(1), ct);
        await Assert.That(Encoding.ASCII.GetString(buffer)).IsEqualTo("abcd");
        await (await peer.Task).CloseOutputAsync(WebSocketCloseStatus.NormalClosure, "", ct);
        await Assert.That(await stream.ReadAsync(buffer, ct)).IsEqualTo(0);
    }

    [Test]
    public async Task SplitsWritesAt768Bytes(CancellationToken ct)
    {
        using var stream = new TrialStream(await Connect(ct));
        var data = Enumerable.Range(0, 769).Select(x => (byte)x).ToArray();
        await stream.WriteAsync(data, ct);
        var packet = new byte[2048];
        for (int i = 0; i < 2; i++)
        {
            var frame = await (await peer.Task.WaitAsync(ct)).ReceiveAsync(packet.AsMemory(), ct);
            var expected = $"{i}:" + Convert.ToBase64String(data, i * 768, i == 0 ? 768 : 1) + " \n";
            await Assert.That(Encoding.ASCII.GetString(packet, 0, frame.Count)).IsEqualTo(expected);
        }
    }

    [Test]
    public async Task RejectsWrongDestinationAndDisposesClient(CancellationToken ct)
    {
        using var client = await Connect(ct);
        await Send("READY test 127.0.0.2\n", ct);
        await Assert.That(() => TrialStream.Accept(client, "test", IPAddress.Loopback, ct)).Throws<IOException>();
        await Assert.That(client.State == WebSocketState.Open).IsFalse();
    }

    [Test]
    [Arguments("1:YQ==\n")]
    [Arguments("0:invalid!\n")]
    [Arguments("too-long")]
    [Arguments("unterminated")]
    public async Task RejectsInvalidPacket(string packet, CancellationToken ct)
    {
        using var stream = new TrialStream(await Connect(ct));
        await Send(packet switch
        {
            "too-long" => "0:" + new string('A', 4100) + "\n",
            "unterminated" => new string('A', 4100),
            _ => packet
        }, ct);
        var read = () => stream.ReadAsync(new byte[1], ct).AsTask();
        if (packet.StartsWith("0:")) await Assert.That(read).Throws<FormatException>();
        else await Assert.That(read).Throws<IOException>();
    }

    private sealed class Tokens : IAccessTokenProvider
    {
        public ValueTask<AccessToken> GetTokenAsync(CancellationToken cancellationToken) =>
            ValueTask.FromResult(new AccessToken("valid", DateTimeOffset.UtcNow.AddMinutes(1)));
    }

    [Test]
    public async Task StreamSupportsSequentialIoOnly(CancellationToken ct)
    {
        using var stream = new TrialStream(await Connect(ct));
        await Assert.That(stream.CanRead && stream.CanWrite && !stream.CanSeek).IsTrue();
        await Assert.That(() => stream.Seek(0, SeekOrigin.Begin)).Throws<NotSupportedException>();
        await Assert.That(() => stream.SetLength(0)).Throws<NotSupportedException>();
        await Assert.That(() => stream.Length).Throws<NotSupportedException>();
        await Assert.That(() => stream.Position).Throws<NotSupportedException>();
    }

    [Test]
    public async Task FailedPasswordSendDisposesTerminal(CancellationToken ct)
    {
        using var client = await Connect(ct);
        client.Abort();
        await Assert.That(() => RelayTerminal.Open(Id, ct, (_, _, args) => Response(args, Terminal),
            (_, _, handler, _) =>
            {
                handler.Dispose();
                return Task.FromResult(client);
            })).Throws<ObjectDisposedException>();
    }
}
