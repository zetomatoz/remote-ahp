using System.Diagnostics;
using System.Net;
using System.Net.WebSockets;
using System.Text;
using System.Text.Json;
using RemoteAHP.Transport;

namespace RemoteAHP.IntegrationTests.Bridge;

public class BridgeTests : AgentHostFixture
{
    [Test, Timeout(8_000)]
    [Arguments("none", null)]
    [Arguments("token", "a+b&c")]
    [Arguments("bearer", "example")]
    public async Task DirectHandshakePlacesCredentialOnce(string mode, string? credential, CancellationToken ct)
    {
        var server = DirectServer.Parse(Address.Replace("127.0.0.1", "localhost") + "/direct/" + mode, mode);
        using var socket = await server.Open(credential, ct);
    }

    [Test, Timeout(30_000)]
    public async Task PackagedClientRejectsWrongTokenThenRelaysAndCloses(CancellationToken ct)
    {
        var info = new ProcessStartInfo(ClientBinary.Path)
        {
            UseShellExecute = false,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            ArgumentList = { "connect", Address + "/echo", "--stdio" }
        };
        info.Environment["AZURE_TOKEN_CREDENTIALS"] = "invalid-for-direct-server";
        using var process = Process.Start(info)!;
        var errors = process.StandardError.ReadToEndAsync();
        try
        {
            var line = await process.StandardOutput.ReadLineAsync(ct) ?? throw new EndOfStreamException();
            using var json = JsonDocument.Parse(line);
            var endpoint = new Uri(json.RootElement.GetProperty("url").GetString()!);
            await CheckLoopback(endpoint, ct);
        }
        finally
        {
            if (!process.HasExited)
                process.Kill(entireProcessTree: true);

            await process.WaitForExitAsync();
            if ((await errors).Contains("tkn="))
                throw new InvalidOperationException("Credential leaked to stderr.");
        }
    }

    static async Task CheckLoopback(Uri endpoint, CancellationToken ct)
    {
        using var wrong = new ClientWebSocket();
        wrong.Options.Proxy = null;
        wrong.Options.CollectHttpResponseDetails = true;
        try
        {
            await wrong.ConnectAsync(new UriBuilder(endpoint) { Query = "tkn=wrong" }.Uri, ct);
            throw new InvalidOperationException("Accepted a wrong token.");
        }
        catch (WebSocketException) when (wrong.HttpStatusCode == HttpStatusCode.Forbidden) { }

        using var client = new ClientWebSocket();
        client.Options.Proxy = null;
        await client.ConnectAsync(endpoint, ct);

        var data = Encoding.UTF8.GetBytes(
            """{ "jsonrpc": "2.0", "id": 1, "method": "example/ping", "params": {"extra":"✓"} }""");
        await client.SendAsync(data.AsMemory(0, 8), WebSocketMessageType.Text, false, ct);
        await client.SendAsync(data.AsMemory(8), WebSocketMessageType.Text, true, ct);

        var reply = new byte[128];
        int offset = 0;
        ValueWebSocketReceiveResult part;
        do
        {
            part = await client.ReceiveAsync(reply.AsMemory(offset), ct);
            offset += part.Count;
        } while (!part.EndOfMessage);

        if (!data.AsSpan().SequenceEqual(reply.AsSpan(0, offset)))
            throw new InvalidDataException("The bridge changed the JSON-RPC payload.");

        await client.CloseAsync(WebSocketCloseStatus.NormalClosure, "", ct);
        if (client.CloseStatus != WebSocketCloseStatus.NormalClosure)
            throw new InvalidDataException("Packaged bridge did not acknowledge a clean close.");
    }
}
