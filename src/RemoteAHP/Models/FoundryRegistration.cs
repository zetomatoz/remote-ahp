using System.Net.WebSockets;
using System.Text;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;

namespace RemoteAHP.Models;

internal sealed class FoundryRegistration(ClientWebSocket socket)
{
    const string Root = "ahp-root://";
    const string Source = "vscode.byok/copilotcli/customendpoint/ACA%20Foundry";
    int id;
    async Task Send(string method, JsonObject parameters, CancellationToken ct, bool request = true)
    {
        var msg = new JsonObject { ["jsonrpc"] = "2.0", ["method"] = method, ["params"] = parameters };
        if (request) msg["id"] = ++id;
        await socket.SendAsync(Encoding.UTF8.GetBytes(msg.ToJsonString()).AsMemory(), WebSocketMessageType.Text, true, ct);
    }

    async Task<JsonNode> Request(string method, JsonObject parameters, CancellationToken ct)
    {
        await Send(method, parameters, ct);
        byte[] chunk = new byte[16384];
        using var data = new MemoryStream();
        while (true)
        {
            var part = await socket.ReceiveAsync(chunk.AsMemory(), ct);
            if (part.MessageType != WebSocketMessageType.Text || data.Length + part.Count > 16777216)
                throw new InvalidDataException();
            data.Write(chunk, 0, part.Count);
            if (!part.EndOfMessage) continue;
            var msg = JsonNode.Parse(data.GetBuffer().AsSpan(0, (int)data.Length))!;
            data.SetLength(0);
            if (msg["method"] != null || msg["id"]?.ToString() != id.ToString()) continue;
            if ((string?)msg["jsonrpc"] != "2.0" || msg["error"] != null) throw new InvalidDataException();
            return msg["result"]!;
        }
    }

    async Task<JsonNode> State(CancellationToken ct)
    {
        var result = await Request("subscribe", new() { ["channel"] = Root }, ct);
        return result["snapshot"]?["state"] ?? result["state"] ?? result;
    }

    async Task<bool> Ready(CancellationToken ct)
    {
        var state = await State(ct);
        if (state["modelSources"] is not JsonArray { Count: 1 } sources || (string?)sources[0]?["id"] != Source)
            return false;
        var models = (state["agents"]?.AsArray() ?? []).Where(a => (string?)a?["provider"] == "copilotcli")
            .SelectMany(a => a?["models"]?.AsArray() ?? []);
        return models.Count(m => Regex.IsMatch((string?)m?["id"] ?? "", "^modelsource~[a-f0-9]+/gpt-5-nano$")) == 1;
    }

    public async Task Register(string account, CancellationToken ct)
    {
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
        timeout.CancelAfter(TimeSpan.FromSeconds(45));
        var cancel = timeout.Token;
        var hello = await Request("initialize", new()
        {
            ["channel"] = Root,
            ["clientId"] = Guid.NewGuid().ToString(),
            ["protocolVersions"] = new JsonArray("1.2.0")
        }, cancel);
        if ((string?)hello["protocolVersion"] != "1.2.0") throw new InvalidDataException();
        if ((await State(cancel))["modelSources"] is JsonArray { Count: > 0 }) throw new InvalidDataException();
        var action = JsonNode.Parse("""
        {
          "type":"root/modelSourceRegisterRequested","provider":"copilotcli",
          "displayName":"ACA Foundry","retention":"contributingClient",
          "registration":{"format":"code.visualstudio.com/byok-endpoints@1",
            "definition":{"requiresCredential":false,"models":[{
              "id":"gpt-5-nano","name":"ACA private nano","toolCalling":true,
              "maxInputTokens":120000,"maxOutputTokens":4096,
              "endpoint":{"type":"openai","wireApi":"responses"}
            }]}}
        }
        """)!;
        action["modelSourceId"] = Source;
        action["registration"]!["definition"]!["models"]![0]!["endpoint"]!["baseUrl"] =
            $"https://{account}.services.ai.azure.com/openai/v1";
        await Send("dispatchAction", new() { ["channel"] = Root, ["clientSeq"] = 1, ["action"] = action }, cancel, false);
        while (!await Ready(cancel)) await Task.Delay(500, cancel);
        Console.Error.WriteLine("PASS AHP 1.2.0 and private gpt-5-nano registration");
    }

    public async Task Maintain(CancellationToken ct)
    {
        // AHP keeps the model for the lifetime of this contributing socket.
        // Drain notifications without repeatedly requesting the entire host snapshot.
        byte[] chunk = new byte[16384];
        while (!ct.IsCancellationRequested)
        {
            var frame = await socket.ReceiveAsync(chunk.AsMemory(), ct);
            if (frame.MessageType != WebSocketMessageType.Text) throw new IOException();
        }
    }
}
