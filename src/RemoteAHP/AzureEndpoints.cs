namespace RemoteAHP;

/// <summary>
/// Fixed Azure resource identifiers for the private ACA route. No session map or
/// client message can redirect a credential to another audience or API.
/// </summary>
internal static class AzureEndpoints
{
    // ACA's Entra-protected ingress expects this resource audience. The SDK asks
    // Entra for its default scope. No WebSocket traffic goes to this identifier.
    // https://sandboxes.azure.com/docs/sandboxes/sandbox/ingress-auth
    public const string SandboxIngressScope = "https://auth.adcproxy.io/.default";

    // Only validated ACA names can receive the ingress bearer. Keep the hostname in
    // the URL for TLS and pin the TCP connection separately to the private endpoint.
    public const string SandboxDomain = "azurecontainerapps.io";
    public const int SandboxPort = 443;
    public static Uri SandboxUrl(string host) => new($"wss://{host}/");

    // The remote Copilot agent calls the Responses API through the sandbox egress
    // policy. This URL is a model endpoint, independent of the ingress audience.
    // https://learn.microsoft.com/azure/foundry/openai/how-to/responses
    public static string FoundryBaseUrl(string account) => $"https://{account}.services.ai.azure.com/openai/v1";
}
