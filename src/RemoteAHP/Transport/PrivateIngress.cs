using System.Net;
using System.Net.Sockets;
using System.Net.WebSockets;
using RemoteAHP.Authentication;
using RemoteAHP.Trial;

namespace RemoteAHP.Transport;

// The normal path connects directly. The trial path carries the same TLS stream
// through an explicitly selected disposable ACI on a private VNet.
internal sealed class PrivateIngress(
    string host, IPAddress ip, string key, string? relayId, IAccessTokenProvider tokens)
{
    public async Task<ClientWebSocket> Open(CancellationToken ct, int negative = 0)
    {
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(ct);
        deadline.CancelAfter(TimeSpan.FromSeconds(75));
        var cancel = deadline.Token;
        if (relayId is null)
        {
            var answers = await Dns.GetHostAddressesAsync(host, cancel);
            if (answers.Length == 0 || answers.Any(a => !a.Equals(ip))) throw new InvalidDataException("DNS");
        }
        var socket = new ClientWebSocket();
        socket.Options.CollectHttpResponseDetails = true;
        socket.Options.KeepAliveInterval = TimeSpan.FromSeconds(7);
        var handler = new SocketsHttpHandler
        {
            UseProxy = false,
            UseCookies = false,
            AllowAutoRedirect = false,
            ConnectCallback = async (_, token) =>
            {
                if (relayId != null)
                    return await TrialStream.Open(relayId, host, ip, token);
                var tcp = new Socket(AddressFamily.InterNetwork, SocketType.Stream, ProtocolType.Tcp);
                try { await tcp.ConnectAsync(ip, 443, token); return new NetworkStream(tcp, true); }
                catch { tcp.Dispose(); throw; }
            }
        };
        using var http = new HttpMessageInvoker(handler);
        try
        {
            if (negative != 1)
            {
                var bearer = negative == 2 ? "invalid" : (await tokens.GetTokenAsync(cancel)).Value;
                socket.Options.SetRequestHeader("Authorization", "Bearer " + bearer);
            }
            var uri = new Uri($"wss://{host}/" + (negative == 0 ? "?tkn=" + key : ""));
            await socket.ConnectAsync(uri, http, cancel);
            return socket;
        }
        catch (WebSocketException) when (negative != 0 && (int)socket.HttpStatusCode == (negative == 3 ? 403 : 401))
        {
            socket.Dispose();
            throw new ExpectedDenial();
        }
        catch { socket.Dispose(); throw; }
    }

    public async Task VerifyDenials(CancellationToken ct)
    {
        for (int n = 1; n <= 3; n++)
        {
            try { using var unexpected = await Open(ct, n); throw new InvalidOperationException(); }
            catch (ExpectedDenial) { }
        }
        Console.Error.WriteLine("PASS missing and invalid Entra bearer 401/401, missing host token 403");
    }

    sealed class ExpectedDenial : Exception;
}
