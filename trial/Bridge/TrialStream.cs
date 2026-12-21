using System.Diagnostics;
using System.Net;
using System.Net.WebSockets;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace RemoteAHP.Trial;

/// <summary>Trial-only byte stream through an ACI terminal on the private network.</summary>
internal sealed class TrialStream(ClientWebSocket socket) : Stream
{
    // ACI's management API opens a disposable exec terminal, not an Agent Host port.
    private const string ManagementEndpoint = "https://management.azure.com";
    private const string ExecApiVersion = "2023-05-01";
    private const int PayloadBytes = 768;
    private const int LineLimit = 4096;
    private const int ExecPort = 19390;

    private readonly byte[] chunk = new byte[8192];
    private readonly StringBuilder pending = new();
    private byte[] current = [];
    private int offset;
    private long tx, rx;

    public static async Task<TrialStream> Open(string id, string host, IPAddress ip, CancellationToken ct)
    {
        if (!Regex.IsMatch(id, @"\A/subscriptions/[0-9a-f-]{36}/resourceGroups/[A-Za-z0-9._-]+/providers/Microsoft.ContainerInstance/containerGroups/acawss-pair-[a-f0-9]{12}\z"))
            throw new InvalidDataException();

        var state = await RunAzureCli($"container show --ids {id} --query tags.acawssRun -o tsv", ct);
        if (state != id[^12..]) throw new InvalidOperationException();

        const string body = "{\\\"command\\\":\\\"/tmp/connect\\\",\\\"terminalSize\\\":{\\\"cols\\\":80,\\\"rows\\\":24}}";
        using var response = JsonDocument.Parse(await RunAzureCli(
            $"rest -m post -u {ManagementEndpoint}{id}/containers/probe/exec?api-version={ExecApiVersion} --body \"{body}\" -o json", ct));

        // Only the East US 2 ACI exec endpoint can receive the short-lived terminal password.
        var uri = new Uri(response.RootElement.GetProperty("webSocketUri").GetString()!);
        if (uri.Scheme != "wss" || uri.Port != ExecPort || uri.UserInfo.Length > 0 ||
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
            var ready = await stream.Line(ct);
            if (ready?.TrimEnd().EndsWith($"READY {host} {ip}", StringComparison.Ordinal) != true)
                throw new IOException("Relay destination mismatch.");

            return stream;
        }
        catch
        {
            client.Dispose();
            throw;
        }
    }

    async Task<string?> Line(CancellationToken ct)
    {
        while (true)
        {
            var line = pending.ToString();
            int index = line.IndexOf('\n');
            if (index >= 0)
            {
                pending.Remove(0, index + 1);
                return line[..index];
            }

            if (line.Length > LineLimit) throw new IOException();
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
            int n = Math.Min(data.Length, PayloadBytes);
            var packet = $"{tx++}:" + Convert.ToBase64String(data.Span[..n]) + " \n";
            await socket.SendAsync(Encoding.ASCII.GetBytes(packet).AsMemory(), WebSocketMessageType.Binary, true, ct);
            data = data[n..];
            await Task.Delay(3, ct);
        }
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing)
            socket.Dispose();

        base.Dispose(disposing);
    }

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

    static async Task<string> RunAzureCli(string command, CancellationToken ct)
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

    sealed class RelaySequenceException : IOException;
}
