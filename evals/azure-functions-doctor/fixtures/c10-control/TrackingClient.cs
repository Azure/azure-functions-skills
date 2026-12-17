namespace ShippingGateway;

public sealed class TrackingClient(HttpClient client)
{
    public Task<string> Lookup(string trackingNumber, CancellationToken cancellationToken)
        => client.GetStringAsync($"tracking/{Uri.EscapeDataString(trackingNumber)}", cancellationToken);
}
