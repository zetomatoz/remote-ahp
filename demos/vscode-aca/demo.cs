#:property PublishAot=false
#:property SelfContained=true
#:property RuntimeFrameworkVersion=$(RemoteAhpRuntimeVersion)
#:project ../shared/aca/Controller/Controller.csproj

using RemoteAHP.Demo;

if (args is ["check" or "up"] or ["check" or "up", "--private-networking"])
    return new SandboxDemo(null, privateNetworking: args.Length == 2).Execute(args[0]);

if (args is ["evidence" or "down", var run] && run.Split('-') is ["public" or "private", var id])
    return new SandboxDemo(id, privateNetworking: run.StartsWith("private-", StringComparison.Ordinal)).Execute(args[0]);

Console.Error.WriteLine("From demos/vscode-aca/: dotnet run --file demo.cs -- check|up [--private-networking] | evidence RUN | down RUN");
return 2;
