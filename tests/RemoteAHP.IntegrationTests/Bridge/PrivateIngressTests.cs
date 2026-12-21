using System.Net;
using System.Net.Sockets;
using System.Net.WebSockets;
using RemoteAHP.Authentication;
using RemoteAHP.Transport;

namespace RemoteAHP.IntegrationTests.Bridge;

public class PrivateIngressTests
{
    private const string Host = "demo--8080.private.azurecontainerapps.io";
    private static readonly IPAddress Approved = IPAddress.Parse("10.203.1.4");
    private readonly Tokens tokens = new();

    [Test]
    [Arguments("")]
    [Arguments("10.203.1.5")]
    [Arguments("10.203.1.4,10.203.1.5")]
    [Arguments("10.203.1.4,::1")]
    public async Task RejectsUntrustedDnsBeforeAcquiringCredentials(string values)
    {
        var answers = values.Split(',', StringSplitOptions.RemoveEmptyEntries).Select(IPAddress.Parse).ToArray();
        var ingress = new PrivateIngress(Host, Approved, "host-key", tokens)
        {
            Resolve = (_, _) => Task.FromResult(answers),
            Upgrade = (_, _, _, _) => throw new InvalidOperationException()
        };
        await Assert.That(() => ingress.Open(default)).Throws<InvalidDataException>();
        await Assert.That(tokens.Calls).IsEqualTo(0);
    }

    [Test]
    public async Task RechecksDnsAndRenewsBearerWhileKeepingTlsHostAndPinnedAddress(CancellationToken ct)
    {
        int lookups = 0, upgrades = 0;
        var ingress = new PrivateIngress(Host, Approved, "host-key", tokens)
        {
            Resolve = (host, cancel) =>
            {
                if (host != Host || !cancel.CanBeCanceled) throw new InvalidOperationException();
                lookups++;
                return Task.FromResult(new[] { Approved, Approved });
            },
            Upgrade = async (uri, bearer, address, cancel) =>
            {
                await Assert.That(uri.AbsoluteUri).IsEqualTo($"wss://{Host}/?tkn=host-key");
                await Assert.That(bearer).IsEqualTo($"access-{++upgrades}");
                await Assert.That(address).IsEqualTo(new IPEndPoint(Approved, 443));
                await Assert.That(cancel).IsEqualTo(tokens.LastToken);
                return new ClientWebSocket();
            }
        };
        using var first = await ingress.Open(ct);
        using var second = await ingress.Open(ct);
        await Assert.That(lookups).IsEqualTo(2);
        await Assert.That(upgrades).IsEqualTo(2);
    }

    [Test]
    public async Task CancellationDuringLookupStopsBeforeTokenRequest()
    {
        using var stop = new CancellationTokenSource();
        var ingress = new PrivateIngress(Host, Approved, "key", tokens)
        {
            Resolve = (_, cancel) =>
            {
                stop.Cancel();
                cancel.ThrowIfCancellationRequested();
                throw new InvalidOperationException();
            }
        };
        await Assert.That(() => ingress.Open(stop.Token)).Throws<OperationCanceledException>();
        await Assert.That(tokens.Calls).IsEqualTo(0);
    }

    [Test, Timeout(10000)]
    public async Task PinnedStreamOwnsSocketAndRejectsRefusedUpgrade(CancellationToken ct)
    {
        using var server = new TcpListener(IPAddress.Loopback, 0);
        server.Start();
        var address = (IPEndPoint)server.LocalEndpoint;
        using var stream = await PrivateIngress.ConnectPrivateEndpoint(address, ct);
        using var peer = await server.AcceptTcpClientAsync(ct);
        await stream.DisposeAsync();
        await Assert.That(await peer.GetStream().ReadAsync(new byte[1], ct)).IsEqualTo(0);
        server.Stop();
        await Assert.That(() => PrivateIngress.OpenPinned(new Uri("wss://example.invalid/"), "synthetic", address, ct))
            .Throws<WebSocketException>();
    }

    private sealed class Tokens : IAccessTokenProvider
    {
        public int Calls { get; private set; }
        public CancellationToken LastToken { get; private set; }

        public ValueTask<AccessToken> GetTokenAsync(CancellationToken cancellationToken)
        {
            LastToken = cancellationToken;
            return ValueTask.FromResult(new AccessToken($"access-{++Calls}", DateTimeOffset.UtcNow.AddMinutes(1)));
        }
    }
}
