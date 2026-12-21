using System.Net;
using System.Net.WebSockets;
using System.Text;

namespace RemoteAHP.Trial;

/// <summary>Trial-only byte stream through an ACI terminal on the private network.</summary>
internal sealed class TrialStream(ClientWebSocket socket) : Stream
{
    private const int PayloadBytes = 768;
    private const int LineLimit = 4096;

    private readonly byte[] chunk = new byte[8192];
    private readonly StringBuilder pending = new();
    private byte[] current = [];
    private int offset;
    private long tx, rx;

    public static async Task<TrialStream> Open(string id, string host, IPAddress ip, CancellationToken ct)
    {
        var client = await RelayTerminal.Open(id, ct);
        return await Accept(client, host, ip, ct);
    }

    internal static async Task<TrialStream> Accept(ClientWebSocket client, string host, IPAddress ip, CancellationToken ct)
    {
        try
        {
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
            if ((index < 0 ? line.Length : index) > LineLimit) throw new IOException();
            if (index >= 0)
            {
                pending.Remove(0, index + 1);
                return line[..index];
            }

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

    sealed class RelaySequenceException : IOException;
}
