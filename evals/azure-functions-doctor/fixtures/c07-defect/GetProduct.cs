using System.Net;
using Microsoft.Azure.Functions.Worker;
using Microsoft.Azure.Functions.Worker.Http;

namespace CatalogGateway;

public sealed class GetProduct(CatalogClient catalog)
{
    [Function("GetProduct")]
    public async Task<HttpResponseData> Run(
        [HttpTrigger(AuthorizationLevel.Function, "get", Route = "products/{sku}")] HttpRequestData request,
        string sku, CancellationToken cancellationToken)
    {
        var product = await catalog.GetAsync(sku, cancellationToken);
        var response = request.CreateResponse(product is null ? HttpStatusCode.NotFound : HttpStatusCode.OK);
        if (product is not null)
            await response.WriteStringAsync(product, cancellationToken);
        return response;
    }
}
