using RemoteAHP.Authentication;

namespace RemoteAHP.Checks;

internal static class CredentialChecks
{
    public static async Task Run()
    {
        var fake = new TestCredential();
        IAccessTokenProvider tokens = new AzureIdentityProvider(fake);
        using var source = new CancellationTokenSource();

        for (int i = 1; i <= 2; i++)
        {
            var token = await tokens.GetTokenAsync(source.Token);
            if (token.Value != $"credential-{i}" || token.ExpiresOn != fake.ExpiresOn ||
                token.ToString()!.Contains(token.Value))
                throw new InvalidOperationException("Unexpected or exposed ingress credential.");
        }

        source.Cancel();
        try
        {
            await tokens.GetTokenAsync(source.Token);
            throw new InvalidOperationException("Cancellation was ignored.");
        }
        catch (OperationCanceledException) { }

        foreach (var invalid in new[] { "", "bad bearer", "bad\r\nheader" })
            Reject(invalid, fake.ExpiresOn);

        Reject("expired", DateTimeOffset.UnixEpoch);
    }

    private static void Reject(string value, DateTimeOffset expiry)
    {
        try
        {
            _ = new AccessToken(value, expiry);
            throw new InvalidOperationException("Accepted an invalid access token.");
        }
        catch (InvalidDataException) { }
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
