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
using System.Text.RegularExpressions;
using Microsoft.AspNetCore.Http.Features;

const string usage = """
    aca-tunnel --session NAME --sessions-file PATH < host-token-file
    aca-tunnel --host FQDN --ip PRIVATE_IPV4 < host-token-file
    aca-tunnel --self-test
    Connect VS Code Agents to a private ACA Agent Host using Azure CLI.
    """;
if (args is [] or ["--help"] or ["-h"])
{
    Console.WriteLine(usage);
    return 0;
}

var testing = args is ["--self-test"];
var stage = "arguments or session map";
try
{
    var (host, ip) = args switch
    {
        ["--self-test"] => ("localhost", IPAddress.Loopback),
        ["--host", var name, "--ip", var expectedIp] => Destination(name, expectedIp),
        ["--session", var name, "--sessions-file", var path] => Resolve(File.ReadAllBytes(path), name),
        _ => throw new ArgumentException()
    };
    string key = "";
    if (!testing)
    {
        stage = "private DNS";
        await VerifyDns(host, ip, CancellationToken.None);
        stage = "Agent Host credential on standard input";
        if (!Console.IsInputRedirected) throw new InvalidOperationException();
        var input = new char[1027];
        var length = await Console.In.ReadBlockAsync(input, 0, input.Length);
        key = new string(input, 0, length);
        if (!Regex.IsMatch(key, @"\A[A-Za-z0-9._~-]{16,1024}\r?\n?\z")) throw new InvalidDataException();
        key = key.TrimEnd('\r', '\n');
    }

    stage = "loopback listener";
    var secret = Convert.ToHexString(RandomNumberGenerator.GetBytes(32));
    var builder = WebApplication.CreateEmptyBuilder(new WebApplicationOptions());
    builder.WebHost.UseKestrelCore().ConfigureKestrel(options =>
    {
        options.AddServerHeader = false;
        options.Listen(IPAddress.Loopback, 0);
    });
    builder.Logging.ClearProviders(); // Request targets can contain connection tokens.
    await using var app = builder.Build();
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
        using var upstream = new ClientWebSocket();
        using var http = new HttpMessageInvoker(new SocketsHttpHandler
        {
            AllowAutoRedirect = false, UseProxy = false, UseCookies = false,
            ConnectCallback = async (_, cancel) =>
            {
                var socket = new Socket(AddressFamily.InterNetwork, SocketType.Stream, ProtocolType.Tcp);
                try
                {
                    await socket.ConnectAsync(ip, 443, cancel);
                    return new NetworkStream(socket, ownsSocket: true);
                }
                catch { socket.Dispose(); throw; }
            }
        });
        var step = "endpoint verification";
        try
        {
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
            timeout.CancelAfter(TimeSpan.FromSeconds(45));
            upstream.Options.KeepAliveInterval = TimeSpan.FromSeconds(7);
            if (testing)
            {
                upstream.Options.Proxy = null;
                await upstream.ConnectAsync(new Uri(LocalAddress(app) + "/echo"), timeout.Token);
            }
            else
            {
                await VerifyDns(host, ip, timeout.Token);
                step = "Azure CLI authentication";
                var bearer = await Bearer(timeout.Token);
                upstream.Options.SetRequestHeader("Authorization", "Bearer " + bearer);
                step = "private WebSocket upgrade";
                // The URI supplies TLS SNI and certificate validation. TCP uses the checked IP.
                await upstream.ConnectAsync(new Uri($"wss://{host}/?tkn={key}"), http, timeout.Token);
            }
            step = "AHP relay";
            using var stop = CancellationTokenSource.CreateLinkedTokenSource(ct, app.Lifetime.ApplicationStopping);
            var send = Pump(local, upstream, stop.Token);
            var receive = Pump(upstream, local, stop.Token);
            await Task.WhenAny(send, receive);
            stop.Cancel();
            try { await Task.WhenAll(send, receive); } catch (OperationCanceledException) { }
        }
        catch (Exception) { Console.Error.WriteLine($"aca-tunnel: {step} ended"); }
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
    await app.WaitForShutdownAsync();
    return 0;
}
catch (Exception)
{
    Console.Error.WriteLine($"aca-tunnel: {stage} failed");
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

static async Task VerifyDns(string host, IPAddress ip, CancellationToken ct)
{
    var answers = await Dns.GetHostAddressesAsync(host, ct).WaitAsync(TimeSpan.FromSeconds(10), ct);
    if (answers.Length == 0 || answers.Any(a => !a.Equals(ip))) throw new InvalidDataException();
}

static async Task<string> Bearer(CancellationToken ct)
{
    const string command = "az account get-access-token --resource https://auth.adcproxy.io --query accessToken -o tsv --only-show-errors";
    var info = OperatingSystem.IsWindows()
        ? new ProcessStartInfo("cmd.exe", "/d /c " + command)
        : new ProcessStartInfo("az", command[3..]);
    info.UseShellExecute = false;
    info.RedirectStandardInput = info.RedirectStandardOutput = info.RedirectStandardError = true;
    using var az = Process.Start(info)!;
    az.StandardInput.Close();
    using var cancel = ct.Register(() => { try { az.Kill(true); } catch (Exception) { } });
    var stdout = az.StandardOutput.ReadToEndAsync(ct);
    var stderr = az.StandardError.BaseStream.CopyToAsync(Stream.Null, ct);
    await Task.WhenAll(stdout, stderr, az.WaitForExitAsync(ct));
    var token = (await stdout).TrimEnd('\r', '\n');
    if (az.ExitCode != 0 || !Regex.IsMatch(token, @"\A[-A-Za-z0-9._~+/]+=*\z")) throw new InvalidDataException();
    return token;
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
            if (json.RootElement.GetProperty("jsonrpc").GetString() != "2.0") throw new InvalidDataException();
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
