using RemoteAHP;
using RemoteAHP.Authentication;
using RemoteAHP.Commands;
using RemoteAHP.Trial;

// A separate development executable also works with the extension's executable override.
// It accepts only the trial alias and a map with a sibling relay.id from trial.cs.
try
{
    if (args is not [Options.Connect, "trial", ..] || !args.Contains(Options.SessionsFile))
        throw new ArgumentException("Expected the trial session and explicit session map.");

    var command = ConnectCommand.Parse(args);
    if (command.Target is not AzureTarget { Identity: null } target)
        throw new ArgumentException("Expected an Azure CLI session.");

    var file = args[Array.IndexOf(args, Options.SessionsFile) + 1];
    var directory = Path.GetDirectoryName(Path.GetFullPath(file))!;
    var relayId = File.ReadAllText(Path.Combine(directory, "relay.id")).Trim();
    var key = await CredentialInput.ReadHostToken();

    Environment.SetEnvironmentVariable("AZURE_TOKEN_CREDENTIALS", "AzureCliCredential");
    var ingress = new TrialIngress(target, relayId, key, AzureIdentityProvider.Create(null));
    Console.Error.WriteLine("Trial only: public ACI management hop, TLS to private ingress.");
    await ingress.VerifyDenials();

    return await BridgeHost.Run(command, ingress.Open);
}
catch (Exception error)
{
    return BridgeHost.ReportFailure("trial setup", error);
}
