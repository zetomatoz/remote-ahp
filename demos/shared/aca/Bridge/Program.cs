using RemoteAHP;
using RemoteAHP.Authentication;
using RemoteAHP.Commands;
using RemoteAHP.Demo;

try
{
    if (args is not [Options.Connect, "demo", ..])
        throw new ArgumentException("Expected the demo session.");

    var flags = ConnectCommand.ReadOptions(args, 2);
    if (flags.Keys.Any(key => !Options.IsOutput(key) && key is not (Options.SessionsFile or Options.FoundryAccount)))
        throw new ArgumentException("Expected an Azure CLI session.");

    var delivery = ConnectCommand.ParseDelivery(flags);
    var account = ConnectCommand.ParseFoundryAccount(flags);
    var session = DemoSession.Read(flags[Options.SessionsFile]);
    var key = await CredentialInput.ReadHostToken();

    Environment.SetEnvironmentVariable("AZURE_TOKEN_CREDENTIALS", "AzureCliCredential");
    var ingress = new DemoIngress(AzureEndpoints.SandboxUrl(session.Host), key, AzureIdentityProvider.Create(null), session.Handler);
    Console.Error.WriteLine(session.UsesRelay
        ? "Demo only: public ACI management hop, TLS to private ingress."
        : "Demo only: direct TLS to public ACA ingress.");
    await ingress.VerifyDenials();
    return await BridgeHost.Run(delivery, account, ingress.Open);
}
catch (Exception error)
{
    return BridgeHost.ReportFailure("demo setup", error);
}
