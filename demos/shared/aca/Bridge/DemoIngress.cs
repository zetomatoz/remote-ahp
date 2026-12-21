using System.Net;
using System.Net.WebSockets;
using RemoteAHP.Authentication;
using RemoteAHP.Transport;

namespace RemoteAHP.Demo;

/// <summary>
/// Public and ACI routes share the same authentication and negative controls.
/// TLS still terminates at ACA ingress. Only this demo client sends deliberate denials.
/// </summary>
internal sealed class DemoIngress(
    Uri endpoint, string hostToken, IAccessTokenProvider tokens, Func<SocketsHttpHandler> createHandler)
{
    public async Task<ClientWebSocket> Open(CancellationToken ct)
    {
        using var deadline = WebSocketTransport.Deadline(ct);
        var bearer = await tokens.GetTokenAsync(deadline.Token);
        var uri = WebSocketTransport.WithToken(endpoint, hostToken);
        return await WebSocketTransport.Open(uri, bearer.Value, createHandler(), deadline.Token);
    }

    public async Task VerifyDenials()
    {
        await ExpectDenial(null, HttpStatusCode.Unauthorized);
        await ExpectDenial("invalid", HttpStatusCode.Unauthorized);

        using var deadline = WebSocketTransport.Deadline();
        var valid = await tokens.GetTokenAsync(deadline.Token);
        await ExpectDenial(valid.Value, HttpStatusCode.Forbidden);
        Console.Error.WriteLine("PASS missing and invalid Entra bearer 401/401, missing host token 403");
    }

    // None of these requests carries the host key. Only the valid bearer should reach the host.
    private async Task ExpectDenial(string? bearer, HttpStatusCode expected)
    {
        using var deadline = WebSocketTransport.Deadline();
        using var http = new HttpMessageInvoker(createHandler());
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
            // A transport failure or a different status must fail the demo.
        }
    }
}
