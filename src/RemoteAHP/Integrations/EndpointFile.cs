using System.Text.Json;

namespace RemoteAHP.Integrations;

internal static class EndpointFile
{
    public static void Create(string path, string address, string token)
    {
        var destination = Path.GetFullPath(path);
        var temp = Path.Combine(Path.GetDirectoryName(destination)!, Path.GetRandomFileName());
        var stream = PrivateFile.Create(temp);
        try
        {
            using (stream) Write(stream, address, token);
            File.Move(temp, destination);
        }
        finally { File.Delete(temp); }
    }

    public static void Write(Stream stream, string address, string token)
    {
        using var writer = new Utf8JsonWriter(stream);
        writer.WriteStartObject();
        writer.WriteString("url", address + "/?tkn=" + token);
        writer.WriteEndObject();
    }
}
