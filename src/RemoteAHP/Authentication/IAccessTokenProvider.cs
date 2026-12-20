using System.Text.RegularExpressions;

namespace RemoteAHP.Authentication;

// An implementation is bound to one trusted audience at construction time.
// Session files and editor messages never select the issuer or scopes.
internal interface IAccessTokenProvider
{
    ValueTask<AccessToken> GetTokenAsync(CancellationToken cancellationToken);
}

internal sealed class AccessToken
{
    public string Value { get; }
    public DateTimeOffset ExpiresOn { get; }

    public AccessToken(string value, DateTimeOffset expiresOn)
    {
        if (expiresOn <= DateTimeOffset.UtcNow || !Regex.IsMatch(value, @"\A[-A-Za-z0-9._~+/]+=*\z"))
            throw new InvalidDataException("Invalid or expired ingress access token.");
        Value = value;
        ExpiresOn = expiresOn;
    }
}
