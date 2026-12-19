using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Hosting;

await new HostBuilder()
    .ConfigureFunctionsWorkerDefaults()
    .ConfigureAppConfiguration(config => config.AddJsonFile("appsettings.json"))
    .Build()
    .RunAsync();
