using System.Text.RegularExpressions;

namespace RemoteAHP.Authentication;

/// <summary>Supplies access tokens for one fixed audience. Clients cannot choose token scopes.</summary>
internal interface IAccessTokenProvider
{
    ValueTask<AccessToken> GetTokenAsync(CancellationToken cancellationToken);
}

/// <summary>Validated bearer. A plain class avoids including the secret in a record's ToString.</summary>
internal sealed class AccessToken
{
    /// <summary>Authorization header value without the bearer scheme. Never log it.</summary>
    public string Value { get; }

    /// <summary>Expiry reported by the credential provider.</summary>
    public DateTimeOffset ExpiresOn { get; }

    public AccessToken(string value, DateTimeOffset expiresOn)
    {
        if (expiresOn <= DateTimeOffset.UtcNow || !Regex.IsMatch(value, @"\A[-A-Za-z0-9._~+/]+=*\z"))
            throw new InvalidDataException("Invalid or expired ingress access token.");

        Value = value;
        ExpiresOn = expiresOn;
    }
}
