namespace RemoteAHP.Demo;

/// <summary>Endpoints and API versions for the dedicated East US 2 demo foundation.</summary>
internal static class DemoAzure
{
    public const string Region = "eastus2";
    public const string ResourceApi = "2026-07-01";
    public const string PrivateEndpoint = "acawss-pe";
    public const string PublicDomain = Region + ".adcproxy.io";
    public const string SandboxDomain = "." + Region + ".azurecontainerapps.io";

    // The ACA control plane manages port permissions. Its audience differs from the
    // Entra resource used when the workstation actually connects to a published port.
    public const string ManagementUrl = "https://management." + Region + ".azuredevcompute.io";
    public const string ManagementAudience = "https://dynamicsessions.io";
    public const string PortApi = "?api-version=2026-09-01-preview";
    public const int AgentPort = 8080;

    // The egress rule injects a workload bearer only for this Foundry inference route.
    public const string ModelAudience = "https://cognitiveservices.azure.com";
    public const string FoundrySuffix = ".services.ai.azure.com";
    public const string ResponsesPath = "/openai/v1/responses";
}
