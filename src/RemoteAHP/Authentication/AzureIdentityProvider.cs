using Azure.Core;
using Azure.Identity;

namespace RemoteAHP.Authentication;

/// <summary>Adapts Azure Identity to the ACA sandbox port's Entra authentication policy.</summary>
/// <param name="credential">Reusable SDK credential, optionally pinned to one managed identity.</param>
internal sealed class AzureIdentityProvider(TokenCredential credential) : IAccessTokenProvider
{
    private static readonly TokenRequestContext Ingress = new([AzureEndpoints.SandboxIngressScope]);

    /// <summary>Resolve workstation credentials only after the caller selects an ACA session.</summary>
    public static AzureIdentityProvider Create(Guid? managedIdentity)
    {
        var selection = Environment.GetEnvironmentVariable(DefaultAzureCredential.DefaultEnvironmentVariableName);
        if (managedIdentity is not Guid id)
        {
#if !AZURE_BROKER
            if (string.Equals(selection, "BrokerCredential", StringComparison.OrdinalIgnoreCase) ||
                string.Equals(selection, "VisualStudioCodeCredential", StringComparison.OrdinalIgnoreCase))
                throw new NotSupportedException("This credential requires the broker build.");
#endif
            return new(new DefaultAzureCredential());
        }

        // Never fall back to a developer account when an identity is explicitly pinned.
        if (!string.IsNullOrEmpty(selection) &&
            !selection.Equals("prod", StringComparison.OrdinalIgnoreCase) &&
            !selection.Equals(nameof(ManagedIdentityCredential), StringComparison.OrdinalIgnoreCase))
            throw new ArgumentException("Conflicting Azure credential selection.");

        return new(new ManagedIdentityCredential(ManagedIdentityId.FromUserAssignedClientId(id.ToString("D"))));
    }

    public async ValueTask<AccessToken> GetTokenAsync(CancellationToken cancellationToken)
    {
        // Reuse the credential and let the SDK refresh its cache on each new handshake.
        var token = await credential.GetTokenAsync(Ingress, cancellationToken);
        return new AccessToken(token.Token, token.ExpiresOn);
    }
}
