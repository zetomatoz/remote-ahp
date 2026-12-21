#:property PublishAot=false
// Disposable ACI terminal adapter. Its sole destination is set at deployment.
using System.Net;
using System.Net.Sockets;
using System.Text;

string host = Environment.GetEnvironmentVariable("HOST")!;
var ip = IPAddress.Parse(Environment.GetEnvironmentVariable("IP")!);
var answers = await Dns.GetHostAddressesAsync(host);
if (answers.Length == 0 || !answers.All(ip.Equals)) return 2;
using var tcp = new TcpClient();
await tcp.ConnectAsync(ip, 443);
using var stream = tcp.GetStream();
using var input = new StreamReader(File.OpenRead("/proc/self/fd/3"), Encoding.ASCII);
using var output = new StreamWriter(File.Open("/proc/self/fd/4", FileMode.Open, FileAccess.Write, FileShare.ReadWrite), Encoding.ASCII) { AutoFlush = true };
await output.WriteLineAsync("READY " + host + " " + ip);
async Task Up()
{
    long next = 0;
    while (await input.ReadLineAsync() is string line)
    {
        if (line.Length > 1500 || !line.StartsWith($"{next++}:")) throw new InvalidDataException();
        await stream.WriteAsync(Convert.FromBase64String(line.Split(':')[1]));
    }
}
async Task Down()
{
    long next = 0;
    byte[] buffer = new byte[768];
    while (await stream.ReadAsync(buffer) is int count && count > 0)
    {
        await output.WriteLineAsync($"{next++}:" + Convert.ToBase64String(buffer, 0, count));
        await Task.Delay(3);
    }
}
await await Task.WhenAny(Up(), Down());
return 0;
