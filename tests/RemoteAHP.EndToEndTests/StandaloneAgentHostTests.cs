using System.Diagnostics;
using System.Net.WebSockets;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;

namespace RemoteAHP.EndToEndTests;

public class StandaloneAgentHostTests
{
    [Test, Timeout(180_000)]
    public async Task NegotiatesPingsAndSubscribesToRoot(CancellationToken ct)
    {
        var cli = Environment.GetEnvironmentVariable("REMOTE_AHP_AGENT_HOST");
        if (string.IsNullOrEmpty(cli))
            Skip.Test("Set REMOTE_AHP_AGENT_HOST to the VS Code CLI to run this test.");

        var executable = Environment.GetEnvironmentVariable("REMOTE_AHP_EXE")
            ?? throw new InvalidOperationException("Set REMOTE_AHP_EXE to the packaged client.");
        // The host prints its connection token. Never forward its output to logs.
        var dir = Directory.CreateTempSubdirectory("ahp-test-");
        var secret = Convert.ToHexString(RandomNumberGenerator.GetBytes(32));
        var key = Path.Combine(dir.FullName, "host.key");
        using var host = new Process();
        using var bridge = new Process();

        ProcessStartInfo Command(string file, params string[] arguments)
        {
            var start = new ProcessStartInfo(file)
            {
                UseShellExecute = false,
                RedirectStandardOutput = true,
                RedirectStandardInput = true,
                RedirectStandardError = true,
                WorkingDirectory = dir.FullName
            };
            foreach (var arg in arguments) start.ArgumentList.Add(arg);
            return start;
        }

        async Task Observe(StreamReader reader, TaskCompletionSource<int> ready)
        {
            while (await reader.ReadLineAsync() is string line)
            {
                var match = Regex.Match(line, @"ws://(?:localhost|127\.0\.0\.1):(\d+)");
                if (match.Success) ready.TrySetResult(int.Parse(match.Groups[1].Value));
            }
        }

        static void Stop(Process child)
        {
            try { if (!child.HasExited) child.Kill(true); }
            catch (InvalidOperationException) { return; }
            child.WaitForExit();
        }

        try
        {
            await File.WriteAllTextAsync(key, secret, ct);
            if (!OperatingSystem.IsWindows()) File.SetUnixFileMode(key, UnixFileMode.UserRead | UnixFileMode.UserWrite);
            host.StartInfo = Command(Path.GetFullPath(cli), "agent", "host", "--foreground", "--new-instance",
                "--host", "127.0.0.1", "--port", "0", "--connection-token-file", key,
                "--user-data-dir", Path.Combine(dir.FullName, "user"),
                "--server-data-dir", Path.Combine(dir.FullName, "server"), "--idle-timeout", "120");
            host.Start();
            var ready = new TaskCompletionSource<int>(TaskCreationOptions.RunContinuationsAsynchronously);
            var streams = Task.WhenAll(Observe(host.StandardOutput, ready), Observe(host.StandardError, ready));
            if (await Task.WhenAny(ready.Task, streams).WaitAsync(ct) == streams)
                throw new Exception("Standalone host exited before reporting a local port.");
            var url = $"ws://127.0.0.1:{await ready.Task}";
            Console.WriteLine("Standalone Agent Host ready on loopback.");
            bridge.StartInfo = Command(Path.GetFullPath(executable), "connect", url, "--auth", "token", "--stdio");
            // Azure initialization would fail if the direct path accidentally selected it.
            bridge.StartInfo.Environment["AZURE_TOKEN_CREDENTIALS"] = "invalid-for-direct-test";
            bridge.Start();
            var diagnostics = bridge.StandardError.ReadToEndAsync();
            await bridge.StandardInput.WriteLineAsync(secret);
            bridge.StandardInput.Close();
            var line = await bridge.StandardOutput.ReadLineAsync(ct) ?? throw new Exception("No local endpoint.");
            if (line.Contains(secret)) throw new Exception("Remote token exposed.");
            using var client = new ClientWebSocket();
            client.Options.Proxy = null;
            await client.ConnectAsync(new Uri((string)JsonNode.Parse(line)!["url"]!), ct);
            var id = 0;
            async Task<JsonNode?> Call(string method, JsonObject parameters)
            {
                parameters["channel"] = "ahp-root://";
                var request = new JsonObject { ["jsonrpc"] = "2.0", ["id"] = ++id, ["method"] = method, ["params"] = parameters };
                await client.SendAsync(Encoding.UTF8.GetBytes(request.ToJsonString()), WebSocketMessageType.Text, true, ct);
                var bytes = new byte[16384];
                while (true)
                {
                    using var data = new MemoryStream();
                    WebSocketReceiveResult part;
                    do
                    {
                        part = await client.ReceiveAsync(new ArraySegment<byte>(bytes), ct);
                        if (part.MessageType != WebSocketMessageType.Text || data.Length + part.Count > 16777216)
                            throw new Exception($"Unexpected response to {method}.");
                        data.Write(bytes, 0, part.Count);
                    } while (!part.EndOfMessage);
                    var reply = JsonNode.Parse(data.ToArray())!.AsObject();
                    if (reply.ContainsKey("method") || reply["id"]?.ToString() != id.ToString()) continue;
                    if ((string?)reply["jsonrpc"] != "2.0" || !reply.ContainsKey("result") || reply["error"] != null)
                        throw new Exception($"AHP {method} failed.");
                    return reply["result"];
                }
            }
            var hello = await Call("initialize", new()
            {
                ["clientId"] = Guid.NewGuid().ToString(),
                ["protocolVersions"] = new JsonArray("1.2.0", "1.1.0", "1.0.0")
            });
            var version = (string?)hello?["protocolVersion"];
            if (version is not ("1.2.0" or "1.1.0" or "1.0.0")) throw new Exception("Invalid AHP version.");
            Console.WriteLine($"PASS initialize AHP {version}");
            await Call("ping", new());
            Console.WriteLine("PASS ping");
            var root = await Call("subscribe", new());
            var state = root?["snapshot"]?["state"] ?? root?["state"] ?? root;
            if (state?["agents"] is not JsonArray agents) throw new Exception("Missing agent list.");
            Console.WriteLine($"PASS root subscription ({agents.Count} agents)");
            await client.CloseOutputAsync(WebSocketCloseStatus.NormalClosure, "", ct);
        }
        finally
        {
            Stop(bridge);
            Stop(host);
            dir.Delete(true);
        }
    }
}
