using Microsoft.Azure.Functions.Worker;
using Microsoft.DurableTask;

namespace Settlement;

public static class SettlementWindow
{
    [Function(nameof(SettlementWindow))]
    public static async Task<DateTime> Run([OrchestrationTrigger] TaskOrchestrationContext context)
    {
        var openedAt = context.CurrentUtcDateTime;
        await context.CreateTimer(openedAt.AddMinutes(5), CancellationToken.None);
        return openedAt;
    }
}
