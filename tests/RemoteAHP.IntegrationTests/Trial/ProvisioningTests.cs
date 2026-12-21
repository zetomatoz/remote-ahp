using System.Text.Json.Nodes;

namespace RemoteAHP.IntegrationTests.Trial;

public class ProvisioningTests
{
    [Test]
    [Arguments("subscription")]
    [Arguments("public")]
    [Arguments("identity")]
    [Arguments("endpoint")]
    public async Task PreflightRejectsUntrustedFoundation(string failure)
    {
        using var cloud = new TrialCloud { Failure = failure };
        await Assert.That(cloud.Controller().Execute("check")).IsEqualTo(1);
        await Assert.That(Directory.Exists(cloud.DirectoryPath)).IsFalse();
        await Assert.That(cloud.Deleted.Count).IsEqualTo(0);
    }

    [Test]
    [Arguments("anonymous")]
    [Arguments("principal")]
    [Arguments("domain")]
    [Arguments("public-relay")]
    public async Task UnsafeEffectivePolicyPreventsPublishingSession(string failure)
    {
        if (OperatingSystem.IsWindows()) Skip.Test("Trial provisioning requires Unix.");
        using var cloud = new TrialCloud { Failure = failure };
        await Assert.That(cloud.Controller().Execute("up")).IsEqualTo(1);
        await Assert.That(File.Exists(Path.Combine(cloud.DirectoryPath, "sessions.json"))).IsFalse();
        await Assert.That(cloud.Deleted.Count).IsEqualTo(failure == "public-relay" ? 3 : 1);
        await Assert.That(cloud.Staged.Count).IsEqualTo(7);
    }

    [Test]
    public async Task PublishesPrivateSessionOnlyAfterRestrictedInferencePolicy()
    {
        if (OperatingSystem.IsWindows()) Skip.Test("Trial provisioning requires Unix.");
        using var cloud = new TrialCloud();
        await Assert.That(cloud.Controller().Execute("check")).IsEqualTo(0);
        await Assert.That(cloud.Controller().Execute("up")).IsEqualTo(0);
        await Assert.That(cloud.Staged.Select(path => Path.GetFileName(path)!)).IsEquivalentTo(new[]
        {
            "stage-code.sh", "host.key", "setup.sh", "start.sh", "Directory.Packages.props", "AccessTests.cs", "Sample.csproj"
        });
        var policy = JsonNode.Parse(File.ReadAllText(Path.Combine(cloud.DirectoryPath, "policy.json")))!;
        await Assert.That(policy["defaultAction"]!.ToString()).IsEqualTo("Deny");
        var rule = policy["rules"]!.AsArray().Single()!;
        await Assert.That(rule["match"]!["methods"]!.AsArray().Single()!.ToString()).IsEqualTo("POST");
        await Assert.That(rule["match"]!["host"]!.ToString()).IsEqualTo("offline.services.ai.azure.com");
        await Assert.That(rule["match"]!["path"]!.ToString()).IsEqualTo("/openai/v1/responses");
        var headers = rule["action"]!["headers"]!.AsArray();
        await Assert.That(headers[0]!["name"]!.ToString()).IsEqualTo("api-key");
        await Assert.That(headers[0]!["operation"]!.ToString()).IsEqualTo("Remove");
        await Assert.That(headers[1]!["name"]!.ToString()).IsEqualTo("Authorization");
        var identity = headers[1]!["valueRef"]!["managedIdentityRef"]!;
        await Assert.That(identity["identityResourceId"]!.ToString()).IsEqualTo("identity");
        await Assert.That(identity["resource"]!.ToString()).IsEqualTo("https://cognitiveservices.azure.com");
        var map = JsonNode.Parse(File.ReadAllText(Path.Combine(cloud.DirectoryPath, "sessions.json")))!;
        await Assert.That(map["trial"]!["ip"]!.ToString()).IsEqualTo("10.203.0.4");
        await Assert.That(File.ReadAllText(Path.Combine(cloud.DirectoryPath, "relay.id"))).IsEqualTo("relay-id");
        await Assert.That(cloud.Controller().Execute("evidence")).IsEqualTo(0);
        await Assert.That(cloud.Controller().Execute("down")).IsEqualTo(0);
    }
}
