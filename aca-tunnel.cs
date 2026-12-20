#:sdk Microsoft.NET.Sdk.Web
#:property PublishAot=true
#:property SelfContained=true
#:property EnableDefaultContentItems=false
#:property StaticWebAssetsEnabled=false
#:property RuntimeFrameworkVersion=10.0.16

using System.Diagnostics;
using System.Net;
using System.Net.Sockets;
using System.Net.WebSockets;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using Microsoft.AspNetCore.Http.Features;


const string usage = """
    aca-tunnel --session NAME --sessions-file PATH [--foundry-account NAME] < host-token-file
    aca-tunnel --host FQDN --ip PRIVATE_IPV4 [--foundry-account NAME] < host-token-file
    aca-tunnel --self-test
    Azure VM: --identity MANAGED_IDENTITY_CLIENT_UUID instead of Azure CLI sign-in
    Optional test flags: --trial-aci RESOURCE_ID --verify-ingress
    """;
if (args is [] or ["--help"] or ["-h"]) { Console.WriteLine(usage); return 0; }
var testing = args is ["--self-test"];
var stage = "arguments or session map";
try
{
    var flags = new Dictionary<string, string>();
    for (int i = 0; !testing && i < args.Length; i++)
    {
        var option = args[i];
        if (option == "--verify-ingress") { flags.Add(option, "yes"); continue; }
        if (option is not ("--host" or "--ip" or "--sessions-file" or "--session" or "--foundry-account" or "--trial-aci" or "--identity")
            || ++i == args.Length || args[i].StartsWith("--")) throw new ArgumentException();
        flags.Add(option, args[i]);
    }
    var account = flags.GetValueOrDefault("--foundry-account");
    if (account != null && !Regex.IsMatch(account, @"\A[a-z][a-z0-9]{2,40}\z")) throw new ArgumentException();
    var relayId = flags.GetValueOrDefault("--trial-aci");
    Guid? identity = flags.TryGetValue("--identity", out var clientId) ? Guid.ParseExact(clientId, "D") : null;
    if (identity != null && relayId != null) throw new ArgumentException();
    var named = flags.ContainsKey("--session") || flags.ContainsKey("--sessions-file");
    if (named && (flags.ContainsKey("--host") || flags.ContainsKey("--ip"))) throw new ArgumentException();
    var (host, ip) = testing ? ("localhost", IPAddress.Loopback) : named
        ? Resolve(File.ReadAllBytes(flags["--sessions-file"]), flags["--session"])
        : Destination(flags["--host"], flags["--ip"]);
    string key = "";
    if (!testing)
    {
        stage = "Agent Host credential on standard input";
        if (!Console.IsInputRedirected) throw new InvalidOperationException();
        var input = new char[1027];
        var length = await Console.In.ReadBlockAsync(input, 0, input.Length);
        key = new string(input, 0, length);
        if (!Regex.IsMatch(key, @"\A[A-Za-z0-9._~-]{16,1024}\r?\n?\z")) throw new InvalidDataException();
        key = key.TrimEnd('\r', '\n');
    }
    var ingress = new Ingress(host, ip, key, relayId, identity);
    if (relayId != null) Console.Error.WriteLine("Trial only: public ACI management hop, TLS to private ingress.");
    stage = "loopback listener";
    var secret = Convert.ToHexString(RandomNumberGenerator.GetBytes(32));
    var builder = WebApplication.CreateEmptyBuilder(new WebApplicationOptions());
    builder.WebHost.UseKestrelCore().ConfigureKestrel(options =>
    {
        options.AddServerHeader = false;
        options.Listen(IPAddress.Loopback, 0);
    });
    builder.Logging.ClearProviders();
    await using var app = builder.Build();
    var shutdown = app.Lifetime.ApplicationStopping;
    stage = "ingress controls";
    if (flags.ContainsKey("--verify-ingress")) await ingress.VerifyDenials(shutdown);
    stage = "remote Agent Host connection";
    using var registration = account == null ? null : await ingress.Open(shutdown);
    var agent = registration == null ? null : new Agent(registration);
    stage = "Foundry registration";
    if (agent != null) await agent.Register(account!, shutdown);
    stage = "loopback listener";
    app.UseWebSockets(new WebSocketOptions { KeepAliveInterval = TimeSpan.FromSeconds(7) });
    app.Run(async context =>
    {
        var ct = context.RequestAborted;
        var target = context.Features.Get<IHttpRequestFeature>()?.RawTarget ?? "";
        if (testing && target == "/echo" && context.WebSockets.IsWebSocketRequest)
        {
            using var echo = await context.WebSockets.AcceptWebSocketAsync();
            try { await Pump(echo, echo, ct); } catch (WebSocketException) { }
            return;
        }
        if (!context.WebSockets.IsWebSocketRequest || !CryptographicOperations.FixedTimeEquals(
            Encoding.UTF8.GetBytes(target), Encoding.UTF8.GetBytes("/?tkn=" + secret)))
        {
            context.Response.StatusCode = 403;
            return;
        }

        using var local = await context.WebSockets.AcceptWebSocketAsync();
        try
        {
            using var upstream = testing ? new ClientWebSocket() : await ingress.Open(ct);
            if (testing)
            {
                upstream.Options.Proxy = null;
                await upstream.ConnectAsync(new Uri(LocalAddress(app) + "/echo"), ct);
            }
            else Console.Error.WriteLine("Connected desktop to remote Agent Host.");
            using var stop = CancellationTokenSource.CreateLinkedTokenSource(ct, app.Lifetime.ApplicationStopping);
            var send = Pump(local, upstream, stop.Token);
            var receive = Pump(upstream, local, stop.Token);
            await Task.WhenAny(send, receive);
            stop.Cancel();
            try { await Task.WhenAll(send, receive); } catch (OperationCanceledException) { }
        }
        catch (Exception ex) { Console.Error.WriteLine($"aca-tunnel: AHP relay ended ({ex.GetBaseException().GetType().Name})"); }
    });
    await app.StartAsync();
    var address = LocalAddress(app);
    if (testing)
    {
        stage = "loopback self-test";
        await SelfTest(address, secret);
        await app.StopAsync();
        Console.WriteLine("PASS session validation, loopback authentication and fragmented JSON-RPC round trip");
        return 0;
    }

    stage = "VS Code profile";
    var profile = Directory.CreateTempSubdirectory("aca-agent-").FullName;
    var user = Directory.CreateDirectory(Path.Combine(profile, "User"));
    using (var output = File.Open(Path.Combine(user.FullName, "settings.json"), FileMode.CreateNew, FileAccess.Write))
        WriteProfile(output, address, secret);
    Console.Error.WriteLine($"code --agents --user-data-dir \"{profile}\" --extensions-dir \"{Path.Combine(profile, "extensions")}\"");
    stage = "Foundry registration keepalive";
    if (agent == null) await app.WaitForShutdownAsync();
    else
    {
        try { await agent.Maintain(shutdown); }
        catch (OperationCanceledException) when (shutdown.IsCancellationRequested) { }
        finally { await app.StopAsync(); }
    }
    return 0;
}
catch (Exception error)
{
    Console.Error.WriteLine($"aca-tunnel: {stage} failed ({error.GetBaseException().GetType().Name})");
    return 1;
}
static string LocalAddress(WebApplication app) => app.Urls.Single().Replace("http://", "ws://");

static (string, IPAddress) Destination(string host, string address)
{
    if (host.Length > 253 || !Regex.IsMatch(host,
        @"\A(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.){2,}azurecontainerapps\.io\z",
        RegexOptions.NonBacktracking)) throw new InvalidDataException();
    var ip = IPAddress.Parse(address);
    if (ip.ToString() != address || ip.GetAddressBytes() is not
        ([10, _, _, _] or [172, >= 16 and <= 31, _, _] or [192, 168, _, _]))
        throw new InvalidDataException();
    return (host, ip);
}

static (string, IPAddress) Resolve(byte[] data, string name)
{
    using var map = JsonDocument.Parse(data, new JsonDocumentOptions { AllowDuplicateProperties = false });
    var hosts = new HashSet<string>();
    var ids = new HashSet<Guid>();
    var targets = new Dictionary<string, (string, IPAddress)>();
    foreach (var row in map.RootElement.EnumerateObject())
    {
        var entry = row.Value;
        if (!Regex.IsMatch(row.Name, @"\A[a-z0-9][a-z0-9-]{0,62}\z") ||
            entry.EnumerateObject().Count() != 3 ||
            !ids.Add(entry.GetProperty("sandbox_id").GetGuid())) throw new InvalidDataException();
        var target = Destination(entry.GetProperty("host").GetString()!, entry.GetProperty("ip").GetString()!);
        if (!hosts.Add(target.Item1)) throw new InvalidDataException();
        targets.Add(row.Name, target);
    }
    return targets[name];
}

static async Task Pump(WebSocket from, WebSocket to, CancellationToken ct)
{
    const int limit = 16 * 1024 * 1024;
    var chunk = new byte[16384];
    using var buffer = new MemoryStream();
    while (true)
    {
        var part = await from.ReceiveAsync(chunk.AsMemory(), ct);
        if (part.MessageType == WebSocketMessageType.Close) return;
        if (part.MessageType != WebSocketMessageType.Text || buffer.Length + part.Count > limit)
            throw new InvalidDataException();
        buffer.Write(chunk, 0, part.Count);
        if (!part.EndOfMessage) continue;
        var message = buffer.GetBuffer().AsMemory(0, (int)buffer.Length);
        using (var json = JsonDocument.Parse(message))
            if (json.RootElement.GetProperty("jsonrpc").GetString() != "2.0") throw new FormatException();
        await to.SendAsync(message, WebSocketMessageType.Text, true, ct);
        buffer.SetLength(0);
    }
}

static void WriteProfile(Stream stream, string address, string token)
{
    using var writer = new Utf8JsonWriter(stream, new() { Indented = true });
    writer.WriteStartObject();
    writer.WriteBoolean("chat.remoteAgentHostsEnabled", true);
    writer.WriteBoolean("chat.remoteAgentHostsAutoConnect", true);
    writer.WriteStartArray("chat.remoteAgentHosts");
    writer.WriteStartObject();
    writer.WriteString("name", "ACA Agent");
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

static async Task SelfTest(string address, string token)
{
    const string row = """
        {"sandbox_id":"aaaaaaaa-1111-4111-8111-111111111111","host":"fix--8080.env.eastus2.azurecontainerapps.io","ip":"10.203.1.4"}
        """;
    var map = "{\"fix\":" + row + "}";
    var selected = Resolve(Encoding.UTF8.GetBytes(map), "fix");
    if (!selected.Item2.Equals(IPAddress.Parse("10.203.1.4"))) throw new InvalidOperationException();
    foreach (var invalid in new[] { map.Replace("10.203.1.4", "127.0.0.1"),
        map.Replace("azurecontainerapps.io", "example.org"), "{\"fix\":" + row + ",\"other\":" + row + "}" })
    {
        try { Resolve(Encoding.UTF8.GetBytes(invalid), "fix"); throw new InvalidOperationException(); }
        catch (InvalidDataException) { }
    }
    using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(8));
    var ct = timeout.Token;
    using var wrong = new ClientWebSocket();
    wrong.Options.Proxy = null;
    wrong.Options.CollectHttpResponseDetails = true;
    try { await wrong.ConnectAsync(new Uri(address + "/?tkn=wrong"), ct); throw new InvalidOperationException(); }
    catch (WebSocketException) when (wrong.HttpStatusCode == HttpStatusCode.Forbidden) { }
    using var profile = new MemoryStream();
    WriteProfile(profile, address, token);
    using var settings = JsonDocument.Parse(profile.ToArray());
    var remote = settings.RootElement.GetProperty("chat.remoteAgentHosts")[0];
    using var client = new ClientWebSocket();
    client.Options.Proxy = null;
    await client.ConnectAsync(new Uri(remote.GetProperty("address").GetString() + "/?tkn=" +
        remote.GetProperty("connectionToken").GetString()), ct);
    var data = """{"jsonrpc":"2.0","id":1,"method":"ping"}"""u8.ToArray();
    await client.SendAsync(data.AsMemory(0, 8), WebSocketMessageType.Text, false, ct);
    await client.SendAsync(data.AsMemory(8), WebSocketMessageType.Text, true, ct);
    var reply = new byte[128];
    int offset = 0;
    ValueWebSocketReceiveResult part;
    do
    {
        part = await client.ReceiveAsync(reply.AsMemory(offset), ct);
        offset += part.Count;
    } while (!part.EndOfMessage);
    if (!data.AsSpan().SequenceEqual(reply.AsSpan(0, offset))) throw new InvalidDataException();
    await client.CloseOutputAsync(WebSocketCloseStatus.NormalClosure, "", ct);
}

// The normal path connects directly. The trial path carries the same TLS stream
// through an explicitly selected disposable ACI on a private VNet.
sealed class Ingress(string host, IPAddress ip, string key, string? relayId, Guid? identity)
{
    public async Task<ClientWebSocket> Open(CancellationToken ct, int negative = 0)
    {
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(ct);
        deadline.CancelAfter(TimeSpan.FromSeconds(75));
        var cancel = deadline.Token;
        if (relayId is null)
        {
            var answers = await Dns.GetHostAddressesAsync(host, cancel);
            if (answers.Length == 0 || answers.Any(a => !a.Equals(ip))) throw new InvalidDataException("DNS");
        }
        var socket = new ClientWebSocket();
        socket.Options.CollectHttpResponseDetails = true;
        socket.Options.KeepAliveInterval = TimeSpan.FromSeconds(7);
        var handler = new SocketsHttpHandler
        {
            UseProxy = false,
            UseCookies = false,
            AllowAutoRedirect = false,
            ConnectCallback = async (_, token) =>
            {
                if (relayId != null)
                    return await TrialStream.Open(relayId, host, ip, token);
                var tcp = new Socket(AddressFamily.InterNetwork, SocketType.Stream, ProtocolType.Tcp);
                try { await tcp.ConnectAsync(ip, 443, token); return new NetworkStream(tcp, true); }
                catch { tcp.Dispose(); throw; }
            }
        };
        using var http = new HttpMessageInvoker(handler);
        try
        {
            if (negative != 1)
            {
                var bearer = negative == 2 ? "invalid" :
                    identity is Guid id ? await Azure.ManagedIdentity(id, cancel) : await Azure.Run(
                    "account get-access-token --resource https://auth.adcproxy.io --query accessToken -o tsv", cancel);
                if (!Regex.IsMatch(bearer, @"\A[-A-Za-z0-9._~+/]+=*\z")) throw new InvalidDataException();
                socket.Options.SetRequestHeader("Authorization", "Bearer " + bearer);
            }
            var uri = new Uri($"wss://{host}/" + (negative == 0 ? "?tkn=" + key : ""));
            await socket.ConnectAsync(uri, http, cancel);
            return socket;
        }
        catch (WebSocketException) when (negative != 0 && (int)socket.HttpStatusCode == (negative == 3 ? 403 : 401))
        {
            socket.Dispose();
            throw new ExpectedDenial();
        }
        catch { socket.Dispose(); throw; }
    }

    public async Task VerifyDenials(CancellationToken ct)
    {
        for (int n = 1; n <= 3; n++)
        {
            try { using var unexpected = await Open(ct, n); throw new InvalidOperationException(); }
            catch (ExpectedDenial) { }
        }
        Console.Error.WriteLine("PASS missing and invalid Entra bearer 401/401, missing host token 403");
    }

    sealed class ExpectedDenial : Exception;
}

static class Azure
{
    // Only for an Azure workstation with this user-assigned managed identity.
    public static async Task<string> ManagedIdentity(Guid clientId, CancellationToken ct)
    {
        using var client = new HttpClient(new SocketsHttpHandler
        {
            AllowAutoRedirect = false,
            UseProxy = false,
            UseCookies = false
        })
        { Timeout = TimeSpan.FromSeconds(5), MaxResponseContentBufferSize = 65536 };
        const string endpoint = "http://169.254.169.254/metadata/identity/oauth2/token";
        var audience = Uri.EscapeDataString("https://auth.adcproxy.io");
        using var request = new HttpRequestMessage(HttpMethod.Get,
            $"{endpoint}?api-version=2018-02-01&resource={audience}&client_id={clientId:D}");
        request.Headers.Add("Metadata", "true");
        using var response = await client.SendAsync(request, ct);
        response.EnsureSuccessStatusCode();
        using var payload = JsonDocument.Parse(await response.Content.ReadAsByteArrayAsync(ct));
        return payload.RootElement.GetProperty("access_token").GetString() ?? throw new InvalidDataException();
    }

    public static async Task<string> Run(string command, CancellationToken ct)
    {
        // Only fixed arguments and strictly validated resource IDs reach this helper.
        var info = OperatingSystem.IsWindows()
            ? new ProcessStartInfo("cmd.exe", "/d /c az " + command)
            : new ProcessStartInfo("az", command);
        info.Environment["AZURE_LOGGING_ENABLE_LOG_FILE"] = "false";
        info.Environment["AZURE_CORE_COLLECT_TELEMETRY"] = "false";
        info.RedirectStandardInput = info.RedirectStandardOutput = info.RedirectStandardError = true;
        info.UseShellExecute = false;
        using var az = Process.Start(info)!;
        az.StandardInput.Close();
        using var cancel = ct.Register(() => { try { az.Kill(true); } catch (Exception) { } });
        var stdout = az.StandardOutput.ReadToEndAsync(ct);
        var stderr = az.StandardError.BaseStream.CopyToAsync(Stream.Null, ct);
        await Task.WhenAll(stdout, stderr, az.WaitForExitAsync(ct));
        if (az.ExitCode != 0) throw new InvalidOperationException("Azure CLI");
        return (await stdout).TrimEnd('\r', '\n');
    }
}

sealed class TrialStream(ClientWebSocket socket) : Stream
{
    readonly byte[] chunk = new byte[8192];
    readonly StringBuilder pending = new();
    byte[] current = [];
    int offset;
    long tx, rx;

    public static async Task<TrialStream> Open(string id, string host, IPAddress ip, CancellationToken ct)
    {
        if (!Regex.IsMatch(id, @"\A/subscriptions/[0-9a-f-]{36}/resourceGroups/[A-Za-z0-9._-]+/providers/Microsoft.ContainerInstance/containerGroups/acawss-pair-[a-f0-9]{12}\z"))
            throw new InvalidDataException();
        var state = await Azure.Run($"container show --ids {id} --query tags.acawssRun -o tsv", ct);
        if (state != id[^12..]) throw new InvalidOperationException();
        const string body = "{\\\"command\\\":\\\"/tmp/connect\\\",\\\"terminalSize\\\":{\\\"cols\\\":80,\\\"rows\\\":24}}";
        using var response = JsonDocument.Parse(await Azure.Run(
            $"rest -m post -u https://management.azure.com{id}/containers/probe/exec?api-version=2023-05-01 --body \"{body}\" -o json", ct));
        var uri = new Uri(response.RootElement.GetProperty("webSocketUri").GetString()!);
        if (uri.Scheme != "wss" || uri.Port != 19390 || uri.UserInfo.Length > 0 ||
            !Regex.IsMatch(uri.Host, @"^[a-z0-9-]+\.eastus2\.atlas\.cloudapp\.azure\.com$") ||
            !uri.AbsolutePath.StartsWith("/execstream/sessionId/")) throw new InvalidDataException();
        var client = new ClientWebSocket();
        try
        {
            using var http = new HttpMessageInvoker(new SocketsHttpHandler { AllowAutoRedirect = false, UseProxy = false });
            await client.ConnectAsync(uri, http, ct);
            var password = response.RootElement.GetProperty("password").GetString()!;
            await client.SendAsync(Encoding.UTF8.GetBytes(password).AsMemory(), WebSocketMessageType.Text, true, ct);
            var stream = new TrialStream(client);
            if ((await stream.Line(ct))?.TrimEnd().EndsWith($"READY {host} {ip}", StringComparison.Ordinal) != true) throw new IOException("Relay");
            return stream;
        }
        catch { client.Dispose(); throw; }
    }

    async Task<string?> Line(CancellationToken ct)
    {
        while (true)
        {
            var line = pending.ToString();
            int index = line.IndexOf('\n');
            if (index >= 0) { pending.Remove(0, index + 1); return line[..index]; }
            if (line.Length > 4096) throw new IOException();
            var frame = await socket.ReceiveAsync(chunk.AsMemory(), ct);
            if (frame.MessageType == WebSocketMessageType.Close) return null;
            pending.Append(Encoding.ASCII.GetString(chunk, 0, frame.Count));
        }
    }

    public override async ValueTask<int> ReadAsync(Memory<byte> dest, CancellationToken ct = default)
    {
        if (offset == current.Length)
        {
            var line = await Line(ct);
            // ACI terminals may echo input. Only outgoing Base64 lines have the space suffix.
            while (line?.TrimEnd('\r').EndsWith(" ", StringComparison.Ordinal) == true) line = await Line(ct);
            if (line == null) return 0;
            if (!line.StartsWith($"{rx++}:")) throw new RelaySequenceException();
            current = Convert.FromBase64String(line[(line.IndexOf(':') + 1)..]);
            offset = 0;
        }
        int n = Math.Min(dest.Length, current.Length - offset);
        current.AsMemory(offset, n).CopyTo(dest);
        offset += n;
        return n;
    }
    public override async ValueTask WriteAsync(ReadOnlyMemory<byte> data, CancellationToken ct = default)
    {
        while (data.Length > 0)
        {
            int n = Math.Min(data.Length, 768);
            var packet = $"{tx++}:" + Convert.ToBase64String(data.Span[..n]) + " \n";
            await socket.SendAsync(Encoding.ASCII.GetBytes(packet).AsMemory(), WebSocketMessageType.Binary, true, ct);
            data = data[n..];
            await Task.Delay(3, ct);
        }
    }
    protected override void Dispose(bool disposing) { if (disposing) socket.Dispose(); base.Dispose(disposing); }
    public override bool CanRead => true;
    public override bool CanWrite => true;
    public override bool CanSeek => false;
    public override int Read(byte[] b, int o, int n) => ReadAsync(b.AsMemory(o, n)).AsTask().GetAwaiter().GetResult();
    public override void Write(byte[] b, int o, int n) => WriteAsync(b.AsMemory(o, n)).AsTask().GetAwaiter().GetResult();
    public override void Flush() { }
    public override long Length => throw new NotSupportedException();
    public override long Position { get => throw new NotSupportedException(); set => throw new NotSupportedException(); }
    public override long Seek(long o, SeekOrigin origin) => throw new NotSupportedException();
    public override void SetLength(long value) => throw new NotSupportedException();
}

sealed class Agent(ClientWebSocket socket)
{
    const string Root = "ahp-root://";
    const string Source = "vscode.byok/copilotcli/customendpoint/ACA%20Foundry";
    int id;
    async Task Send(string method, JsonObject parameters, CancellationToken ct, bool request = true)
    {
        var msg = new JsonObject { ["jsonrpc"] = "2.0", ["method"] = method, ["params"] = parameters };
        if (request) msg["id"] = ++id;
        await socket.SendAsync(Encoding.UTF8.GetBytes(msg.ToJsonString()).AsMemory(), WebSocketMessageType.Text, true, ct);
    }

    async Task<JsonNode> Request(string method, JsonObject parameters, CancellationToken ct)
    {
        await Send(method, parameters, ct);
        byte[] chunk = new byte[16384];
        using var data = new MemoryStream();
        while (true)
        {
            var part = await socket.ReceiveAsync(chunk.AsMemory(), ct);
            if (part.MessageType != WebSocketMessageType.Text || data.Length + part.Count > 16777216)
                throw new InvalidDataException();
            data.Write(chunk, 0, part.Count);
            if (!part.EndOfMessage) continue;
            var msg = JsonNode.Parse(data.GetBuffer().AsSpan(0, (int)data.Length))!;
            data.SetLength(0);
            if (msg["method"] != null || msg["id"]?.ToString() != id.ToString()) continue;
            if ((string?)msg["jsonrpc"] != "2.0" || msg["error"] != null) throw new InvalidDataException();
            return msg["result"]!;
        }
    }

    async Task<JsonNode> State(CancellationToken ct)
    {
        var result = await Request("subscribe", new() { ["channel"] = Root }, ct);
        return result["snapshot"]?["state"] ?? result["state"] ?? result;
    }

    async Task<bool> Ready(CancellationToken ct)
    {
        var state = await State(ct);
        if (state["modelSources"] is not JsonArray { Count: 1 } sources || (string?)sources[0]?["id"] != Source)
            return false;
        var models = (state["agents"]?.AsArray() ?? []).Where(a => (string?)a?["provider"] == "copilotcli")
            .SelectMany(a => a?["models"]?.AsArray() ?? []);
        return models.Count(m => Regex.IsMatch((string?)m?["id"] ?? "", "^modelsource~[a-f0-9]+/gpt-5-nano$")) == 1;
    }

    public async Task Register(string account, CancellationToken ct)
    {
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
        timeout.CancelAfter(TimeSpan.FromSeconds(45));
        var cancel = timeout.Token;
        var hello = await Request("initialize", new()
        {
            ["channel"] = Root,
            ["clientId"] = Guid.NewGuid().ToString(),
            ["protocolVersions"] = new JsonArray("1.2.0")
        }, cancel);
        if ((string?)hello["protocolVersion"] != "1.2.0") throw new InvalidDataException();
        if ((await State(cancel))["modelSources"] is JsonArray { Count: > 0 }) throw new InvalidDataException();
        var action = JsonNode.Parse("""
        {
          "type":"root/modelSourceRegisterRequested","provider":"copilotcli",
          "displayName":"ACA Foundry","retention":"contributingClient",
          "registration":{"format":"code.visualstudio.com/byok-endpoints@1",
            "definition":{"requiresCredential":false,"models":[{
              "id":"gpt-5-nano","name":"ACA private nano","toolCalling":true,
              "maxInputTokens":120000,"maxOutputTokens":4096,
              "endpoint":{"type":"openai","wireApi":"responses"}
            }]}}
        }
        """)!;
        action["modelSourceId"] = Source;
        action["registration"]!["definition"]!["models"]![0]!["endpoint"]!["baseUrl"] =
            $"https://{account}.services.ai.azure.com/openai/v1";
        await Send("dispatchAction", new() { ["channel"] = Root, ["clientSeq"] = 1, ["action"] = action }, cancel, false);
        while (!await Ready(cancel)) await Task.Delay(500, cancel);
        Console.Error.WriteLine("PASS AHP 1.2.0 and private gpt-5-nano registration");
    }

    public async Task Maintain(CancellationToken ct)
    {
        // AHP keeps the model for the lifetime of this contributing socket.
        // Drain notifications without repeatedly requesting the entire host snapshot.
        byte[] chunk = new byte[16384];
        while (!ct.IsCancellationRequested)
        {
            var frame = await socket.ReceiveAsync(chunk.AsMemory(), ct);
            if (frame.MessageType != WebSocketMessageType.Text) throw new IOException();
        }
    }
}
sealed class RelaySequenceException : IOException;
