using System.Net;
using System.Net.Sockets;
using System.Net.WebSockets;
using RemoteAHP.Authentication;

namespace RemoteAHP.Transport;

/// <summary>
/// Connects a privately routed workstation to an Entra-protected ACA sandbox port.
/// The network route, port permission and Agent Host credential are independent checks.
/// </summary>
/// <param name="host">ACA ingress name retained for certificate validation and routing.</param>
/// <param name="ip">Expected private endpoint from the trusted session map.</param>
/// <param name="key">Per-host connection token, distinct from the Entra access token.</param>
/// <param name="tokens">Obtains a current ACA bearer for each upgrade.</param>
internal sealed class PrivateIngress(string host, IPAddress ip, string key, IAccessTokenProvider tokens)
{
    internal Func<string, CancellationToken, Task<IPAddress[]>> Resolve { get; init; } = Dns.GetHostAddressesAsync;
    internal Func<Uri, string, IPEndPoint, CancellationToken, Task<ClientWebSocket>> Upgrade { get; init; } = OpenPinned;

    public async Task<ClientWebSocket> Open(CancellationToken ct)
    {
        using var deadline = WebSocketTransport.Deadline(ct);

        var answers = await Resolve(host, deadline.Token);
        if (answers.Length == 0 || answers.Any(address => !address.Equals(ip)))
            throw new InvalidDataException("Private DNS does not match the approved endpoint.");

        var bearer = await tokens.GetTokenAsync(deadline.Token);
        var endpoint = WebSocketTransport.WithToken(AzureEndpoints.SandboxUrl(host), key);
        return await Upgrade(endpoint, bearer.Value, new IPEndPoint(ip, AzureEndpoints.SandboxPort), deadline.Token);
    }

    internal static Task<ClientWebSocket> OpenPinned(Uri endpoint, string bearer, IPEndPoint address, CancellationToken ct)
    {
        var handler = WebSocketTransport.CreateHandler((_, token) => ConnectPrivateEndpoint(address, token));
        return WebSocketTransport.Open(endpoint, bearer, handler, ct);
    }

    // Pin TCP to the checked address so the HTTP stack cannot resolve a different IP later.
    internal static async ValueTask<Stream> ConnectPrivateEndpoint(IPEndPoint address, CancellationToken ct)
    {
        var tcp = new Socket(AddressFamily.InterNetwork, SocketType.Stream, ProtocolType.Tcp);
        try
        {
            await tcp.ConnectAsync(address, ct);
            return new NetworkStream(tcp, ownsSocket: true);
        }
        catch
        {
            tcp.Dispose();
            throw;
        }
    }
}
