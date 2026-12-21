using System.Diagnostics;
using System.Net;
using System.Net.WebSockets;
using System.Text;
using System.Text.Json;
using RemoteAHP.Transport;

namespace RemoteAHP.Checks;

/// <summary>Offline integration checks. Only the child under test is a shipping binary.</summary>
internal static class SelfTest
{
    public static async Task Main(string[] args)
    {
        if (args is not [var executable])
            throw new ArgumentException("Pass the path to the packaged bridge.");

        await CredentialChecks.Run();
        SessionChecks.CheckMap();

        await using var server = WebSocketBridge.Create();
        server.Map("/direct", branch => branch.Run(CheckHandshake));
        server.Map("/echo", branch => branch.Run(Echo));
        server.Map("/model", branch => branch.Run(ModelHost.Respond));

        await server.StartAsync();
        try
        {
            var address = WebSocketBridge.LocalAddress(server);
            SessionChecks.CheckFiles(address);
            await CheckDirect(address);
            await ModelHost.CheckRegistration(address);
            await RelayChecks.Run();
            await CheckExecutable(Path.GetFullPath(executable), address);
        }
        finally
        {
            await server.StopAsync();
        }

        Console.WriteLine("PASS credentials, sessions, private files, registration loss, relay limits, cancellation and packaged WebSocket close");
    }

    static async Task CheckHandshake(HttpContext context)
    {
        var request = context.Request;
        var mode = request.Path.Value;
        if (mode is not ("/token" or "/bearer" or "/none") ||
            request.Headers.Authorization.ToString() != (mode == "/bearer" ? "Bearer example" : "") ||
            request.QueryString.Value != (mode == "/token" ? "?tkn=a%2Bb%26c" : ""))
        {
            context.Response.StatusCode = 403;
            return;
        }

        using var accepted = await context.WebSockets.AcceptWebSocketAsync();
        await accepted.CloseOutputAsync(WebSocketCloseStatus.NormalClosure, "", context.RequestAborted);
    }

    // Echo fragments without parsing them so the peer is independent of the bridge implementation.
    static async Task Echo(HttpContext context)
    {
        using var echo = await context.WebSockets.AcceptWebSocketAsync();
        var buffer = new byte[4096];
        var ct = context.RequestAborted;
        try
        {
            while (true)
            {
                var part = await echo.ReceiveAsync(buffer.AsMemory(), ct);
                if (part.MessageType == WebSocketMessageType.Close)
                {
                    await echo.CloseOutputAsync(WebSocketCloseStatus.NormalClosure, "", ct);
                    return;
                }

                await echo.SendAsync(buffer.AsMemory(0, part.Count), part.MessageType, part.EndOfMessage, ct);
            }
        }
        catch (WebSocketException) when (echo.State == WebSocketState.Aborted) { }
    }

    static async Task CheckDirect(string address)
    {
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(8));
        var ct = timeout.Token;

        foreach (var (mode, credential) in new[] { ("none", (string?)null), ("token", "a+b&c"), ("bearer", "example") })
        {
            var server = DirectServer.Parse(address.Replace("127.0.0.1", "localhost") + "/direct/" + mode, mode);
            using var socket = await server.Open(credential, ct);
        }
    }

    static async Task CheckExecutable(string executable, string address)
    {
        var info = new ProcessStartInfo(executable)
        {
            UseShellExecute = false,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            ArgumentList = { "connect", address + "/echo", "--stdio" }
        };
        info.Environment["AZURE_TOKEN_CREDENTIALS"] = "invalid-for-direct-server";
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(30));
        var ct = timeout.Token;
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
