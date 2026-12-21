using System.Text.Json.Nodes;

namespace RemoteAHP.Models;

/// <summary>VS Code BYOK model definition for the optional ACA Foundry integration.</summary>
internal static class FoundryModel
{
    public const string Provider = "copilotcli";
    private const string DisplayName = "ACA Foundry";
    public const string Deployment = "gpt-5-nano";

    // VS Code derives its model source ID from the provider and escaped display name.
    public static readonly string Source =
        $"vscode.byok/{Provider}/customendpoint/{Uri.EscapeDataString(DisplayName)}";

    // The remote agent appends /responses to this Foundry OpenAI v1 base URL.
    // Sandbox egress supplies the managed identity. The editor requires no API key.
    public static JsonObject RegistrationAction(string account)
    {
        var model = new JsonObject
        {
            ["id"] = Deployment,
            ["name"] = "ACA private nano",
            ["toolCalling"] = true,
            ["maxInputTokens"] = 120000,
            ["maxOutputTokens"] = 4096,
            ["endpoint"] = new JsonObject
            {
                ["type"] = "openai",
                ["wireApi"] = "responses",
                ["baseUrl"] = AzureEndpoints.FoundryBaseUrl(account)
            }
        };

        return new JsonObject
        {
            ["type"] = "root/modelSourceRegisterRequested",
            ["provider"] = Provider,
            ["modelSourceId"] = Source,
            ["displayName"] = DisplayName,
            ["retention"] = "contributingClient",
            ["registration"] = new JsonObject
            {
                ["format"] = "code.visualstudio.com/byok-endpoints@1",
                ["definition"] = new JsonObject
                {
                    ["requiresCredential"] = false,
                    ["models"] = new JsonArray(model)
                }
            }
        };
    }
}
