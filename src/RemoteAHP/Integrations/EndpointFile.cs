using System.Text.Json;
using RemoteAHP.Transport;

namespace RemoteAHP.Integrations;

/// <summary>Delivers a single private loopback URL through a file or the parent process's pipe.</summary>
internal static class EndpointFile
{
    /// <summary>Write privately and move into place without overwriting an existing file.</summary>
    public static void Create(string path, string address, string token)
    {
        var destination = Path.GetFullPath(path);
        var temp = Path.Combine(Path.GetDirectoryName(destination)!, Path.GetRandomFileName());
        var stream = PrivateFile.Create(temp);
        try
        {
            using (stream)
                Write(stream, address, token);

            File.Move(temp, destination);
        }
        finally
        {
            File.Delete(temp);
        }
    }

    public static void Write(Stream stream, string address, string token)
    {
        using var writer = new Utf8JsonWriter(stream);
        writer.WriteStartObject();
        writer.WriteString("url", address + WebSocketTransport.LocalTarget(token));
        writer.WriteEndObject();
    }
}
