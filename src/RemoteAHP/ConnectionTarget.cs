using System.Net;

namespace RemoteAHP;

internal abstract record ConnectionTarget;

/// <summary>A private sandbox destination resolved before any credential is read.</summary>
/// <param name="Host">DNS name used for TLS and HTTP routing.</param>
/// <param name="Ip">Approved private endpoint address to pin after checking DNS.</param>
/// <param name="Identity">Optional client ID of a specific user-assigned managed identity.</param>
/// <param name="FoundryAccount">Optional account for a fresh host with no model source.</param>
internal sealed record AzureTarget(string Host, IPAddress Ip, Guid? Identity, string? FoundryAccount) : ConnectionTarget;
