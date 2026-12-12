# freecode

**Total freedom. No guesswork.**

> **Release 0.1.20 (2026-12-12).** When you enable Docker, freecode now runs commands in a filtered project copy by default. Review eligible Shell edits as a patch before applying them. This release also fixes Windows process inspection and sandbox handling of short file paths. Restart freecode after upgrading. See [workspace access and reviewing edits](#workspace-access-and-reviewing-edits).

freecode is a coding agent with adapters for cloud and local model providers. It offers an interactive REPL and headless/background runs, with file and shell tools, project checks, and a factual execution ledger. Verification depends on the available checks and their coverage.

REPL + headless with cloud and local provider adapters. npm installations run on Node.js 20+; source development uses Bun.

Your guide is **Bubo** `(◉‿◉)`, the freecode owl. The confidence badge and execution ledger show which checks passed, which tools ran, and which edits remain unverified. Say `/about` to meet him.

## Quick start

```bash
bun install --frozen-lockfile
bun run typecheck         # TypeScript checks
bun test --timeout 30000  # full automated test suite
bun run src/cli.tsx --provider mock  # offline REPL, no API key needed
```

Select `--provider mock` for an offline demo. For real work, configure a provider through onboarding, environment variables, or `.freecode-profile.json`; freecode also remembers the provider, model, and endpoint per working folder. Mock mode is an explicit choice, not the default fallback.

## Install (another machine)

One command, runs on **Node** (no clone or Bun required on the target):

```bash
npm install -g @vrocket/freecode@latest
freecode
```

This installs the published Node-runnable CLI and puts `freecode` on your PATH. **Upgrade** with `freecode update` or by re-running the command. Requires Node ≥ 20 (matching the Ink dependency). Older Node versions are rejected before startup.

Enable shared cross-session memory by writing `~/.freecode/settings.json` (Honcho is Tailscale-only, so the machine must be on your tailnet):

```json
{ "memory": { "provider": "honcho", "enabled": true, "baseUrl": "http://<honcho-host>:8100", "workspace": "freecode", "peer": "user" } }
```

Memory is scoped per project, so sessions and machines working on the same project can share context without leaking one project's work into another; it's fail-soft, so freecode runs fine without it. Other config (vault keys, session logs) lives in `~/.freecode/` — copy `vault.json` + `vault.key` together to carry device-mode provider keys over.

Version 0.1.17 isolates the local fallback cache by normalized Honcho endpoint (including base path), workspace, human peer, project and credential identity. Changing any of these selects a separate entry; rotating a key requires fresh recall. Version 2 uses opaque hashed identity keys. Older workspace/project-only entries are ignored and discarded on the next successful cache write rather than migrated. Recalled text in `~/.freecode/memory-cache.json` remains plaintext; identity hashing is not encryption or remote authorization. This does not change Honcho's shared assistant peer for a project.

The repository's `install.sh` and `install.ps1` scripts install the same published package and can also configure Honcho. A standalone binary (no runtime at all) is `bun run build:exe` → `dist/freecode`.

## Providers

Set the active provider with an env flag, then supply the matching key:

| Provider        | Selector                                | Key env var (or alt)                |
|-----------------|-----------------------------------------|-------------------------------------|
| Anthropic       | `CLAUDE_CODE_USE_ANTHROPIC=1`           | `ANTHROPIC_API_KEY`                 |
| OpenAI          | `CLAUDE_CODE_USE_OPENAI=1`              | `OPENAI_API_KEY`                    |
| GitHub Models   | `CLAUDE_CODE_USE_GITHUB_MODELS=1`       | `GITHUB_TOKEN`                      |
| Google Gemini   | `CLAUDE_CODE_USE_GEMINI=1`              | `GEMINI_API_KEY`                    |
| AWS Bedrock     | `CLAUDE_CODE_USE_BEDROCK=1`             | `AWS_ACCESS_KEY_ID` + secret + region |
| Google Vertex   | `CLAUDE_CODE_USE_VERTEX=1`              | `GOOGLE_APPLICATION_CREDENTIALS`    |
| Ollama          | `CLAUDE_CODE_USE_OLLAMA=1`              | `OLLAMA_HOST` (default `http://127.0.0.1:11434`) |
| LM Studio       | `CLAUDE_CODE_USE_LMSTUDIO=1`            | `LMSTUDIO_HOST` (default `http://127.0.0.1:1234`) |
| llama.cpp server| `--provider llama-server`               | `LLAMA_SERVER_HOST` (default `http://127.0.0.1:8080`) |
| NVIDIA NIM      | `CLAUDE_CODE_USE_NIM=1`                 | `NVIDIA_API_KEY` (`nvapi-...`); base `https://integrate.api.nvidia.com/v1` |
| DeepSeek        | `CLAUDE_CODE_USE_DEEPSEEK=1`            | `DEEPSEEK_API_KEY`                  |
| OpenRouter      | `CLAUDE_CODE_USE_OPENROUTER=1`          | `OPENROUTER_API_KEY`                |

Without a flag, freecode auto-detects whichever key is set.

> **Note:** AWS Bedrock and Google Vertex are listed for selector completeness but are **not implemented yet** — selecting them returns a clear "not implemented" error rather than fake output. Use `--provider mock` for an offline, no-key demo.

## Per-project profile

`.freecode-profile.json` in your project root overrides env settings for that project only:

```json
{
  "provider": "openai",
  "baseUrl": "https://api.openai.com/v1",
  "apiKey": "sk-...",
  "model": "gpt-4o"
}
```

## API key vault

On first run, freecode walks you through onboarding: pick the providers you have keys for, paste each key once, and they're stored encrypted. Environment variables and project profiles remain supported, but values placed there are plaintext and should be protected accordingly.

Keys live in `~/.freecode/vault.json` (AES-256-GCM). By default the vault auto-unlocks with a per-machine key at `~/.freecode/vault.key`; this prevents accidental disclosure of the vault alone, but anyone who can read both files can decrypt it. For stronger protection, set `FREECODE_VAULT_PASSPHRASE` before creating the vault so its key is derived with scrypt. Vault writes are atomic, and plaintext vault values are not written to disk.

Manage it anytime:
```bash
freecode auth set anthropic     # paste a key (hidden) and store it
freecode auth list              # which providers have a stored key
freecode auth remove anthropic
```

Key precedence: `CLI --api-key > .freecode-profile.json > vault > env var`.

## Settings priority

For general settings and model selection: `CLI flags > .freecode-profile.json > env vars > ~/.freecode/settings.json > remembered/default values`. API keys follow the separate precedence above. Provider selection prefers a deliberate flag/profile choice, then a usable explicit provider environment flag, then the remembered provider, then key inference. For local endpoints, the remembered address takes precedence over `*_HOST`; `--base-url` or a project profile still wins.

`settings.json` is JSONC (comments and trailing commas allowed). Restart the CLI after changing task settings:

```jsonc
// ~/.freecode/settings.json
{
  "model": "claude-sonnet-4-5",
  "permissionMode": "manual",         // manual | auto | bypass
  "webSearchProvider": "duckduckgo",  // duckduckgo | tavily | exa | firecrawl
  "theme": "dark",                    // dark | light
  "maxTurns": 0,                    // 0 = uncapped; set a positive turn limit if needed
  "contextThreshold": 0.8,
  "enablePromptCache": true,
  "enableExtendedThinking": false
}
```

## MCP servers

freecode is an MCP (Model Context Protocol) client. Declare stdio servers under `mcpServers` in `~/.freecode/settings.json` and their tools are loaded at startup and offered to the model alongside the built-ins:

```jsonc
{
  "mcpServers": {
    "filesystem": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-filesystem", "/path/to/project"]
    },
    "github": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-github"],
      "env": { "GITHUB_TOKEN": "ghp_..." },
      "disabled": false
    }
  }
}
```

- Tools are namespaced `<server>__<tool>` to avoid collisions.
- MCP tools use permission `confirm`; the permission engine applies the selected mode and approval grants.
- A server that fails to start is reported and skipped; the rest keep working.
- `/mcp` in the REPL lists connected servers and their tools.

Currently supported transport: **stdio** (SSE/HTTP transport is planned).

## CLI flags

```text
freecode                                    # REPL
freecode --prompt "..."                     # REPL with initial prompt
freecode --print --prompt "..."             # headless one-shot
freecode --resume <session-id>              # resume a session in REPL
freecode --serve --port 50051               # experimental HTTP health placeholder (not gRPC)
freecode --provider openai --model gpt-4o   # override provider
freecode --permission-mode bypass           # skip ordinary prompts; ProcessStop still requires approval
freecode --thinking                          # enable extended thinking / reasoning
freecode --print --prompt "fix the tests" --max-cost-usd 2 --max-duration-ms 600000 --max-tool-calls 80 --max-provider-requests 30
```

## Slash commands (REPL)

`/help` shows the live command list, including custom and plugin commands. Built-ins are grouped here for readability:

| Area | Commands |
|---|---|
| Models and sessions | `/model`, `/new`, `/resume`, `/rename`, `/context`, `/cost`, `/compact`, `/recover`, `/memory` |
| Git and review | `/diff`, `/commit`, `/commit-push-pr`, `/branch`, `/issue`, `/pr-comments`, `/review`, `/security-review`, `/autofix-pr` |
| Agents and learning | `/explore`, `/agents`, `/skills`, `/learn`, `/goal`, `/thinking`, `/expand`, `/workflows`, `/ultraplan`, `/consult` (`/advisor`) |
| Extensions and jobs | `/plugins`, `/bg`, `/mcp` |
| Configuration and checks | `/config`, `/doctor`, `/permissions`, `/provider`, `/scan`, `/plan`, `/verify`, `/bench`, `/log` |
| Help and lifecycle | `/help`, `/about`, `/exit` (`/quit`) |

### Custom slash commands

Drop Markdown files in `./.freecode/commands/` (project) or `~/.freecode/commands/` (user) to define your own commands — the filename becomes the command name. Invoking `/<name> [args]` expands the file and sends it as a prompt.

```markdown
<!-- .freecode/commands/review.md -->
---
description: Review a file for bugs
---
Review $ARGUMENTS for correctness bugs and suggest fixes.
```

`$ARGUMENTS` is replaced with everything after the command; `$1`, `$2`, … with positional args. Project commands override same-named user ones, and they show up in `/help` and Tab-completion.

## Keyboard

`Ctrl+C` exit · `Ctrl+U` clear input · `Ctrl+T` toggle tasks sidebar · `Ctrl+O` toggle model thinking · `Enter` submit

In version 0.1.18, model reasoning is collapsed by default as `▶ Thinking`. Press `Ctrl+O` to open or close the latest block, or use `/thinking 2` for the previous block (`1` is latest). Use ↑/↓ or Page Up/Page Down to read long blocks; Escape closes the viewer without interrupting the model. `/thinking hide` also closes it. These are keyboard disclosure controls in the terminal, not mouse-click targets. Full reasoning is retained in the redacted session log and restored by `/resume`; hiding it does not change model context or token usage. This applies to provider reasoning events, not prose included in an ordinary final answer.


Type `/` to open a live command menu (filters as you type); `↑`/`↓` to select, `Tab` to complete. `↑`/`↓` otherwise recall input history.

`/resume` opens an interactive picker — `↑`/`↓` to choose a session, `Enter` to resume, `Esc` to cancel. Name sessions with `/rename <name>` so they're easy to find there.

## Tools

`Shell` (`Bash` is a legacy alias) · `ProcessStop` · `FileRead` · `FileWrite` · `FileEdit` · `Glob` · `Grep` (ripgrep) · `WebSearch` · `WebFetch` · `ViewImage` · `Agent` · `Skill`

Shell has a denylist for `rm -rf /`, fork bombs, sudo, `mkfs`, `dd if=`, piped shell, `chmod -R 777 /`. Grep uses `rg` (ripgrep) when it's on PATH and falls back to a built-in search otherwise; both ignore `.git/`, `node_modules/`, `dist/`.

## Permissions

- `manual` — prompt for tool calls unless an approval grant already allows the tool
- `auto` — auto-approve scoped read tools only when their metadata says `safe`; web tools require confirmation unless a matching scoped grant exists
- `bypass` — skip repository trust, ordinary tool approvals, and file/web scopes for trusted automation; ProcessStop still requires one-time approval, known Shell stop commands remain blocked, and provider credential endpoint trust still applies

Denials identify the complete arguments and working directory. The approval panel contains the full validated arguments: use ↑/↓ or PgUp/PgDn to inspect all pages. Terminal controls and bidi overrides appear as escaped text.

### Responsive startup (0.1.18)

The terminal renders before configured MCP servers finish connecting. A live
connecting/failed/ready status shows which integrations are available; built-in
tools remain usable. Each turn keeps the tool list it started with. Newly connected
MCP tools appear on the next turn, and `/mcp` shows live connection state. An initial
`--prompt` waits for the initial MCP connections to complete or fail so it retains
the complete startup tool list; Escape cancels that queued prompt. Exiting or
removing a server during connection closes the pending process and prevents late
tool registration. Slow or failed MCP servers can still delay an automatic initial
prompt, but do not hide the terminal.

The owl startup animation lasts 600 ms and settles immediately on keyboard input.
`FREECODE_NO_ANIMATION=1` / `NO_ANIMATION=1` retain their reduced-motion behavior.
The owl artwork is unchanged.

The npm build uses lazy ESM chunks: help/version avoid loading React, Ink, schemas
and optional tool dependencies. Git workflow/benchmark commands and file-search,
diff and HTML-conversion libraries load when used. Keep `dist/cli.js`, `dist/main.js`
and **all of `dist/chunks/`** together; npm installs the complete layout. Cold disk
access and terminal dependency loading can still affect the first REPL launch.

### Process termination and approval audit (0.1.18)

Known process/service termination commands (`taskkill`, `Stop-Process`, `kill`,
`pkill`, common aliases and direct termination-method calls) are rejected by Shell,
including in bypass mode. Use the dedicated `ProcessStop` tool for an exact Windows
PID. It inspects executable path, start time and PID, then shows a complete preview
for a fresh **Y once / N deny** decision. Shell/resource/session/project grants and
bypass cannot authorize this tool. A question about why an application stopped is
not a request to stop it; the agent must not infer that intent.

By default ProcessStop requests a graceful main-window close without descendants.
`force:true` and `descendants:true` are explicit options shown before approval.
After approval the process inventory is checked again, and the native executor
holds process handles while checking executable/start-time identity before acting.
A changed process or descendant inventory requires another approval. Only the
previewed identities are targeted; newly created descendants are not included.
Force termination may lose unsaved work; a close/termination request does not
establish that the application exited. The harness and its immediate parent are
protected. ProcessStop currently supports Windows host execution only and is
unavailable in Docker; other platforms require manual process management.

Session JSONL logs now include correlated `approval` requested/resolved events,
complete serialized approval previews, the selected scope/lifetime, decision source
(prompt, grant, auto-safe, bypass or policy denial), and cancellation/error results.
They use the existing secret-redacting writer; failure to write a decision prevents
authorization. Repository-trust prompts are recorded too. This is local evidence,
not a signed or tamper-proof audit trail. Older sessions cannot reconstruct missing
approvals retroactively.

The Shell stop-command check is conservative defense in depth. It can reject
literal text that resembles a stop command and cannot analyze arbitrary scripts,
encoded code, external executables or MCP behavior. General host Shell approval
still grants arbitrary code execution; use Docker for an OS containment boundary.
Harness cleanup of its own timed-out/cancelled subprocesses remains automatic.

### Shell identity, execution and logs (0.1.18)

Version 0.1.18 advertises `Shell`, with its actual executable, execution OS and host/Docker boundary. Windows uses PowerShell (7 when installed); native Unix hosts and Docker use explicit POSIX `/bin/sh`. `Bash`, `powershell`, `terminal` and related older call names remain aliases. Legacy Bash hook matchers still fire for Shell; hook payloads and new named approvals use `Shell`. Earlier Bash grants are not silently widened into the new identity—review/approve Shell once with the desired lifetime.

Windows guidance is required startup context: use `C:/path` or JSON-escaped `C:\\path`, never `/C:/path`; invoke a quoted executable with `& "C:/path/app.exe"`; run PowerShell bodies directly instead of nesting a double-quoted `powershell -Command`. Glob/Grep remain preferable for file searches. Targeted diagnostics reject obvious malformed drive paths, Unix `find` flags, standalone quoted executable strings and unsafe nested-variable expansion, with corrective guidance. These are conservative checks, not a full shell parser. Existing limited Unix translations remain visible: approval previews show original and effective commands plus the executable/boundary, results identify the shell, and complete effective commands are retained in redacted metadata. No automatic rewrite of JSON escaping or Windows drive paths is performed.

Persistent GUI applications need `runInBackground:true`. A detected WPF/Windows Forms/WinExe `dotnet run` is refused in the foreground to avoid timeout-driven shutdown. Other foreground timeouts/cancellation explicitly report that process-tree termination was requested and may have closed the application. Background startup confirms only that the process remained alive at a startup check; it never establishes GUI readiness or task correctness. Inspect its log and verify the application separately.

New background logs live under `~/.freecode/shell-logs/<canonical-project-hash>/`. FileRead can read only that project's harness log files through a validated descriptor; this does not widen ordinary read roots. Empty read roots still deny access, other projects are isolated, and link/hard-link log substitutions and file-tool writes are refused. This exception survives a harness restart for existing project-tagged log files. Earlier unscoped `bg-bash` files are not automatically attributed or granted access.

Each provider attempt now logs a `request` event with the build version, provider/model, actual shell identity, planned input/output limits, tool names and system-prompt hash. The full system prompt, authorization headers and inherited environment values are not logged by this event. Tool results in REPL and headless logs include redacted execution metadata. Installing an updated CLI cannot replace an already-running process: restart freecode and resume the conversation to load these changes.

### Approval scopes

**Changed in 0.1.19.** Version 0.1.18 and earlier can retain saved grants in running processes. Restart every older instance with updated code to use the rules below. Old blanket Shell and Bash grants are ignored.

| Key | Shell and verification commands | Other eligible tools |
| --- | --- | --- |
| `Y` | Approve once | Approve once |
| `R` | Repeat this exact command for this session | Repeat this resource for this session |
| `S` | Same as `R` | Approve this named tool in this project for this session |
| `P` | Save this exact command for this project snapshot | Save this named tool for this project |
| `A` | Legacy shortcut for `R` | Save an eligible read resource |
| `N` / Esc | Deny / stop the task | Deny / stop the task |

For example, approving `bun run typecheck` with `S` lets the same check repeat in the current session. A different command, directory, argument, shell executable, execution policy or monitored repository fingerprint requires fresh command approval. `P` saves a hash of the exact request for reuse across restarts. This applies to host and Docker commands, including the legacy Bash tool. Changes to monitored source files can trigger a new prompt even for the same test command. A host command still runs with your OS permissions and can access files and network outside the project.

Repository trust has its own prompt. `S` and `P` there cover future project edits, while command approvals remain exact. ProcessStop requires its own one-time decision. File tools retain path and sensitive-file checks. External roots require separate resource approval. Web-origin restrictions still apply. Agent approval covers only dispatch of the agent.

Use `/permissions` to review grants and trust. `/permissions revoke Shell` clears Shell and Bash approvals for this project. `/permissions revoke RepositoryTrust` clears trust. `/permissions revoke all` clears both trust and tool approvals. Saved decisions are rechecked across updated instances, including queued requests and the final command startup check. Revocation cannot stop work that already started. Independent session-only approvals belong to their process, including across `/new` and model changes. Revoke those in the session that granted them or close it.

Saved grants live in `~/.freecode/permissions.json`. Headless and background runs may reuse matching saved grants but cannot create interactive consent. A missing or unreadable grant file provides no saved approvals. Simultaneous writers may receive a lock error and must retry. If a crash leaves a sibling `.lock` file, close all freecode instances and verify that no writer is running before removing that lock.

File tools, attachments, and searches default to the current project roots. They resolve symlinks before access and block common credential/configuration files such as `.env`, private-key files, `.ssh`, and `.git`. Extra roots and sensitive-file access require user settings. Shell commands, lifecycle hooks, and external MCP tools run on the host by default and can access resources outside the file-tool scopes. The opt-in Docker sandbox below adds a subprocess isolation boundary.

## Endpoint trust and access scopes

Provider requests may go to their provider's default origin, a user-approved origin, or an origin chosen through an explicit `--base-url`/provider endpoint environment variable. Trust also applies to keyless local providers; user-selected local endpoints saved in per-folder session memory retain trust when reopened. A project profile cannot grant trust. Custom profiles that borrow a vault/environment key fail closed until their endpoint origin is approved. Remote credential endpoints require HTTPS; loopback endpoints may use HTTP. Provider requests reject redirects.

Configure trust and scope in **user** `~/.freecode/settings.json`, which supports JSONC:

```jsonc
{
  "trustedProviderOrigins": {
    "openai": ["https://proxy.example.com"]
  },
  "permissions": {
    "readRoots": ["."],
    "writeRoots": ["."],
    "webOrigins": ["https://docs.example.com", "https://html.duckduckgo.com"],
    "allowSensitiveFiles": false
  }
}
```

Roots resolve relative to the active project; add an absolute path to authorize another folder. Omitted roots default to the project; empty root lists deny file access. `webOrigins` limits WebFetch destinations, including redirects, and search-provider API origins. Omit it to allow public web destinations subject to approval, or use `[]` to block the built-in web tools. The DuckDuckGo search API origin is `https://html.duckduckgo.com`; Tavily, Exa, and Firecrawl use `https://api.tavily.com`, `https://api.exa.ai`, and `https://api.firecrawl.dev`. Enable `allowSensitiveFiles` only for a trusted task. These policies do not constrain provider API calls, hooks, or approved shell/MCP code.

## Repository trust and execution approval

Shell and verification commands require two decisions in `manual` and `auto` modes: trust the monitored repository contents, then approve the command. This applies to detected package scripts, configured checks, automatic verification, `/goal` completion and acceptance checks, and manual `/verify`. Declaring a check in settings does not approve its execution. Missing approval context fails closed. Headless/background tasks cannot interactively grant trust or command approval. They may reuse explicitly saved project approvals; otherwise required confirmation fails closed. Explicit `bypass` remains available for trusted unattended execution of ordinary tools; ProcessStop always requires interactive one-time consent.

The trust prompt shows the canonical project root, a content fingerprint, and package scripts. The command preview also includes the complete command, execution directory, fingerprint, package scripts, subprocess policy, and validated Bash arguments when applicable. Package managers may invoke lifecycle scripts and dependencies beyond this preview; it is not a complete expansion of executable code. Changes to monitored contents invalidate remembered snapshot trust and exact-command grants; only the repository-trust prompt offers `S`/`P` trust for future edits to executable contents. Contents and the canonical working directory are rechecked after approval, after asynchronous sandbox setup, and before dispatch; a change during review prevents execution.

In current source the trust prompt offers `Y` for this call, `R` for this snapshot/session, `A` to save this snapshot, `S` to trust the project including future edits for the session, and `P` to save that project trust. Snapshot choices remain fingerprint-bound; explicit project trust is root-bound. Trust alone never authorizes a command. User `~/.freecode/repository-trust.json` stores versioned snapshot/project decisions and accepts earlier fingerprint-only entries without broadening them; invalid trust JSON is refused. Revoke with `/permissions revoke RepositoryTrust` or `/permissions revoke all`.

The inventory hashes nonignored project files, plus root `.freecode` contents and supported execution-control files (including package manifests/lockfiles between the command directory and project root, even in ignored directories). Incomplete inventories fail closed: regular snapshots are capped at 10,000 files / 64 MiB; additional control files at 1,000 files / 8 MiB. Control-file symlinks are rejected. Other ignored/generated/sensitive files, ordinary symlink targets, installed dependencies, files outside the root, and concurrent filesystem races are outside this identity. Trust is a review checkpoint, not a full attestation or filesystem sandbox.

## Subprocess controls

Bash, verification checks, hooks, and stdio MCP servers receive a filtered environment. It retains basic PATH, home, temporary-directory, locale, terminal, and operating-system variables. Parent API keys, other credentials, agent sockets, and interpreter startup controls such as `NODE_OPTIONS`, `BASH_ENV`, and `GIT_CONFIG_*` are omitted by default. Tools can still read credentials from files accessible to the current OS user.

Forward required variables explicitly in **user** settings:

```jsonc
{
  "subprocess": {
    "inheritEnv": ["MY_BUILD_TOKEN"],
    "timeoutMs": 120000
  }
}
```

`inheritEnv` names parent variables to forward to managed children. Bash's reviewed `env` arguments and an MCP server's user-configured `env` supply explicit child values. Treat each opt-in as credential access. Restart configured MCP servers after changing their startup environment.

Foreground Bash and each verification command default to 120 seconds. `subprocess.timeoutMs` sets verification timeouts and a ceiling for foreground Shell and hooks (maximum 600,000 ms). Shell can request a shorter timeout; hooks retain their own 30-second default. Esc cancels manual `/verify`. Cancellation and deadlines terminate owned Unix process groups or use Windows `taskkill /T /F`; MCP shutdown uses the same tree cleanup. Requests/protocol buffers and tool inputs also have bounds: MCP stdio messages are capped at 8 MiB; tool arguments at 1 MiB combined text, 10,000 entries per collection, 50,000 nodes, and depth 64 before validation. Workflows allow at most 32 stages, 32 tasks per stage, and 32 tasks total at execution.

With sandbox mode off, these controls do not restrict filesystem or network access, CPU, memory, or disk use at the OS level. Explicit `runInBackground:true` jobs intentionally outlive their task and are not stopped by its deadline. Descendants that escape a process group/tree or outlive an exited parent can evade cleanup. User-configured hooks and MCP servers run with the user's privileges; repository trust is not an additional approval gate for their startup. Bypass skips trust and approvals but retains environment filtering and normal foreground timeout handling.

## Docker sandbox

> **Upgrading from 0.1.19 or earlier?** Docker remains opt-in. Existing Docker configurations now use a fresh filtered copy for each process. Check that the image provides your dependencies and review how to apply edits below. Only select `workspaceSource: "bind"` if you need a direct host mount and trust the entire project.

Set `subprocess.sandbox.mode` to `docker` in **user** settings to run Shell, verification, hooks, and stdio MCP servers in Linux containers. Omission or `{ "mode": "off" }` retains host execution. Container mode is opt-in and stays enforced even in permission `bypass`; repository trust and command approval remain independent gates in manual/auto mode. Startup errors never retry a command on the host.

Install a current Docker Engine or Docker Desktop using Linux containers, with a running **local** engine, seccomp, and working memory/swap, CPU, and PID limits. Docker must be on an absolute PATH entry outside the project, or specified by an absolute user `dockerPath`. Remote contexts/`DOCKER_HOST` are not used. A private Docker configuration directory prevents ambient contexts, proxies, and registry credentials from changing the launch. freecode does not install Docker, pull images, or build images automatically.

Prepare a trusted toolchain image yourself and copy its immutable ID:

```sh
docker pull node:22-bookworm-slim
docker image inspect --format "{{.Id}}" node:22-bookworm-slim
```

Use the printed `sha256:...` value in settings (the all-zero value below is a placeholder):

```jsonc
{
  "subprocess": {
    "sandbox": {
      "mode": "docker",
      "image": "sha256:0000000000000000000000000000000000000000000000000000000000000000",
      "network": "none",
      "workspaceSource": "copy",
      "workspace": "read-write",
      "memoryMb": 1024,
      "cpus": 2,
      "pidsLimit": 128,
      "tmpMb": 128
    }
  }
}
```

Image IDs and `repository@sha256:...` digests are accepted; mutable tags are refused. The pinned Linux image must already be cached and must not declare writable volumes. Unknown sandbox options and unsupported engine capabilities fail closed. The selected image needs the commands your project uses; a Node image does not include Bun, Rust, Python, or your project's dependencies automatically. Native Windows commands and Windows-built dependencies may need a different Linux toolchain/image.

Each managed command gets a fresh container with a read-only root filesystem, no added capabilities, `no-new-privileges`, the engine's seccomp filter, an unprivileged numeric user, an init process, bounded `/tmp`, and the declared CPU/memory/PID ceilings. Docker daemon log storage is disabled; freecode captures bounded output. Network defaults to `none`; explicit user `bridge` enables ordinary container networking, including access that may reach the local network. This is not a domain allowlist.

### Workspace access and reviewing edits

`workspaceSource` controls which files the container sees. `workspace` controls whether the container may write to that view.

- **`copy` (default)** creates a fresh temporary `/workspace` for each process. A running MCP server keeps its starting copy until it exits. Shell, verification and hooks do not share edits across launches. Dependencies such as `node_modules` must come from the image or be installed within the same invocation. Use freecode's file tools for persistent project edits.
- **`bind` (explicit opt-in)** exposes the entire selected project directly, including `.git`, ignored files and credentials. With `read-write`, a command can overwrite or delete host files immediately. Use only with a trusted, clean project. The launcher refuses host sockets, pipes, devices and links escaping a direct mount.
- **`read-only`** prevents workspace writes in either mode. It does not hide files. The default `read-write` lets commands write inside their workspace.

Copy mode omits Git metadata, `.freecode`, common credential paths such as `.env*` and private keys, dependency and cache directories, links, and special files. It reads nested `.gitignore` rules and an ordinary local `.git/info/exclude` file. It does not consult global Git settings, parent repositories or linked worktree metadata. **Keep secrets out of source files.** Filename filters cannot detect embedded credentials or every custom secret name. Add private paths to the project's `.gitignore` before starting. Excluded working directories, unreadable inputs and excessive inventories fail closed. Copies allow up to 10,000 files, 64 MiB of file content, 256 KiB of ignore rules and 250,000 directory entries. There is no disk quota on subsequent workspace writes.

After a successful foreground Shell command changes eligible text files in a writable copy, freecode reports a private temporary `changes.patch` path. The host project stays unchanged. Open the patch as text and review every change, including deletions. From the host project root, replace the example path with the reported path and run the check.

```sh
git apply --check "/path/to/changes.patch"
```

If the check succeeds and you approve the edits, apply them yourself.

```sh
git apply "/path/to/changes.patch"
```

If the check fails, resolve the conflict before applying anything. Delete the temporary patch after review. It may contain private project text. Export covers UTF-8 text additions, edits and deletions with simple paths, up to 100 changed files, 1 MiB of combined old and new content per file and 2 MiB of patch output. It does not preserve file permissions or empty directories. Filtered paths stay excluded. Unsupported binary changes, unsafe paths, excessive diff work or unconfirmed container removal can prevent export. Failed or cancelled commands, verification, hooks and MCP do not export patches.

Nested working directories map below `/workspace`. Use Linux syntax and project-relative paths in Shell commands. Direct project paths in MCP arguments map to `/workspace`. No extra host roots, Docker socket or SSH agent are mounted. The image and Docker runtime must be trusted. Built-in file and web tools and provider calls run in the host agent under their own policies.

Only explicitly forwarded environment variables and portable locale/terminal settings enter the container; host PATH/home/startup variables are not copied by default. Container HOME/TMPDIR are `/tmp`. Credential forwarding remains an explicit opt-in. Newlines/NUL in Docker environment values are refused.

Sandbox setup is asynchronous and counts toward foreground deadlines. Cancellation, timeout, MCP shutdown, and ordinary command exit force-remove the owned container and its descendants, including processes detached inside it. `runInBackground:true` is refused in sandbox mode. MCP servers remain alive only for their configured session lifecycle; restart freecode after sandbox-policy changes. A server created under a different policy is closed and refused when called. `/doctor` displays the configured sandbox; Shell/verification approval previews show image, network/resources, and host/container workspace mapping.

Cleanup is best effort during daemon outages, forced termination, or OS crashes. Inspect leftovers with `docker ps -a --filter label=org.freecode.sandbox=true`, review them, and remove individual containers with `docker rm -f <container-id>`. Container creation never executes the project command; only a successful, still-authorized launch starts it. No native Windows AppContainer or macOS/Linux native backend is included.

Portable tests cover filtering, copy cleanup, patch review and the launcher. The Ubuntu Docker job explicitly enables the ten live containment tests in `tests/docker-sandbox.integration.test.ts` and checks for leftover containers. For a local live run, set `FREECODE_SANDBOX_INTEGRATION=1` and `FREECODE_SANDBOX_IMAGE` to a cached immutable Node image ID or digest and run `bun test tests/docker-sandbox.integration.test.ts --timeout 60000`. Missing prerequisites fail an explicitly enabled run.

The launcher follows Docker's documented [container security/resource flags](https://docs.docker.com/reference/cli/docker/container/run/) and [nonrecursive bind-mount semantics](https://docs.docker.com/engine/storage/bind-mounts/).

## Hooks

Run shell commands on lifecycle events via `hooks` in `~/.freecode/settings.json`. Each hook receives the event as JSON on stdin.

```jsonc
{
  "hooks": {
    // veto writes outside the project; non-zero exit blocks the tool
    "PreToolUse": [{ "matcher": "FileWrite|FileEdit", "command": "node guard.js" }],
    // auto-format after edits
    "PostToolUse": [{ "matcher": "FileEdit", "command": "prettier --write ." }],
    // notify when a turn finishes
    "Stop": [{ "command": "echo done" }]
  }
}
```

- **PreToolUse** runs before a tool; a **non-zero exit blocks** it (stderr/stdout becomes the reason shown to the model).
- **PostToolUse** runs after a tool (side effects only — can't block).
- **Stop** runs when a turn finishes.
- `matcher` is a regex tested against the tool name; omit it to match every tool.

## Verification and confidence

Content snapshots detect new, modified, and deleted project files around potentially mutating tools, including Shell, Agent, and failed commands that wrote files. Pre-existing dirty files count only if their content changes during the task. Observed mutations invalidate earlier passing checks. The automatic gate feeds failures back into the agent loop, with at most three attempts.

- `verifyMode` (settings or `--verify-mode`): `off`, `on` (default), or `strict`.
  - **on:** run a detected quick check such as `typecheck`, `build`, `lint`, `cargo check`, or `go build`.
  - **strict:** run the full detected checks, including tests, or the configured `verify` commands.
  - **off:** disable the automatic gate. `/verify` remains available in the REPL.
- `/verify` runs full checks on demand. The `verify` setting (string or array) overrides full-check detection for `/verify`, strict mode, and `/goal`; default quick verification uses its own detected plan.
- `/goal` resolves full checks for all files changed across its cycles before accepting `GOAL: DONE`. Uncovered files prevent verified completion; failed checks trigger another fix cycle. Goals have no cycle cap by default; use execution budgets, `FREECODE_GOAL_MAX`, Esc, or `/goal stop` to bound them.
- Every changed file needs a relevant passing check. TypeScript coverage uses `tsconfig` files/include/exclude, inherited paths, and build-mode project references. Nearest owning packages select separate checks in a monorepo. Narrowed or unfamiliar commands stay unverified unless an explicit rule describes their coverage.
- Agent-run checks also count toward the ledger, with the same coverage requirement. Later mutations, including hook edits, invalidate earlier results. Failed checks take precedence over passing siblings. A command that edits source does not verify its own resulting edits.

Use explicit rules for assets, framework builds, custom checks, and dependent packages. `files` patterns are relative to the task root; `cwd` must remain within it. Supported patterns are `*`, `**`, `?`, or a directory name; bracket/brace patterns are unsupported. `acceptanceChecks` run at the task root after coverage checks, in automatic verification and goal completion. They must pass but do not themselves declare file coverage.

```jsonc
{
  "verificationRules": [
    { "files": ["web/**"], "cwd": "web", "commands": ["npm run build", "npm run test:smoke"] }
  ],
  "acceptanceChecks": ["node scripts/check-task.cjs"]
}
```

**Limits:** coverage is declared or inferred check membership, not measured runtime/test coverage or proof of requested behavior. Dependency graph traversal and browser acceptance tests are not automatic. Snapshots omit ignored/generated directories, sensitive files, and symlinks; they cover the task root, not the whole machine. They are bounded to 10,000 files / 64 MiB, and incomplete tracking prevents verified confidence. Git inventories use nonignored files; non-Git projects use a bounded directory walk. Standalone workflows run their tasks with automatic verification off; run relevant checks afterward.

**Provenance ledger.** The verified/observed/believed summary comes from tool and check results:

```text
verified  bun run typecheck passed
observed  wrote src/app.ts; ran `git status`
believed  changed 2 file(s) without running checks — unverified
```

The confidence badge reports verified, unverified, or failing work. Prose-based overclaim and contradiction warnings were removed in July because their heuristics produced noisy warnings; the factual ledger remains.

## Shared execution budgets

Configure optional limits in user `~/.freecode/settings.json`:

```jsonc
{
  "executionBudget": {
    "maxCostUsd": 2,
    "maxDurationMs": 600000,
    "maxToolCalls": 80,
    "maxProviderRequests": 30
  }
}
```

CLI equivalents are `--max-cost-usd`, `--max-duration-ms`, `--max-tool-calls`, and `--max-provider-requests`. Each supplied flag overrides that setting only. Omitted or zero limits are disabled. Values must be finite and nonnegative; counters and duration require integers. Invalid budget/verification settings fail closed at startup.

Each REPL submission or headless/background task owns one account. Agent descendants, retries, context compaction, and automatic verification share it. A whole `/goal` shares one account across cycles and completion checks. `/workflows` and `/ultraplan` share an account across composition and parallel tasks. Background jobs retain the launching limits but own independent accounts; this is not an account-wide spending cap. Separate utility commands such as `/learn` and manual `/verify` are outside the task account.

Approved tool dispatches (including Agent) and each verification shell command count toward `maxToolCalls`; denied/invalid calls do not. Provider attempts, including retries and compaction, count toward `maxProviderRequests`. Parallel requests reserve estimated input and maximum output cost before starting, reducing output allowance when needed. Limits stop subsequent dispatch and signal cancellation to active work, including pending approvals, provider waits, and retry delays. Exhaustion reports an incomplete task and makes headless runs exit nonzero.

USD is an estimate using the bundled price table and reported usage, with token estimates when usage is missing and fallback pricing for unknown remote models. Local/mock providers cost zero in this account. Pricing, images, provider billing differences, and remote cancellation can make an invoice differ; this is not a billing guarantee. The deadline relies on cooperative cancellation: external tools that ignore the signal, spawned background processes, and remote requests may continue after the agent stops. It is not an OS process sandbox.

## Local-model compatibility

An empty initial response gets one silent retry. The text-tool parser can recover known calls from content and reasoning streams and deduplicates calls that also arrive in structured form. It defaults on for local/aggregator providers and off for native structured-tool providers; `FREECODE_PARSE_TEXT_TOOL_CALLS=0|1` overrides that choice. Recovered calls pass through the same permission and argument validation as structured calls.

Use `/scan` to discover Ollama and llama-server endpoints, pick a server and model, and remember the endpoint for this folder. Network discovery runs on request. Local-model coding capability still needs the live evaluation described in [HANDOVER.md](HANDOVER.md).

## Development checks

Use Bun 1.3.13, matching CI. Run `bun install --frozen-lockfile`, `bun audit`, `bun test --timeout 30000` and `bun run typecheck`. The hardening update moves Zod to 4 and `diff` to 8, uses Zod's native JSON Schema conversion, removes unused gRPC/protobuf dependencies, and resolves patched development dependencies. UI assertions use the active icon map. `FREECODE_ICONS=ascii|unicode|nerd` selects a mode, and `TERM=dumb` selects ASCII by default.

Ubuntu runs the full suite, typecheck, dependency audit, packed Node 20/22 checks and the live Docker job. The Windows job covers native process consent, PowerShell, subprocesses, approvals, startup and portable sandbox behavior. It times fixture startup, identity inspection, the recheck and stop, and exit separately. macOS and live Windows Docker coverage remain open.

CI pins actions to commit SHAs and disables checkout credential persistence. The [Docker test image](.github/docker/Dockerfile) is pinned by digest. [Dependabot](.github/dependabot.yml) checks both sets of pins weekly. Review upstream changes and the new digest before merging an update.

## Performance ledger — racing the ghost

```bash
freecode bench            # run the hot-path benchmarks, race this machine's bests
freecode bench --filter=fuzzy   # only matching benchmarks
freecode bench --no-save  # don't update the ledger
freecode bench --json     # machine-readable
```

`bench` times freecode's own hot paths (command matching, config load, …), reduces each to robust stats (**median + MAD**, not mean), and compares against the **personal best stored for this machine** in `~/.freecode/perf.json`. The only opponent is its own past self — no external repo, no imitation.

The honest part is the **noise rejection**: a run is called a *new personal best* or a *regression* only if it beats the ghost by more than the jitter band — `max(2% of the best, 3 × combined MAD)`. Anything inside that band is reported as a **tie**, never a win. So freecode never claims it got faster when it only got lucky. The ledger is keyed by an environment fingerprint (CPU, cores, runtime), so a fast laptop can't beat a slow CI box's ghost.

This is the measurement floor for self-improvement: before any change can claim "faster," it has to out-run the ghost for real.

## Headless / CI

```bash
CLAUDE_CODE_UNATTENDED_RETRY=1 \
  bun run src/cli.tsx --print --prompt "summarize the test failures"
```

`CLAUDE_CODE_UNATTENDED_RETRY=1` switches retry to infinite (default 10) for unattended CI runs. Headless/background runs deny actions that require interactive confirmation and report failure if confirmation was required. Use `auto` for scoped safe reads or explicitly select `--permission-mode bypass` for trusted automation that needs writes, shell commands, or network tools.

## Sessions

JSONL append-only, one line per event:

```
~/.freecode/projects/<encoded-cwd>/<session-id>.jsonl
```

`/resume` (no id) lists recent sessions; `/resume <id>` reconnects. Messages, tool calls, tool results, thinking, and system notes are all captured.

## Context budgets and local models

These context and compaction fixes were introduced in 0.1.17 and remain included. For a source checkout, run `npm run build` before launching `dist/cli.js`.

Startup uses a compact core of safety, tool-use, editing and verification rules. Tool descriptions and argument schemas are supplied through the provider tool definitions instead of repeated in prose. Generated project context, environment details and skill indexes share an allowance of up to 20% of the context window, capped at 4,096 estimated tokens. The required core, explicit custom instructions, plan/subagent restrictions and Docker boundary instructions are preserved even when they exceed that allowance. The full-request guard then decides whether the request fits.

Recalled memory gets up to 15% of the window, capped at 1,500 estimated tokens and reduced further by available space. Shortening or omitting optional context is reported. Tool schemas are never silently truncated or removed to force a request to fit.

Request estimates include system text and included memory, complete converted Zod or raw MCP tool schemas and descriptions, conversation text, tool-call arguments/IDs/results, message framing and image allowances. Output is capped by the remaining estimated context and `FREECODE_MAX_OUTPUT_TOKENS`; compaction requests are bounded too. Anthropic's required OAuth identity prefix is included before context/cost estimation. Extended thinking stays inside an explicit output cap; its budget is reduced or omitted when the allowance cannot fit the minimum thinking budget plus answer headroom ([Anthropic budget rules](https://platform.claude.com/docs/en/build-with-claude/extended-thinking)). USD reservations use the same component estimator. This remains a character-based estimate with fixed image allowances, not an exact tokenizer, invoice guarantee or guarantee against provider template overhead.

Streamed usage accumulates within each provider request, including separate cached-input and output updates. A new attempt or tool turn resets the context gauge while session costs stay cumulative. Cached tokens occupy the context window; OpenAI/Gemini prompt totals are split into cached and uncached buckets to avoid double counting. Thinking is a subset of output. Providers without usage retain heuristic UI estimates.

Compaction includes required provider identity text before sizing its request. A replacement summary requires nonempty text and a successful completion signal; truncated, filtered, disconnected, errored, tool-requesting or cancelled responses are rejected. Failure is reported and no replacement summary is applied. The agent may still trim history separately to fit a request, with a visible notice. Summary input is bounded using the beginning and end of the conversation, so middle content may be omitted; compaction is not lossless.

Overflow messages separate startup/tool overhead, oversized user input and accumulated history, with a component breakdown and reserved reply allowance. `/new` cannot fix startup overhead that exceeds the loaded window; increase that window or select another model. Freecode does not change Ollama settings automatically.

For the selected Ollama model, `/api/show` supplies text-generation, tool and vision capabilities, while `/api/ps` supplies the actual loaded context. Known unsupported capabilities stop the agent request before generation. Missing, malformed or unavailable metadata stays unknown; context falls back to existing estimates until a server limit is learned. An architectural maximum is never treated as the loaded Ollama context. These checks apply to the shared REPL/headless/background/subagent loop and survive rate/budget wrappers. Advertised support does not establish coding quality; a live edit/build evaluation is still required.

## Errors

Provider errors are mapped to friendly messages:

- `Local provider not running — please start Ollama`
- `Local provider not running — please start LM Studio`
- `Model not found — use /model to switch`
- `Invalid API key — check the key for <provider>`
- `Invalid NVIDIA API key — get one at build.nvidia.com (free tier available)`
- `Rate limited by <provider> — retrying with backoff`
- `Context window exceeded — auto-compacting`

Retries use exponential backoff with jitter. `CLAUDE_DEBUG=1` writes verbose logs to stderr.

## Status

Version **0.1.20** adds filtered Docker workspaces and manual patch review. Version 0.1.19 tightened saved approvals and command reuse. Version 0.1.18 added responsive startup, scoped approvals, explicit Shell identity, verified Windows process-stop consent, approval audit events and collapsed thinking to the earlier context, memory, usage, compaction, verification, budget and opt-in Docker protections. See [HANDOVER.md](HANDOVER.md) for the December 2026 source review and remaining work, [ROADMAP.md](ROADMAP.md) for deferred features, and `SPEC.md` for the design.

**Working:** real providers — Anthropic, OpenAI-compat (OpenAI / GitHub Models / LM Studio / llama.cpp server / NVIDIA NIM / DeepSeek / OpenRouter), Gemini, and **Ollama**; plus an explicit `mock` provider for offline demos. Settings priority + JSONC + hot-reload, sessions and recovery, sub-agents, skills, plugins, parallel workflows, built-in tools + **MCP client** (stdio servers, tools loaded at startup), permission engine with interactive approval prompts, denylist, REPL with slash commands, themes, streaming tool execution, retries, **auto-compaction**, prompt caching, **per-model cost** estimation, friendly errors, headless/background modes, and a comprehensive automated test suite.

**Not implemented yet (fail honestly — no fake output):** AWS Bedrock (needs SigV4 signing) and Google Vertex (needs service-account auth) return a clear "not implemented" error. Also deferred: the gRPC bidirectional stream (`serve` is explicitly an experimental HTTP health placeholder).
