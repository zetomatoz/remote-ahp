using System.Net.WebSockets;
using System.Text;
using System.Text.Json.Nodes;

namespace RemoteAHP.Transport;

/// <summary>Sequential requests on the registration socket. The caller owns the socket.</summary>
internal sealed class JsonRpcClient(WebSocket socket)
{
    private int nextId;

    public Task Notify(string method, JsonObject parameters, CancellationToken ct) =>
        Send(method, parameters, null, ct);

    public async Task<JsonObject> Request(string method, JsonObject parameters, CancellationToken ct)
    {
        int id = ++nextId;
        await Send(method, parameters, id, ct);
        var chunk = new byte[JsonRpc.ChunkBytes];
        using var data = new MemoryStream();

        while (await JsonRpc.Receive(socket, data, chunk, ct))
        {
            var bytes = data.GetBuffer().AsSpan(0, (int)data.Length);
            if (JsonNode.Parse(bytes) is not JsonObject reply)
                throw new InvalidDataException("Expected a JSON-RPC response.");

            // Notifications and unrelated replies can precede the matching response.
            if (reply.ContainsKey(JsonRpc.Method) || reply[JsonRpc.Id]?.ToString() != id.ToString())
                continue;

            if ((string?)reply[JsonRpc.VersionField] != JsonRpc.Version || reply[JsonRpc.Error] != null ||
                reply[JsonRpc.Result] is not JsonObject result)
                throw new InvalidDataException("Invalid JSON-RPC response.");

            return result;
        }

        throw new EndOfStreamException();
    }

    private async Task Send(string method, JsonObject parameters, int? id, CancellationToken ct)
    {
        var message = new JsonObject
        {
            [JsonRpc.VersionField] = JsonRpc.Version,
            [JsonRpc.Method] = method,
            [JsonRpc.Params] = parameters
        };
        if (id.HasValue)
            message[JsonRpc.Id] = id.Value;

        var bytes = Encoding.UTF8.GetBytes(message.ToJsonString());
        await socket.SendAsync(bytes.AsMemory(), WebSocketMessageType.Text, true, ct);
    }
}
