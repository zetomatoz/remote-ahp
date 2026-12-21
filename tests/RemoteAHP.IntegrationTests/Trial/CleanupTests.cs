using RemoteAHP.Trial;

namespace RemoteAHP.IntegrationTests.Trial;

public class CleanupTests
{
    [Test]
    [Arguments("client")]
    [Arguments("sandbox")]
    [Arguments("deployment")]
    public async Task ForeignMarkerProtectsResourceAndKeepsKeyForRetry(string foreign)
    {
        using var cloud = new TrialCloud { Foreign = foreign };
        cloud.Provision();
        await Assert.That(cloud.Controller().Execute("down")).IsEqualTo(1);
        await Assert.That(cloud.Deleted).IsEquivalentTo(new[] { "client", "sandbox", "deployment" }.Except([foreign]));
        await Assert.That(File.Exists(cloud.Key)).IsTrue();
        cloud.Foreign = null;
        await Assert.That(cloud.Controller().Execute("down")).IsEqualTo(0);
        await Assert.That(File.Exists(cloud.Key)).IsFalse();
        await Assert.That(cloud.Controller().Execute("down")).IsEqualTo(0);
        await Assert.That(cloud.Deleted.Count).IsEqualTo(3);
    }

    [Test]
    public async Task FailedDeleteDoesNotBlockOtherResources()
    {
        using var cloud = new TrialCloud { Failure = "delete-client" };
        cloud.Provision();
        await Assert.That(cloud.Controller().Execute("down")).IsEqualTo(1);
        await Assert.That(cloud.Deleted).IsEquivalentTo(new[] { "sandbox", "deployment" });
        await Assert.That(File.Exists(cloud.Key)).IsTrue();
    }

    [Test]
    [Arguments("apply")]
    [Arguments("timeout")]
    [Arguments("setup-error")]
    [Arguments("dns")]
    public async Task PartialProvisioningRollsBack(string failure)
    {
        if (OperatingSystem.IsWindows()) Skip.Test("Trial provisioning requires Unix.");
        using var cloud = new TrialCloud { Failure = failure };
        await Assert.That(cloud.Controller().Execute("up")).IsEqualTo(1);
        await Assert.That(cloud.Deleted).IsEquivalentTo(new[] { "sandbox" });
        await Assert.That(File.Exists(cloud.Key)).IsFalse();
        if (failure == "timeout") await Assert.That(cloud.Polls).IsEqualTo(75);
    }

    [Test]
    public async Task ChangedSandboxIdAfterApplyPreventsDeletion()
    {
        if (OperatingSystem.IsWindows()) Skip.Test("Trial provisioning requires Unix.");
        using var cloud = new TrialCloud { Failure = "changed-id" };
        await Assert.That(cloud.Controller().Execute("up")).IsEqualTo(1);
        await Assert.That(cloud.Deleted.Count).IsEqualTo(0);
        await Assert.That(File.Exists(cloud.Key)).IsTrue();
    }
}
