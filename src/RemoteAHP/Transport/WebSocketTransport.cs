using System.Net.WebSockets;

namespace RemoteAHP.Transport;

/// <summary>Shared handshake rules for a single explicitly selected Agent Host.</summary>
internal static class WebSocketTransport
{
    public const string TokenParameter = "tkn";
    public const string Authorization = "Authorization";
    public const string BearerPrefix = "Bearer ";
    private static readonly TimeSpan ConnectTimeout = TimeSpan.FromSeconds(75);
    public static readonly TimeSpan KeepAliveInterval = TimeSpan.FromSeconds(7);

    // The same budget includes DNS, credential acquisition and the upgrade.
    public static CancellationTokenSource Deadline(CancellationToken ct = default)
    {
        var deadline = CancellationTokenSource.CreateLinkedTokenSource(ct);
        deadline.CancelAfter(ConnectTimeout);
        return deadline;
    }

    public static string LocalTarget(string secret) => $"/?{TokenParameter}={secret}";

    public static Uri WithToken(Uri endpoint, string token) =>
        new UriBuilder(endpoint) { Query = $"{TokenParameter}={Uri.EscapeDataString(token)}" }.Uri;

    // A redirect or an ambient proxy could send a credential to a different destination.
    public static SocketsHttpHandler CreateHandler(
        Func<SocketsHttpConnectionContext, CancellationToken, ValueTask<Stream>>? connect = null) => new()
        {
            ConnectCallback = connect,
            AllowAutoRedirect = false,
            UseCookies = false,
            UseProxy = false
        };

    /// <summary>The caller owns the connected socket and supplies the handshake deadline.</summary>
    public static async Task<ClientWebSocket> Open(
        Uri endpoint, string? bearer, SocketsHttpHandler handler, CancellationToken ct)
    {
        using var http = new HttpMessageInvoker(handler);
        var socket = new ClientWebSocket();
        try
        {
            socket.Options.KeepAliveInterval = KeepAliveInterval;
            if (bearer != null)
                socket.Options.SetRequestHeader(Authorization, BearerPrefix + bearer);

            await socket.ConnectAsync(endpoint, http, ct);
            return socket;
        }
        catch
        {
            socket.Dispose();
            throw;
        }
    }
}
