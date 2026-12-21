using System.Net;
using System.Text;
using RemoteAHP.Sessions;

namespace RemoteAHP.UnitTests;

public class SessionResolverTests
{
    private const string Row = """
        {"sandbox_id":"aaaaaaaa-1111-4111-8111-111111111111","host":"fix--8080.env.eastus2.azurecontainerapps.io","ip":"10.203.1.4"}
        """;

    private static byte[] Map(string other) =>
        Encoding.UTF8.GetBytes("{\"fix\":" + Row + ",\"other\":" + other + "}");

    [Test]
    public async Task SelectsByAliasEvenWhenAddressesAreShared()
    {
        var map = Map(Row.Replace("fix--", "other--").Replace("aaaaaaaa", "bbbbbbbb"));
        var selected = SessionResolver.Resolve(map, "other");
        await Assert.That(selected.Host).IsEqualTo("other--8080.env.eastus2.azurecontainerapps.io");
        await Assert.That(selected.Ip).IsEqualTo(IPAddress.Parse("10.203.1.4"));
    }

    [Test]
    [Arguments("aaaaaaaa", "bbbbbbbb")] // Duplicate host
    [Arguments("fix--", "other--")] // Duplicate ID
    public async Task RejectsDuplicateInUnselectedEntry(string oldValue, string newValue)
    {
        var map = Map(Row.Replace(oldValue, newValue));
        await Assert.That(() => SessionResolver.Resolve(map, "fix")).Throws<InvalidDataException>();
    }

    [Test]
    [Arguments("10.203.1.4", "127.0.0.1")]
    [Arguments("azurecontainerapps.io", "example.org")]
    public async Task RejectsInvalidDestination(string oldValue, string newValue)
    {
        var map = Encoding.UTF8.GetBytes("{\"fix\":" + Row.Replace(oldValue, newValue) + "}");
        await Assert.That(() => SessionResolver.Resolve(map, "fix")).Throws<InvalidDataException>();
    }
}
