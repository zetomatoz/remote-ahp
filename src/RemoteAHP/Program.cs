using System.Security.Cryptography;
using RemoteAHP;
using RemoteAHP.Authentication;
using RemoteAHP.Commands;
using RemoteAHP.Integrations;
using RemoteAHP.Models;
using RemoteAHP.Transport;

var stage = "arguments or session map";
try
{
    if (args is [] or ["--help"] or ["-h"])
    {
        Console.WriteLine(ConnectCommand.Usage);
        return 0;
    }
    if (args is ["--self-test"])
    {
        stage = "loopback self-test";
        await SelfTest.Run();
        return 0;
    }

    var command = ConnectCommand.Parse(args);
    stage = "Agent Host credential on standard input";
    var hostToken = await ConnectCommand.ReadHostToken();
    stage = "Azure credential configuration (check AZURE_TOKEN_CREDENTIALS and --identity)";
    AzureIdentityProvider tokens;
    try { tokens = AzureIdentityProvider.Create(command.Identity); }
    catch (NotSupportedException)
    {
        Console.Error.WriteLine("Azure credential configuration requires a build with -p:EnableAzureBroker=true.");
        return 1;
    }
    var ingress = new PrivateIngress(command.Host, command.Ip, hostToken, command.TrialRelay, tokens);
    if (command.TrialRelay != null)
        Console.Error.WriteLine("Trial only: public ACI management hop, TLS to private ingress.");

    stage = "loopback listener";
    await using var app = WebSocketBridge.Create();
    var shutdown = app.Lifetime.ApplicationStopping;
    stage = "ingress controls";
    if (command.VerifyIngress) await ingress.VerifyDenials(shutdown);
    stage = "remote Agent Host connection";
    using var registration = command.FoundryAccount == null ? null : await ingress.Open(shutdown);
    var foundry = registration == null ? null : new FoundryRegistration(registration);
    stage = "Foundry registration";
    if (foundry != null) await foundry.Register(command.FoundryAccount!, shutdown);

    stage = "loopback listener";
    var secret = Convert.ToHexString(RandomNumberGenerator.GetBytes(32));
    WebSocketBridge.Map(app, secret, async ct =>
    {
        var upstream = await ingress.Open(ct);
        Console.Error.WriteLine("Connected client to remote Agent Host.");
        return upstream;
    });
    await app.StartAsync();
    var address = WebSocketBridge.LocalAddress(app);
    if (command.Stdio)
    {
        stage = "local endpoint pipe";
        using var output = Console.OpenStandardOutput();
        EndpointFile.Write(output, address, secret);
        output.WriteByte((byte)'\n');
        output.Flush();
    }
    else if (command.EndpointPath is string path)
    {
        stage = "local endpoint file";
        EndpointFile.Create(path, address, secret);
        Console.Error.WriteLine("Local WebSocket endpoint ready. Keep the endpoint file private.");
    }
    else
    {
        stage = "VS Code profile";
        VSCodeProfile.LaunchInstructions(address, secret);
    }

    stage = "Foundry registration keepalive";
    if (foundry == null) await app.WaitForShutdownAsync();
    else
    {
        try { await foundry.Maintain(shutdown); }
        catch (OperationCanceledException) when (shutdown.IsCancellationRequested) { }
        finally { await app.StopAsync(); }
    }
    return 0;
}
catch (Exception error)
{
    Console.Error.WriteLine($"remote-ahp: {stage} failed ({error.GetBaseException().GetType().Name})");
    return 1;
}
