using System.Collections.Concurrent;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.FileProviders;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Microsoft.SemanticKernel;
using Microsoft.SemanticKernel.ChatCompletion;
using NelChatbot.Rag;

namespace NelChatbot.Web;

/// Hosts the browser UI (wwwroot) and a small streaming chat API on top of the same kernel the console uses.
public static class WebChatHost
{
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web);

    public static async Task RunAsync(
        string[] args, Kernel kernel, ChatbotSettings settings, string systemPrompt, InMemoryVectorIndex index)
    {
        var webRoot = Path.Combine(AppContext.BaseDirectory, "wwwroot");
        var builder = WebApplication.CreateBuilder(new WebApplicationOptions
        {
            Args = args.Where(a => a is not ("--web" or "--no-browser")).ToArray(),
            ContentRootPath = AppContext.BaseDirectory,
            WebRootPath = webRoot,
        });
        builder.Logging.SetMinimumLevel(LogLevel.Warning);
        if (string.IsNullOrEmpty(builder.Configuration["urls"]) && string.IsNullOrEmpty(builder.Configuration["ASPNETCORE_URLS"]))
        {
            builder.WebHost.UseUrls("http://localhost:5080");
        }

        var app = builder.Build();
        var sessions = new ConcurrentDictionary<string, ChatSession>();
        var chat = kernel.GetRequiredService<IChatCompletionService>();

        app.UseDefaultFiles();
        app.UseStaticFiles(new StaticFileOptions { FileProvider = new PhysicalFileProvider(webRoot) });

        app.MapGet("/api/info", () => Results.Ok(new
        {
            assistant = "Nel",
            company = "Nelisiwe Bikes",
            model = settings.ChatModel,
            chunks = index.Count,
            sources = index.Sources,
        }));

        app.MapPost("/api/reset", (ResetRequest request) =>
        {
            if (!string.IsNullOrWhiteSpace(request.SessionId)) sessions.TryRemove(request.SessionId, out _);
            return Results.NoContent();
        });

        app.MapPost("/api/chat", async (ChatRequest request, HttpContext http) =>
        {
            var message = request.Message?.Trim();
            if (string.IsNullOrWhiteSpace(request.SessionId) || string.IsNullOrEmpty(message))
            {
                http.Response.StatusCode = StatusCodes.Status400BadRequest;
                return;
            }
            if (message.Length > 4000) message = message[..4000];

            var session = sessions.GetOrAdd(request.SessionId, _ => new ChatSession(systemPrompt));
            var ct = http.RequestAborted;

            http.Response.Headers.ContentType = "text/event-stream";
            http.Response.Headers.CacheControl = "no-cache";
            http.Response.Headers["X-Accel-Buffering"] = "no";

            var writeLock = new SemaphoreSlim(1, 1);
            async Task SendAsync(string evt, object data)
            {
                await writeLock.WaitAsync(ct);
                try
                {
                    await http.Response.WriteAsync($"event: {evt}\ndata: {JsonSerializer.Serialize(data, JsonOptions)}\n\n", ct);
                    await http.Response.Body.FlushAsync(ct);
                }
                finally { writeLock.Release(); }
            }

            // One conversation turn at a time per session.
            await session.Gate.WaitAsync(ct);
            var historyCountBefore = session.History.Count;
            try
            {
                session.History.AddUserMessage(message);

                // A per-request kernel clone lets this filter report tool calls to just this browser.
                var requestKernel = kernel.Clone();
                requestKernel.FunctionInvocationFilters.Add(new ToolEventFilter(
                    (plugin, function, arguments) => SendAsync("tool", new { plugin, function, arguments })));

                var reply = new StringBuilder();
                await foreach (var chunk in chat.GetStreamingChatMessageContentsAsync(
                                   session.History, settings.CreateChatExecutionSettings(), requestKernel, ct))
                {
                    if (string.IsNullOrEmpty(chunk.Content)) continue;
                    reply.Append(chunk.Content);
                    await SendAsync("token", new { text = chunk.Content });
                }

                session.History.AddAssistantMessage(reply.ToString());
                await SendAsync("done", new { });
            }
            catch (OperationCanceledException) when (ct.IsCancellationRequested)
            {
                // The user pressed stop or closed the tab: forget the unfinished turn.
                RollBack(session.History, historyCountBefore);
            }
            catch (Exception ex)
            {
                RollBack(session.History, historyCountBefore);
                ConsoleUi.WriteError($"Chat request failed: {ex.Message}");
                var friendly = ex is HttpOperationException
                    ? "The AI service couldn't complete that request. Please try again in a moment."
                    : "Something went wrong while answering. Please try again.";
                try { await SendAsync("error", new { message = friendly }); } catch { /* client gone */ }
            }
            finally
            {
                session.Gate.Release();
            }
        });

        app.Lifetime.ApplicationStarted.Register(() =>
        {
            Console.WriteLine();
            ConsoleUi.WriteColored("Nelisiwe Bikes web chat is running.", ConsoleColor.Green);
            foreach (var address in app.Urls)
            {
                ConsoleUi.WriteColored($"  Open {address} in your browser.", ConsoleColor.Cyan);
            }
            ConsoleUi.WriteDim("  This window is the server log: keep it open while you chat. Press Ctrl+C to stop.");

            var url = app.Urls.FirstOrDefault();
            if (url is not null && !args.Contains("--no-browser") && Environment.GetEnvironmentVariable("NELCHATBOT_NO_BROWSER") is null)
            {
                try
                {
                    System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(url) { UseShellExecute = true });
                }
                catch (Exception ex)
                {
                    ConsoleUi.WriteDim($"  (Couldn't open a browser automatically: {ex.Message})");
                }
            }
        });

        await app.RunAsync();
    }

    private static void RollBack(ChatHistory history, int count)
    {
        while (history.Count > count) history.RemoveAt(history.Count - 1);
    }

    private sealed class ChatSession(string systemPrompt)
    {
        public ChatHistory History { get; } = new(systemPrompt);
        public SemaphoreSlim Gate { get; } = new(1, 1);
    }

    private sealed record ChatRequest(string? SessionId, string? Message);

    private sealed record ResetRequest(string? SessionId);

    private sealed class ToolEventFilter(Func<string?, string, Dictionary<string, string?>, Task> onCall) : IFunctionInvocationFilter
    {
        public async Task OnFunctionInvocationAsync(FunctionInvocationContext context, Func<FunctionInvocationContext, Task> next)
        {
            var arguments = context.Arguments.ToDictionary(a => a.Key, a => a.Value?.ToString());
            await onCall(context.Function.PluginName, context.Function.Name, arguments);
            await next(context);
        }
    }
}
