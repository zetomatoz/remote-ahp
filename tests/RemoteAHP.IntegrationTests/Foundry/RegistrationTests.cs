using RemoteAHP.Commands;
using RemoteAHP.IntegrationTests.Bridge;
using RemoteAHP.Models;
using RemoteAHP.Transport;

namespace RemoteAHP.IntegrationTests.Foundry;

[Timeout(30_000)]
public class RegistrationTests : AgentHostFixture
{
    [Test]
    [Arguments("/unsupported")]
    [Arguments("/bad-state")]
    [Arguments("/rpc-array")]
    [Arguments("/rpc-version")]
    [Arguments("/rpc-error")]
    [Arguments("/rpc-result")]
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

    [Test]
    public async Task ClosedSocketEndsPendingRequest(CancellationToken ct)
    {
        using var socket = await DirectServer.Parse(Address + "/model/closed", null).Open(null, ct);
        await Assert.That(() => new FoundryRegistration(socket).Register("example", ct)).Throws<EndOfStreamException>();
    }

    [Test]
    public async Task DuplicateModelsNeverBecomeReadyAndPollingCanBeCancelled(CancellationToken ct)
    {
        using var socket = await DirectServer.Parse(Address + "/model/duplicates", null).Open(null, ct);
        using var stop = CancellationTokenSource.CreateLinkedTokenSource(ct);
        var registering = new FoundryRegistration(socket).Register("example", stop.Token);
        try
        {
            await Model.Polled.Task.WaitAsync(ct);
            await Task.Delay(650, ct);
            await Assert.That(registering.IsCompleted).IsFalse();
            stop.Cancel();
            await Assert.That(() => registering).Throws<OperationCanceledException>();
        }
        finally { Model.Release.TrySetResult(); }
    }

    [Test]
    public async Task DelaysEndpointUntilModelIsReady(CancellationToken ct)
    {
        var dir = Directory.CreateTempSubdirectory("delayed-");
        try
        {
            var file = Path.Combine(dir.FullName, "endpoint.json");
            var command = ConnectCommand.Parse(["--host", "test.env.azurecontainerapps.io", "--ip", "10.0.0.1",
                "--foundry-account", "example", "--endpoint-file", file]);
            var model = DirectServer.Parse(Address + "/model/delayed", null);
            var running = BridgeHost.Run(command, token => model.Open(null, token));
            await Model.Polled.Task.WaitAsync(ct);
            await Assert.That(File.Exists(file)).IsFalse();
            Model.Release.TrySetResult();
            await Assert.That(await running.WaitAsync(ct)).IsEqualTo(1);
            await Assert.That(File.Exists(file)).IsTrue();
        }
        finally
        {
            Model.Release.TrySetResult();
            dir.Delete(true);
        }
    }
}
