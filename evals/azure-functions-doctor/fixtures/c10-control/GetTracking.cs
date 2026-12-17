using System.Net;
using Microsoft.Azure.Functions.Worker;
using Microsoft.Azure.Functions.Worker.Http;

namespace ShippingGateway;

public sealed class GetTracking(TrackingClient tracking)
{
    [Function("GetTracking")]
    public async Task<HttpResponseData> Run(
        [HttpTrigger(AuthorizationLevel.Function, "get", Route = "tracking/{number}")] HttpRequestData request,
        string number, CancellationToken cancellationToken)
    {
        var shipment = await tracking.Lookup(number, cancellationToken);
        var response = request.CreateResponse(HttpStatusCode.OK);
        await response.WriteStringAsync(shipment, cancellationToken);
        return response;
    }
}
