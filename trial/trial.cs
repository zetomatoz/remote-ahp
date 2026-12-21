#:property PublishAot=false
#:property SelfContained=true
#:property RuntimeFrameworkVersion=$(RemoteAhpRuntimeVersion)
#:project ./Controller/Controller.csproj

using RemoteAHP.Trial;

if (args is not (["up"] or ["down", _] or ["evidence", _] or ["check"]))
{
    Console.WriteLine("From trial/: dotnet run --file trial.cs -- check | up | evidence RUN | down RUN");
    return 2;
}

return new SandboxTrial(args.ElementAtOrDefault(1)).Execute(args[0]);
