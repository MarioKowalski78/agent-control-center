# Agent Control Center

[Feature list](docs/features.md)

## Browser and DevTools for agents

After `npm ci`, the four roles can use Chrome DevTools MCP. Install Chrome for automatic discovery. Each session launches a headless browser with a fresh, isolated profile. Planning and review can inspect pages, console and network activity. Implementation can also interact with pages and measure performance. Personal browser profiles are not used. Run `node tools/browser-mcp-smoke.mjs` to verify a local test page.


**Multiple providers, four roles, independent review.** A local desktop workbench for Windows, Linux and macOS for coding with ChatGPT, Codex, Claude, Claude Code, and manually configured API or local models. The interface shows who is working, what is waiting and which review is still open.

## Watch the desktop app

Watch the handoff between Claude and Codex, then see how to choose a model for each role and connect a local server. One minute, in German, without audio.

[![Agent Control Center – Video](docs/media/agent-control-center-demo.jpg)](https://mariokowalski78.github.io/agent-control-center/demo/)

[Interaktive Demo](https://mariokowalski78.github.io/agent-control-center/demo/) · [Video](https://mariokowalski78.github.io/agent-control-center/demo/agent-control-center-original.mp4)

[Deutsch](README.de.md) · [How to compare two and four roles](docs/comparison.md) · [AGPL-3.0-or-later](LICENSE)

![Two simulated tasks running in the orbital view](docs/preview.png)

## Try it in under a minute

Choose **Code → Download ZIP**, unzip it and double-click **Demo.html**. Click a planet or a workflow stage. Try **Quota pause** to see how work can continue while a review stays open.

The English demo is an offline simulation. No Node.js, terminal, login, API key or project access is needed. Use a recent browser with WebGL 2 for the animated orbits. The full application currently uses German labels and prompts.

## How a task moves

| Stage | Example assignment | What happens |
| --- | --- | --- |
| Plan | ChatGPT | Proposes a change and acceptance criteria. |
| Plan review | Claude | Challenges assumptions and requests corrections or approves implementation. |
| Implementation | Codex | Changes the selected project and gathers test evidence. |
| Code review | Claude Code | Checks the diff and evidence, then accepts or returns the work. |

Both pairs can swap roles for a new step. If a reviewer hits a limit, the author can gather evidence while independent approval stays pending. For a coding handoff before the first edit, the controller checks that the source tree is unchanged. Manual stops stay stopped. A passing test is tied to a source checksum where available.

These are four logical roles using two local CLIs. The orbits visualize role activity, not actual token traffic. This is an experimental tool. Whether four roles improve outcomes enough to justify the extra calls is an [open question](docs/comparison.md).

## Run the full workbench

For source development use Git, Node.js 22 or newer and npm on Windows, Linux or macOS. The published source was tested with Node.js 26. For real model work install and sign in to both Codex CLI and Claude Code with your own compatible subscriptions. Check that `codex` and `claude` are on PATH or set `CODEX_BIN` and `CLAUDE_BIN` to absolute executable paths. Available models and CLI flags vary by account and version.

```sh
npm ci
npm test
npm start
```

For the desktop app, run `npm run desktop`. Build a native installer for your current platform with `npm run pack`. GitHub Actions builds Windows, Linux and macOS packages. Download the matching artifact from a successful Desktop packages run.

The app can also run compatible model endpoints configured in Setup. For authenticated endpoints use a dedicated environment variable beginning with `ACC_PROVIDER_` and enter its name in Setup. Install and sign in to the official CLIs separately when using subscription roles.

For a first run, select **Aufgabe vorbereiten**, choose a disposable Git project and start with a small task. Check the models on the planets. A confirmed plan can start implementation automatically. Stop active tasks in the UI before shutting down the services with Ctrl+C. The desktop app stops its supervised services when closed.

## Data and permissions

* The controller and task service listen on loopback ports 4418 and 4417. Use only on a trusted, single-user machine. Do not expose them through a public proxy.
* In live mode the CLIs can send prompts, file content and project context to their providers and consume quota. Implementation can write files and run commands. Work in a clean checkout, keep secrets out of scope and review changes before merging.
* Tasks, logs, settings and queue state stay in the ignored `data/` folder. The agent can write notes under `Agenten-Vermerke/` in the selected project. Review logs before sharing. The service reads local model catalogs and checks Anthropic's public model announcements at startup.
* No personal accounts, project-specific permissions, deployments or prior task history are supplied. The orbital view uses planetary image textures and WebGL shaders. No proprietary model or CLI is bundled.

## Development

`pilot.mjs` controls role assignments and handoffs. `controller.mjs` uses XState and AG-UI event types for the queue and activity stream. `server.mjs` manages local tasks and CLI processes. `public/orbital-engine.js` draws the Three.js visualization. Run `node tools/build-demo.mjs` after changing the offline template, CSS or rendering modules.

Optional browser checks use Docker Desktop with the local desktop-linux context. After npm ci, run the following in the repository root.

```sh
bash tools/playwright-docker.sh "$PWD" 'cd /work && node tools/demo-smoke.cjs && node tools/orbital-smoke.cjs && node tools/browser-smoke.cjs'
```

The automated workflow checks use test doubles. They do not measure real model quality. The isolated project runner excludes node_modules, so projects with dependencies require a suitable test image.

## License

Copyright © 2026 Agent Control Center contributors.

From version 0.2.0, Agent Control Center is licensed under the [GNU Affero General Public License v3.0 or later](LICENSE) (SPDX: `AGPL-3.0-or-later`). This program is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; see the license for details.

Versions released before 0.2.0, including the v0.1.0 release, were published under the MIT License and remain available under MIT. The license change applies only to 0.2.0 and later.

Third-party components keep their own licenses: the bundled Three.js modules retain their [original license](public/vendor/three-LICENSE), and npm dependencies and Electron keep the licenses shipped with them. Independent community project. No affiliation with OpenAI or Anthropic. Independent community project. No affiliation with OpenAI or Anthropic.
