using System.Net;
using Microsoft.Extensions.Configuration;

namespace CatalogGateway;

public sealed class CatalogClient(IConfiguration settings)
{
    public async Task<string?> GetAsync(string sku, CancellationToken cancellationToken)
    {
        using var client = new HttpClient { BaseAddress = new Uri(settings["CatalogBaseUrl"]!) };
        using var response = await client.GetAsync(
            $"products/{Uri.EscapeDataString(sku)}", cancellationToken);
        if (response.StatusCode == HttpStatusCode.NotFound)
            return null;
        response.EnsureSuccessStatusCode();
        return await response.Content.ReadAsStringAsync(cancellationToken);
    }
}
