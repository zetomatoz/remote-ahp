using System.Net;
using System.Net.WebSockets;
using RemoteAHP.Authentication;
using RemoteAHP.Commands;
using RemoteAHP.Transport;

namespace RemoteAHP.Trial;

/// <summary>
/// ACI performs private DNS and TCP connection checks for an off-network Mac.
/// TLS still terminates at ACA ingress. Only this trial client sends deliberate denials.
/// </summary>
internal sealed class TrialIngress(
    AzureTarget target, string relayId, string hostToken, IAccessTokenProvider tokens)
{
    private readonly Uri endpoint = AzureEndpoints.SandboxUrl(target.Host);

    private SocketsHttpHandler CreateHandler()
    {
        var handler = WebSocketTransport.CreateHandler();
        handler.ConnectCallback = async (_, ct) => await TrialStream.Open(relayId, target.Host, target.Ip, ct);
        return handler;
    }

    public async Task<ClientWebSocket> Open(CancellationToken ct)
    {
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(ct);
        deadline.CancelAfter(WebSocketTransport.ConnectTimeout);
        var bearer = await tokens.GetTokenAsync(deadline.Token);
        var uri = WebSocketTransport.WithToken(endpoint, hostToken);
        return await WebSocketTransport.Open(uri, bearer.Value, CreateHandler(), deadline.Token);
    }

    public async Task VerifyDenials()
    {
        await ExpectDenial(null, HttpStatusCode.Unauthorized);
        await ExpectDenial("invalid", HttpStatusCode.Unauthorized);

        using var deadline = new CancellationTokenSource(WebSocketTransport.ConnectTimeout);
        var valid = await tokens.GetTokenAsync(deadline.Token);
        await ExpectDenial(valid.Value, HttpStatusCode.Forbidden);
        Console.Error.WriteLine("PASS missing and invalid Entra bearer 401/401, missing host token 403");
    }

    // None of these requests carries the host key. Only the valid bearer should reach the host.
    private async Task ExpectDenial(string? bearer, HttpStatusCode expected)
    {
        using var deadline = new CancellationTokenSource(WebSocketTransport.ConnectTimeout);
        using var http = new HttpMessageInvoker(CreateHandler());
        using var socket = new ClientWebSocket();
        socket.Options.CollectHttpResponseDetails = true;

        if (bearer != null)
            socket.Options.SetRequestHeader(WebSocketTransport.Authorization, WebSocketTransport.BearerPrefix + bearer);

        try
        {
            await socket.ConnectAsync(endpoint, http, deadline.Token);
            throw new InvalidOperationException("Unexpected successful handshake.");
        }
        catch (WebSocketException) when (socket.HttpStatusCode == expected)
        {
            // A transport failure or a different status must fail the trial.
        }
    }
}
