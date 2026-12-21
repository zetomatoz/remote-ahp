using RemoteAHP.Authentication;

namespace RemoteAHP.UnitTests;

public class CredentialTests
{
    [Test]
    public async Task RequestsFreshIngressCredentialsWithoutPrintingTokens(CancellationToken ct)
    {
        var fake = new TestCredential();
        var provider = new AzureIdentityProvider(fake);
        for (int i = 1; i <= 2; i++)
        {
            var token = await provider.GetTokenAsync(ct);
            await Assert.That(token.Value).IsEqualTo($"credential-{i}");
            await Assert.That(token.ExpiresOn).IsEqualTo(fake.ExpiresOn);
            await Assert.That(token.ToString()!).DoesNotContain(token.Value);
        }
    }

    [Test]
    public async Task ForwardsCancellation()
    {
        var provider = new AzureIdentityProvider(new TestCredential());
        var cancelled = new CancellationToken(canceled: true);
        await Assert.That(() => provider.GetTokenAsync(cancelled).AsTask()).Throws<OperationCanceledException>();
    }

    [Test]
    [Arguments("")]
    [Arguments("bad bearer")]
    [Arguments("bad\r\nheader")]
    public async Task RejectsMalformedToken(string value)
    {
        await Assert.That(() => new AccessToken(value, DateTimeOffset.UtcNow.AddMinutes(5))).Throws<InvalidDataException>();
    }

    [Test]
    public async Task RejectsExpiredToken()
    {
        await Assert.That(() => new AccessToken("expired", DateTimeOffset.UnixEpoch)).Throws<InvalidDataException>();
    }

    sealed class TestCredential : Azure.Core.TokenCredential
    {
        int calls;
        public DateTimeOffset ExpiresOn { get; } = DateTimeOffset.UtcNow.AddMinutes(5);

        public override ValueTask<Azure.Core.AccessToken> GetTokenAsync(
            Azure.Core.TokenRequestContext context, CancellationToken cancellationToken)
        {
            cancellationToken.ThrowIfCancellationRequested();
            if (context.Scopes is not ["https://auth.adcproxy.io/.default"])
                throw new InvalidOperationException("Changed the expected ACA ingress audience.");

            return ValueTask.FromResult(new Azure.Core.AccessToken($"credential-{++calls}", ExpiresOn));
        }

        public override Azure.Core.AccessToken GetToken(Azure.Core.TokenRequestContext context, CancellationToken cancellationToken)
            => throw new NotSupportedException();
    }
}
