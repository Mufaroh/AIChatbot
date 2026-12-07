# NellieAIChatbot

A customer-support chatbot built with **.NET 8**, **Microsoft Semantic Kernel** and **OpenAI**.
It answers questions about a fictional e-bike retailer, Nelisiwe Bikes, using retrieval-augmented
generation (RAG) over local documents, and includes an evaluation harness for measuring answer quality.

## Features

- **Streaming chat** with multi-turn conversation history
- **RAG**: markdown documents are chunked, embedded with OpenAI embeddings, and searched by cosine similarity
- **Function calling**: the model decides when to call Semantic Kernel plugins ('Knowledge.search', 'DateTime.today', 'DateTime.days_between')
- **Prompt engineering**: the system prompt uses role, grounding rules, output-format constraints and a few-shot example ('Prompts/SystemPrompt.txt') 
- **Filters**: a function-invocation filter logs each tool call so the orchestration is visible
- **Evaluation**: '--eval' runs a question set and scores each answer 1-5 with an LLM judge
- **Web UI** (default): serves a browser chat (streaming answers, live tool-call chips, source citations, light/dark themes, mobile layout)

## Running

Set your OpenAI key once (from the `NelChatbot` folder):

```
dotnet user-secrets set "OpenAI:ApiKey" "sk-..."
```

Then pick a mode:

| Command | What it does |
|---|---|
| `dotnet run` | Web UI at http://localhost:5080 (opens your browser) |
| `dotnet run -- --console` | Console chat |
| `dotnet run -- --eval` | Evaluation run with LLM-judge scores |

In Visual Studio, choose the **Web UI**, **Console** or **Evaluation** launch profile.
To use a different port: `dotnet run -- --urls http://localhost:5199` (add `--no-browser` to skip opening a tab).

### Web UI architecture

- `Web/WebChatHost.cs`: ASP.NET Core minimal API on the same kernel, plugins and RAG index as the console.
  - `POST /api/chat` streams Server-Sent Events: `tool` (a plugin call), `token` (answer text), `done` or `error`.
  - `POST /api/reset` clears a conversation; `GET /api/info` returns the model and indexed documents.
  - Each browser tab has its own in-memory session. A stopped or failed turn is removed from history.
- `wwwroot/`: plain HTML, CSS and JavaScript with no build step.
