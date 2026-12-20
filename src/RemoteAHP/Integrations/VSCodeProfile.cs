using System.Text.Json;

namespace RemoteAHP.Integrations;

internal static class VSCodeProfile
{
    public static void LaunchInstructions(string address, string token)
    {
        var profile = Directory.CreateTempSubdirectory("remote-ahp-").FullName;
        var user = Directory.CreateDirectory(Path.Combine(profile, "User"));
        using (var output = File.Open(Path.Combine(user.FullName, "settings.json"), FileMode.CreateNew, FileAccess.Write))
            Write(output, address, token);
        var extensions = Path.Combine(profile, "extensions");
        Console.Error.WriteLine($"code --agents --user-data-dir {Quote(profile)} --extensions-dir {Quote(extensions)}");
    }

    // PowerShell doubles an embedded apostrophe. POSIX shells close and reopen the quote.
    static string Quote(string path) =>
        "'" + path.Replace("'", OperatingSystem.IsWindows() ? "''" : "'\\''") + "'";

    internal static void Write(Stream stream, string address, string token)
    {
        using var writer = new Utf8JsonWriter(stream, new() { Indented = true });
        writer.WriteStartObject();
        writer.WriteBoolean("chat.remoteAgentHostsEnabled", true);
        writer.WriteBoolean("chat.remoteAgentHostsAutoConnect", true);
        writer.WriteStartArray("chat.remoteAgentHosts");
        writer.WriteStartObject();
        writer.WriteString("name", "Remote - AHP");
        writer.WriteString("address", address);
        writer.WriteString("connectionToken", token);
        writer.WriteEndObject();
        writer.WriteEndArray();
        writer.WriteBoolean("chat.agentHost.enabled", true);
        writer.WriteBoolean("chat.agentHost.byokModels.enabled", true);
        writer.WriteBoolean("chat.agentHost.byokModels.directEndpoints.enabled", true);
        writer.WriteBoolean("chat.tools.terminal.enableAutoApprove", false);
        writer.WriteBoolean("extensions.autoUpdate", false);
        writer.WriteString("telemetry.telemetryLevel", "off");
        writer.WriteEndObject();
    }
}
