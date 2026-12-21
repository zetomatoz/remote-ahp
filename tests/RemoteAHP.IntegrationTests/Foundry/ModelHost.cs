using System.Net.WebSockets;
using System.Text;
using System.Text.Json.Nodes;
using Microsoft.AspNetCore.Http;

namespace RemoteAHP.IntegrationTests.Foundry;

/// <summary>Serve a single registration handshake without contacting a model or Azure.</summary>
internal static class ModelHost
{
    public static async Task Respond(HttpContext context)
    {
        using var socket = await context.WebSockets.AcceptWebSocketAsync();
        var ct = context.RequestAborted;
        var buffer = new byte[8192];

        async Task<JsonNode> Receive(string method)
        {
            var length = 0;
            ValueWebSocketReceiveResult frame;
            do
            {
                frame = await socket.ReceiveAsync(buffer.AsMemory(length), ct);
                if (frame.MessageType != WebSocketMessageType.Text || length + frame.Count >= buffer.Length)
                    throw new InvalidDataException();
                length += frame.Count;
            } while (!frame.EndOfMessage);

            var message = JsonNode.Parse(buffer.AsSpan(0, length))!;
            if ((string?)message["method"] != method || (string?)message["params"]?["channel"] != "ahp-root://")
                throw new InvalidDataException(method);
            return message;
        }

        async Task Reply(string method, string result)
        {
            var request = await Receive(method);
            var reply = new JsonObject
            {
                ["jsonrpc"] = "2.0",
                ["id"] = request["id"]!.DeepClone(),
                ["result"] = JsonNode.Parse(result)
            };
            var bytes = Encoding.UTF8.GetBytes(reply.ToJsonString());
            await socket.SendAsync(bytes.AsMemory(0, 5), WebSocketMessageType.Text, false, ct);
            await socket.SendAsync(bytes.AsMemory(5), WebSocketMessageType.Text, true, ct);
        }

        // An unrelated response and a notification must not complete a pending request.
        await socket.SendAsync("""{"jsonrpc":"2.0","id":99,"result":{}}"""u8.ToArray().AsMemory(),
            WebSocketMessageType.Text, true, ct);
        await socket.SendAsync("""{"jsonrpc":"2.0","method":"event"}"""u8.ToArray().AsMemory(),
            WebSocketMessageType.Text, true, ct);
        await Reply("initialize", """{"protocolVersion":"1.2.0"}""");
        var state = context.Request.Path.Value switch
        {
            "/omitted" => """{"state":{}}""",
            "/bad-snapshot" => """{"snapshot":{}}""",
            "/busy" => """{"state":{"modelSources":[{"id":"existing"}]}}""",
            "/malformed" => """{"state":{"modelSources":{}}}""",
            _ => """{"state":{"modelSources":[]}}"""
        };
        await Reply("subscribe", state);

        var dispatch = await Receive("dispatchAction");
        if (dispatch.AsObject().ContainsKey("id"))
            throw new InvalidDataException("Expected a notification without a request ID.");
        var action = dispatch["params"]!["action"]!;
        var definition = action["registration"]!["definition"]!;
        var model = definition["models"]![0]!;
        if ((string?)action["modelSourceId"] != "vscode.byok/copilotcli/customendpoint/ACA%20Foundry" ||
            (string?)action["retention"] != "contributingClient" || (bool)definition["requiresCredential"]! ||
            (string?)model["id"] != "gpt-5-nano" ||
            (string?)model["endpoint"]?["baseUrl"] != "https://example.services.ai.azure.com/openai/v1")
            throw new InvalidDataException("Foundry registration changed.");

        await Reply("subscribe", """
            {"snapshot":{"state":{
                "modelSources":[{"id":"vscode.byok/copilotcli/customendpoint/ACA%20Foundry"}],
                "agents":[{"provider":"copilotcli","models":[{"id":"modelsource~abc/gpt-5-nano"}]}]
            }}}
            """);
        await socket.CloseOutputAsync(WebSocketCloseStatus.NormalClosure, "", ct);
    }
}
