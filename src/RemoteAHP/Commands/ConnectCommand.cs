using System.Net;
using System.Text.RegularExpressions;
using RemoteAHP.Sessions;
using RemoteAHP.Transport;

namespace RemoteAHP.Commands;

internal sealed record AzureTarget(
    string Host, IPAddress Ip, Guid? Identity, string? FoundryAccount, string? TrialRelay,
    bool VerifyIngress);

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
        remote-ahp connect NAME [--sessions-file PATH]
        remote-ahp connect URL [--auth none|token|bearer]
        Output: VS Code by default, or choose --vscode, --endpoint-file PATH or --stdio.
        Direct URL: wss://host/path or ws://127.0.0.1:PORT (loopback only).
        Direct auth defaults to none. Pipe a tkn value for token or an access token for bearer.
        remote-ahp --session NAME --sessions-file PATH [--foundry-account NAME]
        remote-ahp --host FQDN --ip PRIVATE_IPV4 [--foundry-account NAME]
        remote-ahp --self-test
        For Azure, pipe the Agent Host token to standard input and close the pipe.
        --stdio writes one private endpoint JSON line to redirected stdout.
        Azure Identity: DefaultAzureCredential honors AZURE_TOKEN_CREDENTIALS.
        Azure broker: {BrokerStatus}
        Azure VM: --identity MANAGED_IDENTITY_CLIENT_UUID to pin a managed identity
        Optional test flags: --trial-aci RESOURCE_ID --verify-ingress
        """;

    public static ConnectCommand Parse(string[] args)
    {
        var flags = new Dictionary<string, string>();
        bool connect = args[0] == "connect";
        if (connect && args.Length < 2) throw new ArgumentException();
        bool direct = connect && args[1].Contains("://");
        if (connect && !direct) flags.Add("--session", args[1]);
        for (int i = connect ? 2 : 0; i < args.Length; i++)
        {
            var option = args[i];
            if (option is "--verify-ingress" or "--vscode" or "--stdio") { flags.Add(option, "yes"); continue; }
            if (option is not ("--auth" or "--host" or "--ip" or "--sessions-file" or "--session" or "--foundry-account" or "--trial-aci" or "--identity" or "--endpoint-file")
                || ++i == args.Length || args[i].StartsWith("--")) throw new ArgumentException();
            flags.Add(option, args[i]);
        }
        var outputs = flags.Keys.Count(x => x is "--vscode" or "--endpoint-file" or "--stdio");
        if (outputs > 1) throw new ArgumentException();
        if (flags.ContainsKey("--stdio") && !Console.IsOutputRedirected) throw new ArgumentException();
        var file = flags.GetValueOrDefault("--endpoint-file");
        var stdio = flags.ContainsKey("--stdio");
        if (direct)
        {
            if (flags.Keys.Any(k => k is not ("--auth" or "--vscode" or "--endpoint-file" or "--stdio")))
                throw new ArgumentException();
            return new(null, DirectServer.Parse(args[1], flags.GetValueOrDefault("--auth", "none")), file, stdio);
        }
        if (flags.ContainsKey("--auth")) throw new ArgumentException();
        if (connect)
        {
            flags.TryAdd("--sessions-file", Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile),
                ".config", "remote-ahp", "sessions.json"));
        }
        var account = flags.GetValueOrDefault("--foundry-account");
        if (account != null && !Regex.IsMatch(account, @"\A[a-z][a-z0-9]{2,40}\z")) throw new ArgumentException();
        var relayId = flags.GetValueOrDefault("--trial-aci");
        Guid? identity = flags.TryGetValue("--identity", out var clientId) ? Guid.ParseExact(clientId, "D") : null;
        if (identity != null && relayId != null) throw new ArgumentException();
        var named = flags.ContainsKey("--session") || flags.ContainsKey("--sessions-file");
        if (named && (flags.ContainsKey("--host") || flags.ContainsKey("--ip"))) throw new ArgumentException();
        var (host, ip) = named
            ? SessionResolver.Resolve(File.ReadAllBytes(flags["--sessions-file"]), flags["--session"])
            : SessionResolver.Destination(flags["--host"], flags["--ip"]);
        return new(new AzureTarget(host, ip, identity, account, relayId, flags.ContainsKey("--verify-ingress")), null, file, stdio);
    }

    public static async Task<string> ReadHostToken()
    {
        if (!Console.IsInputRedirected) throw new InvalidOperationException();
        var input = new char[1027];
        var length = await Console.In.ReadBlockAsync(input, 0, input.Length);
        var key = new string(input, 0, length);
        if (!Regex.IsMatch(key, @"\A[A-Za-z0-9._~-]{16,1024}\r?\n?\z")) throw new InvalidDataException();
        return key.TrimEnd('\r', '\n');
    }
}
