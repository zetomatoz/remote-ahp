using System.Net.WebSockets;
using RemoteAHP;
using RemoteAHP.Authentication;
using RemoteAHP.Commands;
using RemoteAHP.Transport;

if (args is [] or ["--help"] or ["-h"])
{
    Console.WriteLine(ConnectCommand.Usage);
    return 0;
}

var stage = "arguments or session map";
try
{
    var command = ConnectCommand.Parse(args);
    stage = "Agent Host credential on standard input";
    Func<CancellationToken, Task<ClientWebSocket>> open;

    if (command.Target is DirectServer direct)
    {
        var credential = direct.Auth == DirectAuth.None ? null : await CredentialInput.ReadDirectCredential();
        open = ct => direct.Open(credential, ct);
    }
    else if (command.Target is AzureTarget azure)
    {
        var hostToken = await CredentialInput.ReadHostToken();
        stage = "Azure credential configuration (check AZURE_TOKEN_CREDENTIALS and --identity)";
        AzureIdentityProvider tokens;
        try
        {
            tokens = AzureIdentityProvider.Create(azure.Identity);
        }
        catch (NotSupportedException)
        {
            Console.Error.WriteLine("Azure credential configuration requires a build with -p:EnableAzureBroker=true.");
            return 1;
        }

        open = new PrivateIngress(azure.Host, azure.Ip, hostToken, tokens).Open;
    }
    else
    {
        throw new InvalidOperationException("Unknown destination.");
    }

    return await BridgeHost.Run(command, open);
}
catch (Exception error)
{
    return BridgeHost.ReportFailure(stage, error);
}
