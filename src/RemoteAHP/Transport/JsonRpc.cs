using System.Net.WebSockets;

namespace RemoteAHP.Transport;

/// <summary>Wire names and message bounds shared by forwarding and model registration.</summary>
internal static class JsonRpc
{
    public const string VersionField = "jsonrpc";
    public const string Version = "2.0";
    public const string Id = "id";
    public const string Method = "method";
    public const string Params = "params";
    public const string Result = "result";
    public const string Error = "error";

    public const int ChunkBytes = 16 * 1024;
    private const int MaxMessageBytes = 16 * 1024 * 1024;

    /// <summary>Reassemble one text message. A close frame ends the exchange without a partial message.</summary>
    public static async Task<bool> Receive(WebSocket socket, MemoryStream buffer, byte[] chunk, CancellationToken ct)
    {
        buffer.SetLength(0);
        while (true)
        {
            var part = await socket.ReceiveAsync(chunk.AsMemory(), ct);
            if (part.MessageType == WebSocketMessageType.Close)
                return false;

            if (part.MessageType != WebSocketMessageType.Text || buffer.Length + part.Count > MaxMessageBytes)
                throw new InvalidDataException("Expected a bounded JSON-RPC text message.");

            buffer.Write(chunk, 0, part.Count);
            if (part.EndOfMessage)
                return true;
        }
    }
}
