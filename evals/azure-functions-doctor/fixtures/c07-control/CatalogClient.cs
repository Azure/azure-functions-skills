using System.Net;

namespace CatalogGateway;

public sealed class CatalogClient(HttpClient client)
{
    public async Task<string?> GetAsync(string sku, CancellationToken cancellationToken)
    {
        using var response = await client.GetAsync(
            $"products/{Uri.EscapeDataString(sku)}", cancellationToken);
        if (response.StatusCode == HttpStatusCode.NotFound)
            return null;
        response.EnsureSuccessStatusCode();
        return await response.Content.ReadAsStringAsync(cancellationToken);
    }
}
