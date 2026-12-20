# Features

## Planning and implementation

- **Four roles** – Separate model calls for planning, plan review, implementation and code review. Authors and reviewers can swap within each pair on the next step.
- **Independent review** – Reviewers return evidenced findings to the author. A confirmed plan can start implementation automatically.
- **Consultation and decisions** – Chat with selected roles, saved clarifications and approval for open decisions.
- **Resume** – Stop and resume saved steps. On provider limits, the four-role workflow can use the available counterpart while keeping the independent review pending.
- **Error recovery** – For supported technical failures, the classic workflow offers “Beheben und fortsetzen”. After approval, Codex diagnoses, repairs and tests. The original step resumes after confirmed repair. The four-role pilot does not yet support this repair button.

## Models and tools

- **Per-role model selection** – ChatGPT, Claude, Codex and Claude Code with separate model and reasoning settings.
- **Custom models** – Configure compatible API endpoints and local model servers with a manual model ID, or query the server for available IDs. The direct API integration supports function calling for project files without shell access.
- **CLI subscriptions** – Codex CLI and Claude Code use separately configured sign-ins. Model availability depends on the account.
- **Browser and DevTools** – Chrome DevTools MCP uses an isolated browser profile for pages, console and network inspection. Implementation roles can also interact with pages and measure performance.
- **Testing** – Docker test requests and results can be passed to subsequent roles. Matching source states allow reuse of existing evidence.

## Workbench and operation

- **Orbital view** – Planets and activity rings show roles and work phases. Chat and live work appear separately.
- **Local persistence** – Tasks, reports, decisions, settings and logs are retained locally. Agents can write notes in the selected project.
- **Desktop and demo** – Desktop app for macOS, Windows and Linux. The [offline demo](../Demo.html) simulates the workflow without sign-in.

Permissions depend on the role and integration. Live calls can send project content to model providers and consume quota or API budget. Writing roles can change files. See the [README](../README.md) for setup and safety.
