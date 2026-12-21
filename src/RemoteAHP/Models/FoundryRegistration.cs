using System.Net.WebSockets;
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

    private readonly JsonRpcClient rpc = new(socket);

    /// <summary>Only register on an empty host. Never replace an existing model configuration.</summary>
    public async Task Register(string account, CancellationToken ct)
    {
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
        timeout.CancelAfter(TimeSpan.FromSeconds(45));
        var cancel = timeout.Token;

        var hello = await rpc.Request("initialize", new()
        {
            [Channel] = Root,
            ["clientId"] = Guid.NewGuid().ToString(),
            ["protocolVersions"] = new JsonArray(Protocol)
        }, cancel);

        if ((string?)hello["protocolVersion"] != Protocol)
            throw new InvalidDataException("Unsupported registration protocol.");

        if (ModelSources(await State(cancel)) is { Count: > 0 })
            throw new InvalidDataException("The host already has a model source.");

        await rpc.Notify("dispatchAction", new()
        {
            [Channel] = Root,
            ["clientSeq"] = 1,
            ["action"] = FoundryModel.RegistrationAction(account)
        }, cancel);

        while (!await Ready(cancel))
            await Task.Delay(TimeSpan.FromMilliseconds(500), cancel);

        Console.Error.WriteLine($"Foundry model registered: {FoundryModel.Deployment} (AHP {Protocol}).");
    }

    private static JsonArray? ModelSources(JsonObject state)
    {
        // A fresh host can omit this optional field. A malformed field is not an empty host.
        if (!state.TryGetPropertyValue(Sources, out var sources))
            return null;

        return sources as JsonArray ?? throw new InvalidDataException("Invalid model sources.");
    }

    private async Task<bool> Ready(CancellationToken ct)
    {
        var state = await State(ct);
        if (ModelSources(state) is not { Count: 1 } sources || (string?)sources[0]?["id"] != FoundryModel.Source)
            return false;

        var models = (state["agents"]?.AsArray() ?? [])
            .Where(agent => (string?)agent?["provider"] == FoundryModel.Provider)
            .SelectMany(agent => agent?["models"]?.AsArray() ?? []);

        return models.Count(model => Regex.IsMatch(
            (string?)model?["id"] ?? "", $"^modelsource~[a-f0-9]+/{Regex.Escape(FoundryModel.Deployment)}$")) == 1;
    }

    private async Task<JsonObject> State(CancellationToken ct)
    {
        var result = await rpc.Request("subscribe", new() { [Channel] = Root }, ct);
        if (result.TryGetPropertyValue("snapshot", out var snapshot))
            return snapshot?["state"] as JsonObject ?? throw new InvalidDataException("Invalid root snapshot.");

        if (result.TryGetPropertyValue("state", out var state))
            return state as JsonObject ?? throw new InvalidDataException("Invalid root state.");

        return result;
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
