using System.Net.WebSockets;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using RemoteAHP.Transport;

namespace RemoteAHP.Trial;

internal static class RelayTerminal
{
    // ACI's management API opens a disposable exec terminal, not an Agent Host port.
    private const string ManagementEndpoint = "https://management.azure.com";
    private const string ExecApiVersion = "2023-05-01";
    private const int ExecPort = 19390;

    public static Task<ClientWebSocket> Open(string id, CancellationToken ct) =>
        Open(id, ct, TrialCommand.RunAsync, WebSocketTransport.Open);

    internal static async Task<ClientWebSocket> Open(string id, CancellationToken ct,
        Func<string, CancellationToken, string[], Task<string>> run,
        Func<Uri, string?, SocketsHttpHandler, CancellationToken, Task<ClientWebSocket>> connect)
    {
        if (!Regex.IsMatch(id, @"\A/subscriptions/[0-9a-f-]{36}/resourceGroups/[A-Za-z0-9._-]+/providers/Microsoft.ContainerInstance/containerGroups/acawss-pair-[a-f0-9]{12}\z"))
            throw new InvalidDataException();

        var state = await run("az", ct, ["container", "show", "--ids", id,
            "--query", "tags.acawssRun", "-o", "tsv"]);
        if (state != id[^12..]) throw new InvalidOperationException();

        const string body = """{"command":"/tmp/connect","terminalSize":{"cols":80,"rows":24}}""";
        var url = $"{ManagementEndpoint}{id}/containers/probe/exec?api-version={ExecApiVersion}";
        using var response = JsonDocument.Parse(await run("az", ct,
            ["rest", "-m", "post", "-u", url, "--body", body, "-o", "json"]));

        // Only the East US 2 ACI exec endpoint can receive the short-lived terminal password.
        var uri = new Uri(response.RootElement.GetProperty("webSocketUri").GetString()!);
        if (uri.Scheme != "wss" || uri.Port != ExecPort || uri.UserInfo.Length > 0 ||
            !Regex.IsMatch(uri.Host, @"^[a-z0-9-]+\.eastus2\.atlas\.cloudapp\.azure\.com$") ||
            !uri.AbsolutePath.StartsWith("/execstream/sessionId/")) throw new InvalidDataException();

        var client = await connect(uri, null, WebSocketTransport.CreateHandler(), ct);
        try
        {
            var password = response.RootElement.GetProperty("password").GetString()!;
            await client.SendAsync(Encoding.UTF8.GetBytes(password).AsMemory(), WebSocketMessageType.Text, true, ct);
            return client;
        }
        catch
        {
            client.Dispose();
            throw;
        }
    }
}
