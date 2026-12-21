namespace RemoteAHP.Integrations;

/// <summary>One owner for the private local endpoint, chosen before reading credentials.</summary>
internal abstract record EndpointDelivery(string Stage)
{
    public abstract void Publish(string address, string secret);

    internal sealed record Profile() : EndpointDelivery("VS Code profile")
    {
        public override void Publish(string address, string secret) =>
            VSCodeProfile.LaunchInstructions(address, secret);
    }

    internal sealed record Pipe() : EndpointDelivery("local endpoint pipe")
    {
        public override void Publish(string address, string secret)
        {
            using var output = Console.OpenStandardOutput();
            EndpointFile.Write(output, address, secret);
            output.WriteByte((byte)'\n');
            output.Flush();
        }
    }

    internal sealed record File(string Path) : EndpointDelivery("local endpoint file")
    {
        public override void Publish(string address, string secret)
        {
            EndpointFile.Create(Path, address, secret);
            Console.Error.WriteLine("Local WebSocket endpoint ready. Keep the endpoint file private.");
        }
    }
}
