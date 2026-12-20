using System.Net;
using System.Net.WebSockets;
using System.Text.RegularExpressions;

namespace RemoteAHP.Transport;

internal sealed record DirectServer(Uri Endpoint, string Auth)
{
    public static DirectServer Parse(string address, string auth)
    {
        if (auth is not ("none" or "token" or "bearer") ||
            !Uri.TryCreate(address, UriKind.Absolute, out var uri) ||
            !uri.IsWellFormedOriginalString() || uri.Host.Length == 0 ||
            uri.Port == 0 || address.IndexOfAny(['?', '#', '@', '\\']) >= 0 ||
            uri.Scheme is not ("ws" or "wss"))
            throw new ArgumentException();

        // The standalone host advertises localhost. Never resolve cleartext destinations via DNS.
        if (uri.Scheme == "ws" && uri.IdnHost == "localhost")
            uri = new UriBuilder(uri) { Host = "127.0.0.1" }.Uri;
        if (uri.Scheme == "ws" &&
            (!IPAddress.TryParse(uri.IdnHost, out var ip) || !IPAddress.IsLoopback(ip)))
            throw new ArgumentException();
        return new(uri, auth);
    }

    public static async Task<string> ReadCredential()
    {
        if (!Console.IsInputRedirected) throw new InvalidOperationException();
        var input = new char[16387];
        var length = await Console.In.ReadBlockAsync(input, 0, input.Length);
        var value = new string(input, 0, length);
        if (!Regex.IsMatch(value, @"\A[!-~]{1,16384}\r?\n?\z")) throw new InvalidDataException();
        return value.TrimEnd('\r', '\n');
    }

    public async Task<ClientWebSocket> Open(string? credential, CancellationToken ct)
    {
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(ct);
        deadline.CancelAfter(TimeSpan.FromSeconds(75));
        using var http = new HttpMessageInvoker(new SocketsHttpHandler
        {
            AllowAutoRedirect = false, UseCookies = false, UseProxy = false
        });
        var socket = new ClientWebSocket();
        try
        {
            var uri = Endpoint;
            if (Auth == "token")
                uri = new UriBuilder(uri) { Query = "tkn=" + Uri.EscapeDataString(credential!) }.Uri;
            if (Auth == "bearer")
                socket.Options.SetRequestHeader("Authorization", "Bearer " + credential);
            await socket.ConnectAsync(uri, http, deadline.Token);
            return socket;
        }
        catch { socket.Dispose(); throw; }
    }
}
