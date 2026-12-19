using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Azure.WebJobs;
using Microsoft.Azure.WebJobs.Extensions.Http;

namespace OrderDirectory;

public interface IOrderRepository
{
    int RetentionDays { get; }
}

public sealed class OrderRepository : IOrderRepository
{
    public int RetentionDays =>
        int.Parse(Environment.GetEnvironmentVariable("OrderRetentionDays") ?? "90");
}

public sealed class OrderWindow(IOrderRepository orders)
{
    [FunctionName("OrderWindow")]
    public IActionResult Run(
        [HttpTrigger(AuthorizationLevel.Function, "get", Route = "orders/window")] HttpRequest request)
        => new OkObjectResult(new { orders.RetentionDays });
}
