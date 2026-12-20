using System.Net;
using System.Net.WebSockets;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Text.Json;
using RemoteAHP.Authentication;
using RemoteAHP.Integrations;
using RemoteAHP.Sessions;
using RemoteAHP.Transport;

namespace RemoteAHP;

internal static class SelfTest
{
    public static async Task Run()
    {
        await CheckCredentials();
        await using var app = WebSocketBridge.Create();
        var token = Convert.ToHexString(RandomNumberGenerator.GetBytes(32));
        app.Map("/direct", branch => branch.Run(async context =>
        {
            var request = context.Request;
            var mode = request.Path.Value;
            if (mode is not ("/token" or "/bearer" or "/none") ||
                request.Headers.Authorization.ToString() != (mode == "/bearer" ? "Bearer example" : "") ||
                request.QueryString.Value != (mode == "/token" ? "?tkn=a%2Bb%26c" : ""))
            {
                context.Response.StatusCode = 403;
                return;
            }
            using var accepted = await context.WebSockets.AcceptWebSocketAsync();
            await accepted.CloseOutputAsync(WebSocketCloseStatus.NormalClosure, "", context.RequestAborted);
        }));
        app.Map("/echo", branch => branch.Run(async context =>
        {
            using var echo = await context.WebSockets.AcceptWebSocketAsync();
            try { await WebSocketBridge.Pump(echo, echo, context.RequestAborted); }
            catch (WebSocketException) { }
        }));
        WebSocketBridge.Map(app, token, async ct =>
        {
            var echo = new ClientWebSocket();
            echo.Options.Proxy = null;
            try
            {
                await echo.ConnectAsync(new Uri(WebSocketBridge.LocalAddress(app) + "/echo"), ct);
                return echo;
            }
            catch { echo.Dispose(); throw; }
        });
        await app.StartAsync();
        try { await CheckBridge(WebSocketBridge.LocalAddress(app), token); }
        finally { await app.StopAsync(); }
        Console.WriteLine("PASS session validation, loopback authentication and fragmented JSON-RPC round trip");
    }

    static async Task CheckCredentials()
    {
        var fake = new TestCredential();
        IAccessTokenProvider tokens = new AzureIdentityProvider(fake);
        using var source = new CancellationTokenSource();
        for (int i = 1; i <= 2; i++)
        {
            var token = await tokens.GetTokenAsync(source.Token);
            if (token.Value != $"credential-{i}" || token.ExpiresOn != fake.ExpiresOn ||
                token.ToString()!.Contains(token.Value)) throw new InvalidOperationException();
        }
        source.Cancel();
        try { await tokens.GetTokenAsync(source.Token); throw new InvalidOperationException(); }
        catch (OperationCanceledException) { }
        foreach (var invalid in new[] { "", "bad bearer", "bad\r\nheader" })
        {
            try { _ = new AccessToken(invalid, fake.ExpiresOn); throw new InvalidOperationException(); }
            catch (InvalidDataException) { }
        }
        try { _ = new AccessToken("expired", DateTimeOffset.UnixEpoch); throw new InvalidOperationException(); }
        catch (InvalidDataException) { }
    }

    sealed class TestCredential : Azure.Core.TokenCredential
    {
        int calls;
        public DateTimeOffset ExpiresOn { get; } = DateTimeOffset.UtcNow.AddMinutes(5);

        public override ValueTask<Azure.Core.AccessToken> GetTokenAsync(
            Azure.Core.TokenRequestContext context, CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            if (context.Scopes is not ["https://auth.adcproxy.io/.default"]) throw new InvalidOperationException();
            return ValueTask.FromResult(new Azure.Core.AccessToken($"credential-{++calls}", ExpiresOn));
        }

        public override Azure.Core.AccessToken GetToken(Azure.Core.TokenRequestContext context, CancellationToken cancellationToken)
            => throw new NotSupportedException();
    }

    static void CheckPrivateFile(string path)
    {
        if (OperatingSystem.IsWindows())
        {
            using var identity = WindowsIdentity.GetCurrent();
            var acl = new FileInfo(path).GetAccessControl();
            var rules = acl.GetAccessRules(true, true, typeof(SecurityIdentifier));
            if (!acl.AreAccessRulesProtected || rules.Count != 1 ||
                rules[0] is not FileSystemAccessRule rule || rule.AccessControlType != AccessControlType.Allow ||
                !rule.IdentityReference.Equals(identity.User)) throw new InvalidOperationException();
        }
        else if (File.GetUnixFileMode(path) != (UnixFileMode.UserRead | UnixFileMode.UserWrite))
            throw new InvalidOperationException();
    }

    static async Task CheckBridge(string address, string token)
    {
        const string row = """
            {"sandbox_id":"aaaaaaaa-1111-4111-8111-111111111111","host":"fix--8080.env.eastus2.azurecontainerapps.io","ip":"10.203.1.4"}
            """;
        var map = "{\"fix\":" + row + "}";
        var selected = SessionResolver.Resolve(Encoding.UTF8.GetBytes(map), "fix");
        if (!selected.Ip.Equals(IPAddress.Parse("10.203.1.4"))) throw new InvalidOperationException();
        foreach (var invalid in new[] { map.Replace("10.203.1.4", "127.0.0.1"),
            map.Replace("azurecontainerapps.io", "example.org"), "{\"fix\":" + row + ",\"other\":" + row + "}" })
        {
            try { SessionResolver.Resolve(Encoding.UTF8.GetBytes(invalid), "fix"); throw new InvalidOperationException(); }
            catch (InvalidDataException) { }
        }
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(8));
        var ct = timeout.Token;
        foreach (var (mode, credential) in new[] { ("none", (string?)null), ("token", "a+b&c"), ("bearer", "example") })
        {
            var server = DirectServer.Parse(address.Replace("127.0.0.1", "localhost") + "/direct/" + mode, mode);
            using var socket = await server.Open(credential, ct);
        }
        using var wrong = new ClientWebSocket();
        wrong.Options.Proxy = null;
        wrong.Options.CollectHttpResponseDetails = true;
        try { await wrong.ConnectAsync(new Uri(address + "/?tkn=wrong"), ct); throw new InvalidOperationException(); }
        catch (WebSocketException) when (wrong.HttpStatusCode == HttpStatusCode.Forbidden) { }
        using var profile = new MemoryStream();
        VSCodeProfile.Write(profile, address, token);
        using var settings = JsonDocument.Parse(profile.ToArray());
        var remote = settings.RootElement.GetProperty("chat.remoteAgentHosts")[0];
        var dir = Directory.CreateTempSubdirectory("endpoint test-");
        var path = Path.Combine(dir.FullName, "endpoint.json");
        Uri endpoint;
        try
        {
            EndpointFile.Create(path, address, token);
            try { EndpointFile.Create(path, address, "replacement"); throw new InvalidOperationException(); }
            catch (IOException) { }
            CheckPrivateFile(path);
            using var json = JsonDocument.Parse(File.ReadAllBytes(path));
            endpoint = new Uri(json.RootElement.GetProperty("url").GetString()!);
            if (endpoint.AbsoluteUri != remote.GetProperty("address").GetString() + "/?tkn=" +
                remote.GetProperty("connectionToken").GetString()) throw new InvalidDataException();
        }
        finally { dir.Delete(true); }
        using var client = new ClientWebSocket();
        client.Options.Proxy = null;
        await client.ConnectAsync(endpoint, ct);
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
}
