using System.Net;
using System.Text;
using Azure.AI.OpenAI;
using Microsoft.Azure.Functions.Worker;
using Microsoft.Azure.Functions.Worker.Http;
using Microsoft.Extensions.Configuration;
using OpenAI.Chat;

public sealed class PackingAdvice(AzureOpenAIClient client, IConfiguration config)
{
    [Function(nameof(PackingAdvice))]
    public async Task<HttpResponseData> Run(
        [HttpTrigger(AuthorizationLevel.Function, "get", Route = "packing/{category}")] HttpRequestData req,
        string category,
        CancellationToken cancellationToken)
    {
        var model = config["CHAT_MODEL_DEPLOYMENT_NAME"]
            ?? throw new InvalidOperationException("Set CHAT_MODEL_DEPLOYMENT_NAME.");
        var completion = await client.GetChatClient(model).CompleteChatAsync(
            new ChatMessage[] { new UserChatMessage($"Give one short packing tip for this product category: {category}") },
            cancellationToken: cancellationToken);
        var response = req.CreateResponse(HttpStatusCode.OK);
        response.Headers.Add("Content-Type", "text/plain; charset=utf-8");
        await response.Body.WriteAsync(Encoding.UTF8.GetBytes(completion.Value.Content[0].Text), cancellationToken);
        return response;
    }
}
