using System.Net;
using System.Text.RegularExpressions;
using RemoteAHP.Sessions;

namespace RemoteAHP.Commands;

internal sealed record ConnectCommand(
    string Host, IPAddress Ip, Guid? Identity, string? FoundryAccount, string? TrialRelay,
    bool VerifyIngress, string? EndpointPath, bool Stdio)
{
#if AZURE_BROKER
    const string BrokerStatus = "enabled";
#else
    const string BrokerStatus = "disabled (publish with -p:EnableAzureBroker=true)";
#endif

    public const string Usage = $"""
        Remote - AHP
        remote-ahp connect NAME (--endpoint-file PATH | --vscode | --stdio) [--sessions-file PATH]
        remote-ahp --session NAME --sessions-file PATH [--foundry-account NAME]
        remote-ahp --host FQDN --ip PRIVATE_IPV4 [--foundry-account NAME]
        remote-ahp --self-test
        Pipe the Agent Host token to standard input and close the pipe.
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
        if (connect) flags.Add("--session", args[1]);
        for (int i = connect ? 2 : 0; i < args.Length; i++)
        {
            var option = args[i];
            if (option is "--verify-ingress" or "--vscode" or "--stdio") { flags.Add(option, "yes"); continue; }
            if (option is not ("--host" or "--ip" or "--sessions-file" or "--session" or "--foundry-account" or "--trial-aci" or "--identity" or "--endpoint-file")
                || ++i == args.Length || args[i].StartsWith("--")) throw new ArgumentException();
            flags.Add(option, args[i]);
        }
        var outputs = flags.Keys.Count(x => x is "--vscode" or "--endpoint-file" or "--stdio");
        if (outputs > 1 || (connect && outputs != 1)) throw new ArgumentException();
        if (flags.ContainsKey("--stdio") && !Console.IsOutputRedirected) throw new ArgumentException();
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
        return new(host, ip, identity, account, relayId, flags.ContainsKey("--verify-ingress"),
            flags.GetValueOrDefault("--endpoint-file"), flags.ContainsKey("--stdio"));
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
