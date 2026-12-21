using System.Net;
using System.Text.RegularExpressions;
using RemoteAHP.Sessions;
using RemoteAHP.Transport;

namespace RemoteAHP.Commands;

/// <summary>A private sandbox destination resolved before any credential is read.</summary>
/// <param name="Host">DNS name used for TLS and HTTP routing.</param>
/// <param name="Ip">Approved private endpoint address to pin after checking DNS.</param>
/// <param name="Identity">Optional client ID of a specific user-assigned managed identity.</param>
/// <param name="FoundryAccount">Optional account for a fresh host with no model source.</param>
internal sealed record AzureTarget(string Host, IPAddress Ip, Guid? Identity, string? FoundryAccount);

/// <summary>One upstream route and one way to deliver the local endpoint to the client.</summary>
/// <param name="Azure">Set for a named session or an explicit ACA host/IP pair.</param>
/// <param name="Direct">Set for a WebSocket URL, independent of any cloud provider.</param>
/// <param name="EndpointPath">New private file to create instead of a VS Code profile.</param>
/// <param name="Stdio">Deliver the local URL over a redirected pipe instead.</param>
internal sealed record ConnectCommand(
    AzureTarget? Azure, DirectServer? Direct, string? EndpointPath, bool Stdio)
{
#if AZURE_BROKER
    const string BrokerStatus = "enabled";
#else
    const string BrokerStatus = "disabled (publish with -p:EnableAzureBroker=true)";
#endif

    public const string Usage = $"""
        Remote - AHP
        remote-ahp {Options.Connect} NAME [{Options.SessionsFile} PATH]
        remote-ahp {Options.Connect} URL [{Options.Auth} none|token|bearer]
        Output: VS Code by default, or choose {Options.VSCode}, {Options.EndpointFile} PATH or {Options.Stdio}.
        Direct URL: wss://host/path or ws://127.0.0.1:PORT (loopback only).
        Direct auth defaults to none. Pipe a tkn value for token or an access token for bearer.

        remote-ahp {Options.Session} NAME {Options.SessionsFile} PATH [{Options.FoundryAccount} NAME]
        remote-ahp {Options.Host} FQDN {Options.Ip} PRIVATE_IPV4 [{Options.FoundryAccount} NAME]
        For Azure, pipe the Agent Host token to standard input and close the pipe.
        {Options.Stdio} writes one private endpoint JSON line to redirected stdout.
        Azure Identity: DefaultAzureCredential honors AZURE_TOKEN_CREDENTIALS.
        Azure broker: {BrokerStatus}
        Azure VM: {Options.Identity} MANAGED_IDENTITY_CLIENT_UUID to pin a managed identity
        """;

    public static ConnectCommand Parse(string[] args)
    {
        bool connect = args is [Options.Connect, ..];
        if (args.Length == 0 || (connect && args.Length < 2))
            throw new ArgumentException("Missing destination.");

        var flags = ReadOptions(args, connect ? 2 : 0);
        var file = flags.GetValueOrDefault(Options.EndpointFile);
        var stdio = flags.ContainsKey(Options.Stdio);

        if (flags.Keys.Count(Options.IsOutput) > 1 || (stdio && !Console.IsOutputRedirected))
            throw new ArgumentException("Invalid endpoint output.");

        if (connect && args[1].Contains("://"))
        {
            if (flags.Keys.Any(key => key != Options.Auth && !Options.IsOutput(key)))
                throw new ArgumentException("Azure options require an ACA destination.");

            var direct = DirectServer.Parse(args[1], flags.GetValueOrDefault(Options.Auth));
            return new(null, direct, file, stdio);
        }

        if (connect)
        {
            flags.Add(Options.Session, args[1]);
            flags.TryAdd(Options.SessionsFile, SessionResolver.DefaultPath);
        }

        return new(ParseAzure(flags), null, file, stdio);
    }

    private static Dictionary<string, string> ReadOptions(string[] args, int start)
    {
        var flags = new Dictionary<string, string>();
        for (int i = start; i < args.Length; i++)
        {
            var option = args[i];
            if (option is Options.VSCode or Options.Stdio)
            {
                flags.Add(option, string.Empty);
                continue;
            }

            if (option is not (Options.Auth or Options.Host or Options.Ip or Options.SessionsFile
                or Options.Session or Options.FoundryAccount or Options.Identity or Options.EndpointFile))
                throw new ArgumentException("Unknown option.");

            if (++i == args.Length || args[i].StartsWith("--", StringComparison.Ordinal))
                throw new ArgumentException("Missing option value.");

            // Add rejects repeated flags, including conflicting credential selectors.
            flags.Add(option, args[i]);
        }

        return flags;
    }

    private static AzureTarget ParseAzure(Dictionary<string, string> flags)
    {
        if (flags.ContainsKey(Options.Auth))
            throw new ArgumentException("Direct authentication requires a URL.");

        var account = flags.GetValueOrDefault(Options.FoundryAccount);
        if (account != null && !Regex.IsMatch(account, @"\A[a-z][a-z0-9]{2,40}\z"))
            throw new ArgumentException("Invalid Foundry account.");

        Guid? identity = flags.TryGetValue(Options.Identity, out var clientId)
            ? Guid.ParseExact(clientId, "D")
            : null;

        bool named = flags.ContainsKey(Options.Session) || flags.ContainsKey(Options.SessionsFile);
        if (named && (flags.ContainsKey(Options.Host) || flags.ContainsKey(Options.Ip)))
            throw new ArgumentException("Choose a session or a host/IP pair.");

        var (host, ip) = named
            ? SessionResolver.Resolve(File.ReadAllBytes(flags[Options.SessionsFile]), flags[Options.Session])
            : SessionResolver.Destination(flags[Options.Host], flags[Options.Ip]);

        return new(host, ip, identity, account);
    }
}
