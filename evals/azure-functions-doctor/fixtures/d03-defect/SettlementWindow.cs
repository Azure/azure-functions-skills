using Microsoft.Azure.Functions.Worker;
using Microsoft.DurableTask;

namespace Settlement;

public static class SettlementWindow
{
    [Function(nameof(SettlementWindow))]
    public static async Task<DateTime> Run([OrchestrationTrigger] TaskOrchestrationContext context)
    {
        var openedAt = DateTime.UtcNow;
        await Task.Delay(TimeSpan.FromMinutes(5));
        return openedAt;
    }
}
