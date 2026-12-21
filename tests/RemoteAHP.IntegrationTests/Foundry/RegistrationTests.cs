using RemoteAHP.Commands;
using RemoteAHP.IntegrationTests.Bridge;
using RemoteAHP.Models;
using RemoteAHP.Transport;

namespace RemoteAHP.IntegrationTests.Foundry;

[Timeout(30_000)]
public class RegistrationTests : AgentHostFixture
{
    [Test]
    [Arguments("/busy")]
    [Arguments("/malformed")]
    [Arguments("/bad-snapshot")]
    public async Task RejectsInvalidHostState(string path, CancellationToken ct)
    {
        var target = DirectServer.Parse(Address + "/model" + path, null);
        using var socket = await target.Open(null, ct);
        var registration = new FoundryRegistration(socket);
        await Assert.That(() => registration.Register("example", ct)).Throws<InvalidDataException>();
    }

    [Test]
    public async Task RegistersWhenOptionalSourcesAreAbsent(CancellationToken ct)
    {
        var fresh = DirectServer.Parse(Address + "/model/omitted", null);
        using var socket = await fresh.Open(null, ct);
        await new FoundryRegistration(socket).Register("example", ct);
    }

    [Test]
    public async Task StopsAfterLosingContributingConnection(CancellationToken ct)
    {
        var dir = Directory.CreateTempSubdirectory("registration-");
        try
        {
            var endpoint = Path.Combine(dir.FullName, "endpoint.json");
            var command = ConnectCommand.Parse(["--host", "test.env.azurecontainerapps.io", "--ip", "10.0.0.1",
                "--foundry-account", "example", "--endpoint-file", endpoint]);
            var model = DirectServer.Parse(Address + "/model", null);
            var exit = await BridgeHost.Run(command, token => model.Open(null, token)).WaitAsync(ct);
            if (exit != 1 || !File.Exists(endpoint))
                throw new InvalidOperationException("Expected registration loss after endpoint publication.");
        }
        finally
        {
            dir.Delete(true);
        }
    }
}
