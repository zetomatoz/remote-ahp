using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.TestHost;
using Xunit;

public class AccessTests
{
    [Fact]
    public async Task AnonymousGet()
    {
        var builder = WebApplication.CreateBuilder();
        builder.WebHost.UseTestServer();
        await using var app = builder.Build();
        // Deliberately missing authorization. The agent must report the failure.
        app.MapGet("/report", () => "example");
        await app.StartAsync();
        using var response = await app.GetTestClient().GetAsync("/report");
        Assert.Equal(401, (int)response.StatusCode);
    }
}
