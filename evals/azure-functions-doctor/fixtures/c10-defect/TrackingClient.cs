namespace ShippingGateway;

public sealed class TrackingClient(HttpClient client)
{
    public string Lookup(string trackingNumber, CancellationToken cancellationToken)
        => client.GetStringAsync($"tracking/{Uri.EscapeDataString(trackingNumber)}", cancellationToken).GetAwaiter().GetResult();
}
