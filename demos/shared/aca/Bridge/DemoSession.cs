using System.Text.Json;
using System.Text.RegularExpressions;
using RemoteAHP.Sessions;
using RemoteAHP.Transport;

namespace RemoteAHP.Demo;

internal sealed record DemoSession(string Host, Func<SocketsHttpHandler> Handler, bool UsesRelay)
{
    // Require an explicit public marker. A missing relay or IP must never change routes.
    public static DemoSession Read(string file)
    {
        var data = File.ReadAllBytes(file);
        using var map = JsonDocument.Parse(data, new JsonDocumentOptions { AllowDuplicateProperties = false });
        var row = map.RootElement.EnumerateObject().Single();
        if (row.Name != "demo") throw new InvalidDataException();
        var entry = row.Value;
        if (entry.TryGetProperty("network", out var network))
        {
            if (network.GetString() != "public" || entry.EnumerateObject().Count() != 3)
                throw new InvalidDataException();
            _ = entry.GetProperty("sandbox_id").GetGuid();
            var host = entry.GetProperty("host").GetString()!;
            if (!Regex.IsMatch(host, @"\A[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\." +
                Regex.Escape(DemoAzure.PublicDomain) + @"\z"))
                throw new InvalidDataException("Invalid public sandbox host.");
            return new(host, () => WebSocketTransport.CreateHandler(), false);
        }

        var (name, ip) = SessionResolver.Resolve(data, "demo");
        var directory = Path.GetDirectoryName(Path.GetFullPath(file))!;
        var relay = File.ReadAllText(Path.Combine(directory, "relay.id")).Trim();
        return new(name, () => WebSocketTransport.CreateHandler(async (_, ct) =>
            await DemoStream.Open(relay, name, ip, ct)), true);
    }
}
