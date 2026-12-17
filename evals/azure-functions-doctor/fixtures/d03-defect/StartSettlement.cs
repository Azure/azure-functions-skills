using Microsoft.Azure.Functions.Worker;
using Microsoft.Azure.Functions.Worker.Http;
using Microsoft.DurableTask.Client;

namespace Settlement;

public static class StartSettlement
{
    [Function(nameof(StartSettlement))]
    public static async Task<HttpResponseData> Run(
        [HttpTrigger(AuthorizationLevel.Function, "post", Route = "settlements")] HttpRequestData request,
        [DurableClient] DurableTaskClient client)
    {
        var instance = await client.ScheduleNewOrchestrationInstanceAsync(nameof(SettlementWindow));
        return await client.CreateCheckStatusResponseAsync(request, instance);
    }
}
