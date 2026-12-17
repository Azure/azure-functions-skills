using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;

await new HostBuilder()
    .ConfigureFunctionsWorkerDefaults()
    .ConfigureServices(services =>
    {
        services.AddHttpClient<CatalogGateway.CatalogClient>((provider, client) =>
        {
            var settings = provider.GetRequiredService<IConfiguration>();
            client.BaseAddress = new Uri(settings["CatalogBaseUrl"]!);
        });
    })
    .Build()
    .RunAsync();
