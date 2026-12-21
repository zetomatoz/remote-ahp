namespace RemoteAHP.Commands;

/// <summary>Public command-line spellings shared by parsing, validation and help.</summary>
internal static class Options
{
    public const string Connect = "connect";
    public const string Auth = "--auth";

    // Private ACA ingress. A session map and an explicit host/IP are mutually exclusive.
    public const string Session = "--session";
    public const string SessionsFile = "--sessions-file";
    public const string Host = "--host";
    public const string Ip = "--ip";
    public const string Identity = "--identity";
    public const string FoundryAccount = "--foundry-account";

    // Exactly one client discovery mechanism can own a local connection token.
    public const string VSCode = "--vscode";
    public const string EndpointFile = "--endpoint-file";
    public const string Stdio = "--stdio";

    public static bool IsOutput(string option) => option is VSCode or EndpointFile or Stdio;
}
