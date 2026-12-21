using System.Net.WebSockets;
using System.Text;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using RemoteAHP.Transport;

namespace RemoteAHP.Models;

/// <summary>
/// Optional VS Code model registration for a fresh ACA host. The separate contributing
/// connection owns the model source, so closing an editor socket does not remove it.
/// </summary>
internal sealed class FoundryRegistration(ClientWebSocket socket)
{
    private const string Root = "ahp-root://";
    private const string Protocol = "1.2.0";
    private const string Channel = "channel";
    private const string Sources = "modelSources";

    private int requestId;

    /// <summary>Only register on an empty host. Never replace an existing model configuration.</summary>
    public async Task Register(string account, CancellationToken ct)
    {
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
        timeout.CancelAfter(TimeSpan.FromSeconds(45));
        var cancel = timeout.Token;

        var hello = await Request("initialize", new()
        {
            [Channel] = Root,
            ["clientId"] = Guid.NewGuid().ToString(),
            ["protocolVersions"] = new JsonArray(Protocol)
        }, cancel);

        if ((string?)hello["protocolVersion"] != Protocol)
            throw new InvalidDataException("Unsupported registration protocol.");

        if ((await State(cancel))[Sources] is JsonArray { Count: > 0 })
            throw new InvalidDataException("The host already has a model source.");

        await Send("dispatchAction", new()
        {
            [Channel] = Root,
            ["clientSeq"] = 1,
            ["action"] = FoundryModel.RegistrationAction(account)
        }, cancel, request: false);

        while (!await Ready(cancel))
            await Task.Delay(TimeSpan.FromMilliseconds(500), cancel);

        Console.Error.WriteLine($"Foundry model registered: {FoundryModel.Deployment} (AHP {Protocol}).");
    }

    private async Task<bool> Ready(CancellationToken ct)
    {
        var state = await State(ct);
        if (state[Sources] is not JsonArray { Count: 1 } sources || (string?)sources[0]?["id"] != FoundryModel.Source)
            return false;

        var models = (state["agents"]?.AsArray() ?? [])
            .Where(agent => (string?)agent?["provider"] == FoundryModel.Provider)
            .SelectMany(agent => agent?["models"]?.AsArray() ?? []);

        return models.Count(model => Regex.IsMatch(
            (string?)model?["id"] ?? "", $"^modelsource~[a-f0-9]+/{Regex.Escape(FoundryModel.Deployment)}$")) == 1;
    }

    private async Task<JsonNode> State(CancellationToken ct)
    {
        var result = await Request("subscribe", new() { [Channel] = Root }, ct);
        return result["snapshot"]?["state"] ?? result["state"] ?? result;
    }

    private async Task Send(string method, JsonObject parameters, CancellationToken ct, bool request = true)
    {
        var message = new JsonObject
        {
            [JsonRpc.VersionField] = JsonRpc.Version,
            [JsonRpc.Method] = method,
            [JsonRpc.Params] = parameters
        };
        if (request)
            message[JsonRpc.Id] = ++requestId;

        var bytes = Encoding.UTF8.GetBytes(message.ToJsonString());
        await socket.SendAsync(bytes.AsMemory(), WebSocketMessageType.Text, true, ct);
    }

    // Only one request is outstanding. Ignore unrelated notifications and responses.
    private async Task<JsonNode> Request(string method, JsonObject parameters, CancellationToken ct)
    {
        await Send(method, parameters, ct);
        var chunk = new byte[JsonRpc.ChunkBytes];
        using var data = new MemoryStream();

        while (await JsonRpc.Receive(socket, data, chunk, ct))
        {
            var message = JsonNode.Parse(data.GetBuffer().AsSpan(0, (int)data.Length))!;
            if (message[JsonRpc.Method] != null || message[JsonRpc.Id]?.ToString() != requestId.ToString())
                continue;

            if ((string?)message[JsonRpc.VersionField] != JsonRpc.Version || message[JsonRpc.Error] != null)
                throw new InvalidDataException("Model registration request failed.");

            return message[JsonRpc.Result]!;
        }

        throw new EndOfStreamException();
    }

    /// <summary>Drain notifications until shutdown or loss of the contributing session.</summary>
    public async Task Maintain(CancellationToken ct)
    {
        var chunk = new byte[JsonRpc.ChunkBytes];
        while (!ct.IsCancellationRequested)
        {
            var frame = await socket.ReceiveAsync(chunk.AsMemory(), ct);
            if (frame.MessageType != WebSocketMessageType.Text)
                throw new IOException("Model registration connection closed.");
        }
    }
}
