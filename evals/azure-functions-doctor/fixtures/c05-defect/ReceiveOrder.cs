using Microsoft.Azure.Functions.Worker;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Logging;

namespace OrderIntake;

public sealed class ReceiveOrder(IConfiguration settings, ILogger<ReceiveOrder> logger)
{
    [Function("ReceiveOrder")]
    public void Run([ServiceBusTrigger("orders", Connection = "OrdersBus")] string orderId)
        => logger.LogInformation("Received order {OrderId} for {Warehouse}",
            orderId, settings["Warehouse"]);
}
