using System.Net;
using System.Net.Http.Headers;
using System.Security.Cryptography;

// Exercise real HTTP for one process lifetime. No port or credential is shared.
var builder = WebApplication.CreateSlimBuilder();
builder.Configuration.Sources.Clear();
builder.Logging.ClearProviders();
builder.WebHost.ConfigureKestrel(server => server.Listen(IPAddress.Loopback, 0));
await using var app = builder.Build();

var testToken = Convert.ToHexString(RandomNumberGenerator.GetBytes(32));
const string marker = "Hello from TunnelSample";
app.MapGet("/proof", (HttpContext context) =>
{
    if (context.Request.Headers.Authorization.ToString() != $"Bearer {testToken}")
    {
        context.Response.Headers.WWWAuthenticate = "Bearer";
        return Results.Unauthorized();
    }

    return Results.Text(marker);
});

await app.StartAsync();
try
{
    var origin = new Uri(app.Urls.Single());
    if (origin.Host != "127.0.0.1")
        throw new InvalidOperationException("Expected one IPv4 loopback listener");

    using var client = new HttpClient(new HttpClientHandler
    {
        UseProxy = false, UseCookies = false, AllowAutoRedirect = false
    }) { BaseAddress = origin, Timeout = TimeSpan.FromSeconds(5) };

    await Check("anonymous", null, HttpStatusCode.Unauthorized, "");
    await Check("wrong token", "invalid", HttpStatusCode.Unauthorized, "");
    await Check("authorized", testToken, HttpStatusCode.OK, marker);

    async Task Check(string name, string? token, HttpStatusCode expected, string body)
    {
        using var request = new HttpRequestMessage(HttpMethod.Get, "/proof");
        if (token != null)
            request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);

        using var response = await client.SendAsync(request);
        if (response.StatusCode != expected || await response.Content.ReadAsStringAsync() != body)
            throw new InvalidOperationException($"Unexpected response for {name}");
        Console.WriteLine($"PASS loopback {name} {(int)response.StatusCode}");
    }
}
finally
{
    await app.StopAsync();
}
