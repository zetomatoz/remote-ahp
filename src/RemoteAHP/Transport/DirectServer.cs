using System.Net;
using System.Net.WebSockets;

namespace RemoteAHP.Transport;

/// <summary>Credential placement for a direct WebSocket upgrade.</summary>
internal enum DirectAuth { None, Token, Bearer }

/// <summary>
/// A provider-neutral WebSocket endpoint. The client and server negotiate AHP themselves.
/// No session map, Entra credential or Foundry registration is involved.
/// </summary>
/// <param name="Endpoint">Server URL including its path, without user information or query.</param>
/// <param name="Auth">Use the host token query parameter, an HTTP bearer, or neither.</param>
internal sealed record DirectServer(Uri Endpoint, DirectAuth Auth)
{
    public static DirectServer Parse(string address, string? auth)
    {
        var mode = auth switch
        {
            null or "none" => DirectAuth.None,
            "token" => DirectAuth.Token,
            "bearer" => DirectAuth.Bearer,
            _ => throw new ArgumentException("Unknown authentication mode.")
        };

        if (!Uri.TryCreate(address, UriKind.Absolute, out var uri) ||
            !uri.IsWellFormedOriginalString() || uri.Host.Length == 0 ||
            uri.Port == 0 || address.IndexOfAny(['?', '#', '@', '\\']) >= 0 ||
            (uri.Scheme != Uri.UriSchemeWs && uri.Scheme != Uri.UriSchemeWss))
            throw new ArgumentException("Expected a credential-free WebSocket URL.");

        if (uri.Scheme == Uri.UriSchemeWs)
        {
            // The standalone host advertises localhost. Never resolve cleartext destinations via DNS.
            if (uri.IdnHost == "localhost")
                uri = new UriBuilder(uri) { Host = IPAddress.Loopback.ToString() }.Uri;

            if (!IPAddress.TryParse(uri.IdnHost, out var ip) || !IPAddress.IsLoopback(ip))
                throw new ArgumentException("Remote connections require WSS.");
        }

        return new(uri, mode);
    }

    /// <summary>Open a fresh upstream for one local client, preserving the configured path.</summary>
    public async Task<ClientWebSocket> Open(string? credential, CancellationToken ct)
    {
        if (Auth != DirectAuth.None && string.IsNullOrEmpty(credential))
            throw new InvalidOperationException("Missing server credential.");

        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(ct);
        deadline.CancelAfter(WebSocketTransport.ConnectTimeout);

        var uri = Auth == DirectAuth.Token ? WebSocketTransport.WithToken(Endpoint, credential!) : Endpoint;
        var bearer = Auth == DirectAuth.Bearer ? credential : null;
        return await WebSocketTransport.Open(uri, bearer, WebSocketTransport.CreateHandler(), deadline.Token);
    }
}
