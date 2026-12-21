using System.Text.RegularExpressions;

namespace RemoteAHP.Authentication;

/// <summary>Read one bounded secret from a pipe. Never accept credentials in arguments.</summary>
internal static class CredentialInput
{
    private const int MaxHostToken = 1024;
    private const int MaxDirectCredential = 16 * 1024;

    /// <summary>ACA host keys use URL-safe characters and a minimum length of 16.</summary>
    public static Task<string> ReadHostToken() =>
        Read(MaxHostToken, @"\A[A-Za-z0-9._~-]{16,}\z");

    /// <summary>Other hosts may require opaque tokens with characters that need URL encoding.</summary>
    public static Task<string> ReadDirectCredential() =>
        Read(MaxDirectCredential, @"\A[!-~]+\z");

    private static async Task<string> Read(int maximum, string pattern)
    {
        if (!Console.IsInputRedirected)
            throw new InvalidOperationException("A redirected credential is required.");

        // Allow a trailing CRLF plus one extra character to detect overlong input.
        var input = new char[maximum + 3];
        var length = await Console.In.ReadBlockAsync(input, 0, input.Length);
        var value = new string(input, 0, length);
        if (value.EndsWith('\n'))
            value = value[..^1];
        if (value.EndsWith('\r'))
            value = value[..^1];

        if (value.Length > maximum || !Regex.IsMatch(value, pattern))
            throw new InvalidDataException("Invalid credential.");

        return value;
    }
}
