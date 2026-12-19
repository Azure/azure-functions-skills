using Azure.AI.OpenAI;
using Azure.Identity;
using Microsoft.Azure.Functions.Worker;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;

new HostBuilder()
    .ConfigureFunctionsWorkerDefaults()
    .ConfigureServices((context, services) =>
    {
        services.AddSingleton(_ => new AzureOpenAIClient(
            new Uri(context.Configuration["AzureOpenAI:endpoint"]
                ?? throw new InvalidOperationException("Set AzureOpenAI__endpoint.")),
            new DefaultAzureCredential()));
    })
    .Build()
    .Run();
