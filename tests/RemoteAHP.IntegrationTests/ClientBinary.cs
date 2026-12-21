namespace RemoteAHP.IntegrationTests;

internal static class ClientBinary
{
    // Packaging points at the exact binary to ship. Local runs use the project reference.
    public static string Path => Environment.GetEnvironmentVariable("REMOTE_AHP_EXE")
        ?? System.IO.Path.Combine(AppContext.BaseDirectory, OperatingSystem.IsWindows() ? "remote-ahp.exe" : "remote-ahp");

    public static bool HasBroker => Environment.GetEnvironmentVariable("REMOTE_AHP_BROKER") == "1";
}
