# freecode handover

**Reviewed:** 2026-12-12 · **Branch:** `main` · **Source baseline:** `7c37f1a` · **Release:** `0.1.20`

This replaces the June 13 handover for `feat/tier-a-parity` at `c92ae08`. It describes the current source, later fixes, and remaining work. The December review covers source and automated checks; it does not repeat the earlier live model experiments.

## 0.1.20 security and Windows fixes · 2026-12-12

Docker's `workspaceSource` now defaults to `copy`. Existing Docker users should check toolchain availability and review the [migration and patch instructions](README.md#workspace-access-and-reviewing-edits). Only `bind` provides direct project visibility and immediate host writes. `workspace` controls write access separately. The approval preview, model instructions and `/doctor` report the chosen boundary.

Single-process inspection now queries only the requested PID and loads the built-in PowerShell modules directly. Tree inspection still verifies parent links. Docker normalizes Windows short paths before checking the workspace. The Windows job runs the native consent fixture and focused startup, Shell, subprocess, approval and portable sandbox tests. Each native stage has its own time limit and timing output. Transient Windows locks receive bounded cleanup retries. CI action pins are full commits, checkout credentials are disabled, and the Docker job pulls the digest in `.github/docker/Dockerfile`. Dependabot proposes weekly action and image updates.

Local validation on Windows with Bun 1.3.13 completed with **1,246 passed, 10 skipped and 0 failed across 157 files**. Typecheck and dependency audit passed. A frozen install with scripts disabled made no changes. Docker was unavailable locally. [CI for the source baseline](https://github.com/Plicerin/freecode/actions/runs/49031945310) passed all five jobs, including 151 Windows tests, all ten real Docker cases, and Node 20 and 22 package checks.

## 0.1.19 approval fixes · 2026-12-12

Updated builds ignore blanket Shell and Bash grants. Session and saved command approvals match the complete execution preview and monitored repository snapshot. This also applies to verification and Docker. The separate repository-trust decision still supports future edits. Host commands can still exercise the logged-in user's authority.

Saved permissions and trust are checked at reuse and again before dispatch. A short exclusive lock protects each store update. An interrupted writer can leave a lock file, as described in the README. Independent session grants remain process-local. Restart older installations after upgrading. The 0.1.18 approval notes below describe that release.

## Run and verify

Use Bun 1.3.13, the version pinned in CI:

```bash
bun install --frozen-lockfile
bun audit
bun run typecheck
bun test --timeout 30000
bun run src/cli.tsx --provider mock
```

The 0.1.19 Windows suite recorded **1,235 passing tests and 9 skipped opt-in Docker integration tests across 155 files**. Sixteen startup regressions cover lazy package imports, blocked/failed MCP initialization, stable turn tool lists, queued initial prompts, pending-server cleanup and splash input/timer behavior. Forty process-consent/audit regressions cover explicit approval, reusable-grant rejection, bypass, PID/executable/tree changes, cancellation, raw stop commands, audit persistence/redaction and a native disposable child process. Eight thinking-disclosure regressions cover hidden rendering, streaming retention, selection, paging, terminal controls, keyboard bindings, resumed inspection and viewport accounting. Coverage includes 30 additional Shell/process/log/runtime regressions, 33 approval-scope/headless regressions, 43 memory-cache/streaming/compaction regressions, 27 context/model-capability regressions and the existing 35 verification/budget regressions. `verification-coverage.test.ts` covers per-file membership, monorepos, TypeScript inheritance/references, shell and hook edits, check-induced mutations, acceptance failures, and incomplete tracking. `execution-budget.test.ts` covers shared descendants/cycles/workflows, cost reservations and partial usage, deadlines, approval cleanup, retries, compaction, and settings validation. The CRLF end-to-end fixture now executes the edited function instead of checking the runtime version.

The December maintenance update makes icon assertions use the active icon set. Set `FREECODE_ICONS=ascii|unicode|nerd` to select a mode; `TERM=dumb` selects ASCII unless overridden.

Earlier icon-maintenance validation on Windows, 2026-12-08 (before the security regressions below):

| Check | Result |
|---|---|
| `bun test --timeout 30000`, default `TERM=dumb` / ASCII icons | 906 passed, 0 failed |
| Full suite with `FREECODE_ICONS=unicode` | 906 passed, 0 failed |
| `tests/consult.test.ts` and `tests/resume-display.test.ts` with `FREECODE_ICONS=nerd` | 11 passed, 0 failed |
| `bun run typecheck` | Passed, no TypeScript errors |

Release validation on Windows, 2026-12-09: `bun test --timeout 30000` passed all 985 tests across 142 files; `bun run typecheck` passed with no TypeScript errors. These checks use local fixtures and mocked providers, not live billable model requests.

Unreleased hardening validation on Windows, 2026-12-09: **1,016 passed, 0 failed across 145 files** (31 added regressions); typecheck passed; frozen lockfile install made no changes; `bun audit --json` reported no advisories. The Node bundle built successfully; a clean local tarball install passed startup/mock/budget smoke checks on Node 22.23.1 and npm production audit reported zero vulnerabilities. The subsequent CI run at `921cf29` passed the full suite, typecheck, audit, and Node 20/22 package checks.

Docker sandbox validation on Windows, 2026-12-09: **1,034 passed, 9 skipped, 0 failed across 147 files**; typecheck passed. The 18 portable sandbox regressions passed. The Node bundle built and startup/mock/budget smoke passed on Node 22.23.1. The 9 live Docker tests were skipped because Docker is unavailable locally; all nine live containment tests and cleanup passed in [Ubuntu Docker CI at `921cf29`](https://github.com/Plicerin/freecode/actions/runs/48357192944).

Version 0.1.16 was published from release commit `350a6a1` (tag `v0.1.16`). [Release CI](https://github.com/Plicerin/freecode/actions/runs/48364406539) passed the suite/typecheck/audit, all nine live Docker containment tests plus cleanup, and clean package checks on Node 20 and 22. The npm artifact SHA-1 is `55b1051c70a3d3e5bf0396fcd1151d65e4343d68`. A fresh install from the published npm registry passed startup/mock/budget smoke checks on Node 22.23.1 and production audit reported zero vulnerabilities. The website now advertises 0.1.16 and the opt-in Docker boundary.

Source runs load the current checkout on the next invocation. The npm package runs the Node bundles in `dist/`; `bun run build:exe` produces a standalone binary. Changes to source require rebuilding those artifacts before using them.

## Context budgets and model support — v0.1.17

The current source replaces the long startup instructions and duplicated tool descriptions with a compact required core. Optional environment/project/skill context is budgeted and reports shortening; recalled memory has a separate bounded share. Required custom/mode/sandbox instructions and complete tool schemas remain intact. Oversized infrastructure gets an actionable startup-overhead error instead of blaming a greeting or suggesting `/new` will fix it.

`estimateRequestTokens` accounts for the full converted Zod or raw MCP schemas, descriptions, system and included memory, message/call/result metadata and image allowances. Agent trimming, retry fitting, UI fallback estimates and USD reservations use this accounting. Reply caps are reduced to the remaining estimated context, including after a server reports a smaller window on the first turn. Provider-required OAuth identity text is included once before context and USD estimation, and Anthropic thinking cannot enlarge an explicit output cap. Automatic and manual compaction requests are bounded to the model window. Estimates remain heuristic; provider tokenizers, chat templates and image costs differ.

The selected Ollama model is checked through `/api/show` and `/api/ps` before agent generation. Known text/tool/vision incompatibility is explicit; unknown metadata is not guessed from names. Loaded context overrides an optimistic configured window. Metadata requests reject redirects, have a two-second deadline and honor task cancellation; capability forwarding survives both rate limiting and shared execution budgets. Other providers retain server-error handling, including actionable unsupported-tool errors. More provider-specific metadata support and cold-model context discovery remain open.

`request-context.test.ts` adds regressions for compact core safety, optional context limits, large MCP and Zod schemas, greeting/input/history overflow diagnoses, reply caps, first-turn context recovery, summary fitting, wrapper forwarding, metadata failures/cancellation and unsupported tool/vision models. Existing prompt safety and cancellation tests remain enforced. These changes are included in npm 0.1.17; source users must rebuild local bundles, and global installs must upgrade to receive them.

Honcho connectivity and storage/readback do not establish derived cross-session recall. A meaningful live memory test must wait for derivation (short exchanges may wait for token batching), restart the reader without its local cache and verify the recalled fact. Deriver/model failures can leave a healthy API with no derived memory; inspect its processing logs before claiming recall works.

Context update validation on Windows, 2026-12-09: `bun test --timeout 30000` passed **1,065 tests**, skipped **9** live Docker tests (Docker unavailable locally), and failed **0**, across **148 files**. `bun run typecheck`, `npm run build`, and `node scripts/smoke-package.mjs` passed on Node 22.23.1. A live Ollama metadata check rejected a completion-only model before generation (zero generation requests). The built-in core measured about 646 estimated tokens; optional context and schemas add to the complete request. The Windows sandbox deadline fixture now waits for executable-handle release during cleanup while retaining its strict timeout assertions. No live coding-quality claim follows from these checks.

## Memory cache, streaming usage and compaction — v0.1.17

Local fallback cache keys now hash the normalized backend endpoint (protocol/host/port/base path), workspace, human peer, project and API-key identity. Matching identities can reuse last-known-good recall across restarts; endpoint, peer, project, workspace and credential changes cannot reuse that entry. Legacy workspace/project-only entries fail closed and are removed on the next successful write. The cache is plaintext and has no new retention or encryption policy. Remote project assistant peers remain shared as before.

`ContextTracker` separates request-local deltas from cumulative costs. Agent attempts emit request boundaries, so an output-only update no longer erases input and a new tool turn/retry resets the gauge. Cached read/write tokens count toward context; OpenAI and Gemini adapters split cached prompt tokens from uncached input. Thinking is included in output, not counted twice. Usage-free UI estimates use only the latest request's output; exact tokenizers and broader billing metadata remain open.

Summary sizing includes the provider prefix before estimating space. Summary requests opt into strict finish-reason validation in Anthropic, OpenAI-compatible and Gemini adapters; EOF and an OpenAI DONE marker alone cannot establish successful completion. Empty, truncated, filtered, errored, disconnected, tool-requesting and cancelled summaries are rejected without replacing history. Automatic failures are visible. Separate hard trimming can still occur to fit a request and is reported. Bounded summary input keeps the beginning/end and can omit the middle, so this is not lossless compaction.

Regressions in `memory-cache.test.ts` exercise actual temporary disk caches with fresh store instances and mocked backend failures; `streaming-compaction.test.ts` exercises split Anthropic SSE usage, consecutive tool turns, cached OpenAI/Gemini usage, prefixed budgeted summaries and incomplete provider streams. No live Honcho derivation or billable model request is part of these tests. Honcho API health still does not establish derivation; the observed deriver credit exhaustion needs a deployment/billing fix. Durable failed-write retries remain open.

Validation on Windows, 2026-12-09: `bun test --timeout 30000` passed **1,108**, skipped **9** live Docker tests (Docker unavailable locally), and failed **0**, across **149 files** (1,117 tests total). `bun run typecheck` passed. `npm run build` and `node scripts/smoke-package.mjs` passed on Node 22.23.1, including startup, flags, mock execution and budget exit status. These fixes are included in npm 0.1.17.

## Security update

Endpoint trust now rejects project-selected origins unless user settings, an explicit endpoint choice, or a user-remembered local endpoint authorizes them. This protects saved/environment API keys, OAuth tokens, and context sent through keyless local providers. Provider requests reject redirects and require HTTPS for remote credential endpoints. User settings use `trustedProviderOrigins`, keyed by provider.

File read/write roots default to the project; scope checks resolve symlinks and block common credential/configuration paths. Tools recheck at execution. Attachments and recursive searches follow the same scope; web destinations and search-provider APIs can be limited with `permissions.webOrigins`, including redirect hops. Auto mode honors tool confirmation metadata. Explicit bypass disables tool scopes but keeps provider endpoint trust.

Approvals contain a frozen snapshot of complete validated arguments, with paged rendering and escaped terminal/bidi controls. Grants identify a file/search root, WebFetch origin, or exact command/external/search call. Version 0.1.17 persists only scoped read grants and ignores old tool-wide keys; current source additionally supports explicit saved project-tool grants as described below. Headless/background runs never synthesize consent: required confirmation fails closed unless an existing saved approval or explicit bypass authorizes an ordinary tool. ProcessStop always requires interactive one-time approval.

Regression coverage: `endpoint-trust.test.ts`, `scoped-permissions.test.ts`, `approval-preview.test.ts`, and `headless-permissions.test.ts`. See the README's endpoint trust and access scopes section for configuration and the shell/hook/MCP boundary.

## Dependency and execution hardening — v0.1.16

The current checkout upgrades Zod to 4 and `diff` to 8, migrates record schemas and provider JSON Schema conversion, removes unused gRPC dependencies (the server is still an HTTP placeholder), and refreshes patched transitive packages. A `shell-quote` override keeps the development lockfile patched without forcing incompatible `ws` major versions. CI now audits the full dependency tree. These changes were committed in `23fe4f3` and are included in version 0.1.16.

Bash and all verification routes now require repository trust followed by exact-command approval in manual/auto mode. Trust binds the canonical root to a monitored content fingerprint; persistent trust is user-owned. Version 0.1.17 shell grants stay in memory and include that fingerprint; the current-source project/tool choices below explicitly authorize broader reuse. Pre-dispatch checks reject changed contents/directories. Automatic checks, goal acceptance checks, and manual `/verify` use the same path; absent security context and noninteractive confirmations fail closed. Explicit bypass skips those gates.

`subprocess` user settings provide named environment forwarding and foreground timeout ceilings. Bash, verification, hooks, and MCP use filtered environments and shared process-tree cleanup. Manual `/verify` has Esc cancellation; checks have a 120-second default timeout. Tool inputs, workflow collections, and MCP protocol buffers are bounded. See README for exact limits, opt-ins, and trust revocation.

New regressions live in `repository-trust.test.ts`, `subprocess-security.test.ts`, and `dependency-security.test.ts`; approval-preview and verification-coverage tests also exercise the real agent dispatch/gate paths. Coverage includes separate trust/command denial, remembered grants and changed scripts, persistence/corruption, review-time edits, cancellation, environment stripping/forwarding, timeout ceilings, owned descendant shutdown, oversized protocol/tool inputs, and malformed patch parsing.

Trust is not a complete attestation of ignored files, installed dependencies, symlink targets, or external code. Approved commands, user hooks, and MCP servers still have OS-user privileges; environment filtering does not hide credential files. Escaped descendants, already-exited parents, and intentional background jobs require stronger lifecycle/OS containment. Hooks/MCP startup is authorized by user configuration, not the repository-trust gate. Native OS backends remain open; the opt-in Docker backend described below adds subprocess isolation.

## Docker sandbox — v0.1.16

`subprocess.sandbox` now supports strict `off`/`docker` policies. The Docker backend requires a cached immutable Linux image, a local engine, seccomp and working cgroup resource controls. No automatic image pulls, remote contexts, arbitrary Docker flags, extra host mounts, or host fallback are permitted. Commands use Linux `/bin/sh`; project files mount at `/workspace`. The image supplies the toolchain, not the Windows host.

The shared async launcher covers Bash, verification, lifecycle hooks and stdio MCP. It pins the project root, isolates Docker client configuration and child environments, rejects workspace IPC/escaping links, applies a read-only container root plus nonroot/no-new-privileges/capability restrictions, and caps CPU, memory, PID count and tmpfs. Setup is cancellable within deadlines. Owned containers are removed on completion, cancellation and shutdown; sandboxed background Bash is refused. MCP calls fail closed after a sandbox-policy change until the app restarts. Approval previews and `/doctor` expose the configured boundary.

The sandbox covers subprocesses. Host file and web tools retain their own permissions. The staged workspace filters project ignore rules, Git metadata, known credential names and links. It cannot identify secrets embedded in ordinary source files. Successful Shell edits to eligible text files produce an optional manual patch. Verification, hooks and MCP discard changes on exit. Direct bind mode exposes the entire project. Neither mode limits workspace disk writes by quota. Network defaults to off. Runtime vulnerabilities, daemon failures and abrupt termination remain risks.

`sandbox-copy.test.ts` covers staging and patch application. `docker-sandbox.test.ts` covers launcher policy and cleanup, including a compiled stand-in. The ten opt-in tests in `docker-sandbox.integration.test.ts` require a real engine in Ubuntu CI. They cover the filtered copy, direct mounts, networking, resource limits, read-only workspaces, hooks, verification, cancellation, MCP, the authorization guard and host IPC. Earlier nine-test results predate the copy change.

## v0.1.17 release — 2026-12-09

Published from `a2ccb58`, tagged `v0.1.17`. This packages all changes since 0.1.16: improved terminal owl rendering, compact startup context and complete request estimates, clearer overflow errors and Ollama capability checks, plus the isolated local cache, streaming-usage and compaction fixes above. [Release CI](https://github.com/Plicerin/freecode/actions/runs/48458513420) passed tests/typecheck/audit, Node 20/22 package checks and live Docker containment/cleanup. Local validation passed 1,108 tests with nine Docker tests skipped.

The published registry artifact matches the locally tested tarball exactly (SHA-1 `9b7e04cce7c9d37c734bdbfbd8841cd7ff55e0a3`). Clean tarball and registry installs passed Node 22.23.1 startup/mock/budget smoke checks and production audits. npm latest was 0.1.17 when that release was published. The website install commands and feature/limit descriptions now match this release; no live model-quality or Honcho derivation claim follows from release validation.

## Approval scopes and repeated prompts — 0.1.18

The A/Y report was traced to narrow resource/exact-command grants, shell authorization keys that include the monitored content fingerprint, and queued decisions that had already checked grants before an earlier prompt resolved. Changing commands or editing C# files could therefore prompt again even after the older A choice. The old keypress description also implied a wider lifetime than the grant provided.

The REPL now shows Y once, R resource/exact command for this session, S this tool/project for this session, and P this tool/project saved across restarts. Read resources retain A for saved resource approval; the older A exact-call shortcut remains compatible without being advertised as broad shell consent. Repository trust has separate snapshot and project choices; S/P project trust explicitly includes future edits. Individual command approval is still separate. A serialized cancellable decision gate makes waiting parallel calls recheck the latest grants and prevents cancelled waiters from overtaking an active prompt.

Versioned project-tool grants bind the canonical root, tool name and, for Bash, subprocess/sandbox policy. Legacy bare tool keys remain ignored. Policy narrowing, sensitive files, escaping links, different projects/tools, the denylist and pre-dispatch content/directory checks remain enforced. Broad Bash consent authorizes arbitrary host commands, not confinement to that directory. Saved project trust authorizes future monitored contents; it is distinct from snapshot trust and never implies a Bash grant. Headless/background runs load saved grants but cannot create approval. Failed saves are visible.

`/permissions` lists current/saved tool grants and trust. `/permissions revoke <tool|RepositoryTrust|all>` removes standing approvals for this project, including saved state for future launches. Other running instances retain in-memory decisions until restarted. Tests cover different commands, intervening C# edits, restart, canonical aliases, revocation, cross-project/tool isolation, scope/symlink/policy restrictions, queued decisions, cancellation, persistence failure, real tool/verification dispatch and saved headless consent. These changes ship in 0.1.18. The development-build validation below predates publication.

Validation on Windows, 2026-12-10: the final full suite passed **1,133**, skipped **9** opt-in live Docker tests, and failed **0** (1,142 tests across 150 files). Typecheck passed. The inline-eval Node startup fixture intermittently returned a null spawn status on Windows. It now uses a file-backed entry script with an explicit spawn-error assertion while preserving the Node 18 rejection check; the isolated test and final full run passed. A packed Node development build passed startup/mock/budget smoke checks and a zero-vulnerability installation audit. A real REPL fixture in DesktopCopilot ran two distinct harmless echo commands after one project-trust/session choice and one Bash/session choice; the second command required no prompt. `/permissions` listed both grants and `/permissions revoke all` cleared them. The fixture used an isolated home and loopback provider without billable model calls. The approval-only local build was `0.1.18-dev.0+local-approvals`; the later shell build is documented below; npm was still 0.1.17 at that validation, and running sessions need a restart to load the fix.

## Shell contract and runtime evidence — 0.1.18

The DesktopCopilot transcript showed Unix `find` flags, malformed `/C:/...` drive paths, quoted executable strings mistaken for launches and double-quoted nested PowerShell variables expanded by the outer shell. It also showed foreground GUI `dotnet run` timeouts, unsupported claims that the app was still running, and FileRead denial of the harness's own background log. The active process predated the installed updates; older session logs did not identify provider/model/build or the effective translated command.

The advertised built-in is now Shell. Legacy Bash calls, the createBashTool API and hook matchers remain compatible; actual tool events/approvals use the resolved identity. Shell identity is shared by prompt guidance, tool description, approval plan and execution. Unix/Docker uses explicit /bin/sh; Windows uses the selected PowerShell executable. Required startup guidance includes native path, quoting and invocation examples. Conservative diagnostics operate on top-level commands while preserving quoted examples/script data. Approval previews and result/session metadata carry original/effective command and actual executable/boundary; no arbitrary path correction is attempted.

Known .NET GUI runs require explicit background execution. Timeout/cancellation feedback states that process-tree termination was requested; background startup reports unknown application readiness. Background logs are newly stored under a canonical-project hash in user shell-logs. Only FileRead receives a bounded, descriptor-validated read exception for the same project's regular single-link log files. Empty read roots, cross-project access, symbolic/hard links and file-tool writes remain blocked. Legacy unscoped bg-bash logs are not auto-migrated or granted access.

Provider-attempt events record build version, provider/model, planned limits, tools, shell and system hash without storing the raw system prompt in that event. REPL and headless tool-result events preserve redacted metadata. This is runtime evidence, not a guarantee of model correctness. Existing running processes must be restarted; no active user session or application is terminated by installing the update.

Shell validation on Windows, 2026-12-10: **1,163 passed, 9 opt-in live Docker tests skipped, 0 failed**, across **151 files** (1,172 tests). Typecheck passed. The local development build `0.1.18-dev.1+shell-contract` passed clean Node startup/mock/budget smoke checks and installation audit (zero vulnerabilities), and was installed globally. The Node startup fixture now uses an asynchronous child process after the Windows synchronous timeout path intermittently returned ETIMEDOUT immediately under suite load; Node 18 rejection and production-startup assertions remain.

The user explicitly approved one bounded live OpenRouter check with LFM `liquid/lfm-3-1.7b:free`. In an isolated home with memory disabled and manual once-only approvals, the model called canonical Shell with `$PSVersionTable.PSEdition; Get-Location`. PowerShell 7 executed the original command unchanged, exited 0, returned Core and the DesktopCopilot directory, and recorded complete runtime/execution metadata. OpenRouter then rate-limited the follow-up response; the configured $0.03 estimated-cost cap stopped retries. This establishes successful native command dispatch, not a complete conversational response or broad model-quality evaluation. No project files or running user applications were changed by the check; the pre-existing conversation process was left running and must be restarted to load the updated harness.

## Runtime and packaging

The npm CLI requires Node.js 20 or newer, matching Ink 6. Package metadata, the Node build target, startup shim, and installers enforce the same minimum. Version 0.1.17 includes endpoint trust, scoped permissions, verification coverage, shared execution budgets, dependency fixes, repository/verification execution approval and opt-in Docker sandboxing, plus the context, memory, usage, compaction and terminal rendering updates above. Provider/model compatibility and billing estimates retain the limits documented in the README.

## Current behavior

freecode is a coding agent built with TypeScript, Bun, and Ink/React. It provides an interactive REPL, headless/background runs, provider adapters, file and shell tools, permissions, MCP over stdio, subagents, skills, plugins, workflows, and project-scoped Honcho memory.

- **Providers:** Anthropic, OpenAI-compatible services, Gemini, local servers, and an explicit mock provider. Bedrock and Vertex return unimplemented-provider errors.
- **Verification:** content snapshots detect shell, file-tool, subagent, and hook mutations, including failed commands that wrote files. Every changed file needs relevant checks: TypeScript input membership, nearest-package plans, or explicit `verificationRules`. Mixed uncovered assets stay unverified. `acceptanceChecks` add task-root checks. `on` uses quick checks, `strict` uses full checks, and failed checks feed back into at most three gate attempts. `/verify` runs full checks on demand.
- **Agent-run checks:** the ledger recognizes `npm run tauri:build`, `cargo build`, and other build/test/lint commands. A later edit invalidates earlier agent-run check results. Failing checks take precedence over passing siblings in the confidence badge.
- **Goals:** `/goal` checks coverage of all changes across cycles, runs affected full checks and acceptance commands, and refuses verified completion for uncovered files. Failed checks trigger another fix cycle. The default cycle cap is **0 (uncapped)**; `FREECODE_GOAL_MAX` sets an optional positive cap. Interrupt and no-progress checks still apply.
- **Budgets:** optional `executionBudget` limits estimated USD, wall-clock milliseconds, tool/check calls, and provider requests. Agent descendants, retries, compaction, and verification share the parent account; entire goals and parallel workflows retain one account. Background jobs inherit limits but have separate accounts. Exhaustion cancels cooperative work and makes headless tasks fail. See the README for settings, CLI flags, and accounting limits.
- **Local startup:** an empty initial response gets one silent retry. A second empty response produces an error. Regression coverage lives in `tests/cold-load-retry.test.ts`.
- **Tool-call compatibility:** `filterTextToolCalls` parses known text-form calls from content and reasoning streams, removes parsed markup, and deduplicates structured/text twins. Parsing defaults on for local/aggregator providers and off for the native structured-tool providers listed in `text-tool-call.ts`. `FREECODE_PARSE_TEXT_TOOL_CALLS=0|1` overrides the gate. Recovered calls follow the tool permission and schema checks.
- **Editing:** `FileEdit` accepts `diff` as an alias for `unifiedDiff` and can derive the path from the diff header.
- **Discovery:** manual `/scan` discovers Ollama and llama-server endpoints across localhost, LAN, and Tailscale candidates. A server/model picker switches the session and remembers the selected endpoint for the working folder.
- **Loop protection:** guards stop degeneration, eight consecutive executed-tool failures, and ten consecutive identical executed-tool calls. Output truncation produces a notice; the loop does not inject an automatic continuation prompt.

## Changes to the old unfinished-work list

| June handover item | Current state |
|---|---|
| Cold-load retry not written | Implemented with one retry and tests for persistent emptiness and abort. |
| Tauri/Cargo build commands not recognized | Implemented in `recognizeCheckCommand`, with agent-check regression tests. |
| Contradiction and overclaim warnings missing | Implemented after the handover, then removed in `190c59d` on July 19 because prose heuristics produced noisy warnings. The factual ledger and confidence badge remain. |
| Revert the `recoverTextToolCall` loop patch | Superseded by the provider-gated streaming parser. Evaluate native tool calls against this parser with a controlled server/model experiment; do not apply the old blanket revert recommendation. |
| Pickers cannot be unit-tested | Pure picker logic has unit coverage. Interactive keyboard and rendering flows still need integration coverage. |

`src/agent/overclaim.ts` and its contradiction/overclaim tests no longer exist. The old roadmap's references to them describe historical behavior.

## Remaining work

1. **Measure local-model coding capability.** The June handover records an Opus 4.1/OpenRouter Tauri build and failures with 14B Ollama models. The repository has no checked-in follow-up establishing whether Devstral or a coder model served through `llama-server --jinja` can complete the representative task. Those historical observations do not establish current model capability. Record the model, server version, template, request, edits, tool results, final diff, and independent build/test outcome.
2. **Extend verification integrations.** Content tracking and all-file membership checks have shipped. Add dependency-graph checks, framework-specific asset mapping, and browser acceptance tasks as needed. Custom rules declare coverage; they do not measure it. Snapshots omit ignored/generated/sensitive files and symlinks, are limited to the task root and 10,000 files / 64 MiB, and prevent verified confidence when incomplete. Standalone workflows still need post-run verification. Passing checks cannot establish every requested behavior.
3. **Add interactive REPL coverage and reduce coupling.** `src/commands/repl.tsx` remains about 3,000 lines. Model filtering/windowing, transcript restoration, paste handling, and approval helpers have tests; keyboard-driven picker and goal orchestration flows need integration coverage.
4. **Validate container isolation across platforms and complete lifecycle handling.** Docker isolation is opt-in; live local Docker validation and Windows/macOS container CI remain open. Native OS backends and crash-proof container leases are not implemented. Bash and verification default to 120 seconds; user `subprocess.timeoutMs` caps foreground Bash/hooks and sets verification deadlines, up to 600,000 ms. Long builds need a larger timeout and sufficient shared budget. Persistent servers/watchers should use `runInBackground:true`. Cancellation is cooperative, and detached processes can outlive a task. USD uses bundled estimated pricing, not an invoice guarantee; utility commands and separate background accounts are outside a running task's account.
5. **Complete optional integrations as needed.** Bedrock requires SigV4 signing, Vertex requires service-account authentication, and `serve` remains an HTTP health placeholder without gRPC/protobuf streaming. MCP supports stdio; HTTP/SSE transport remains planned.

CI is configured to run dependency audit, typecheck and tests on Ubuntu, plus packed-package smoke checks on Node 20 and 22. Focused Windows tests run separately. Full Windows and macOS coverage remain open. See [ROADMAP.md](ROADMAP.md) for other deferred features and reliability work.

## Architecture map

| Area | Source |
|---|---|
| Streaming, tool execution, retries, verification, ledger | `src/agent/loop.ts` |
| Repository trust and process environment/tree controls | `src/permissions/repository-trust.ts`, `src/utils/subprocess.ts` |
| Affected-package plans and per-file check membership | `src/agent/verify.ts` |
| Content-based mutation inventory and shared budget accounting | `src/agent/change-tracker.ts`, `execution-budget.ts` |
| Text-form tool parsing and provider gate | `src/agent/text-tool-call.ts` |
| Goal prompts/status; REPL orchestration | `src/agent/goal.ts`, `src/commands/repl.tsx` |
| Provider requests and streaming | `src/providers/openai-compat.ts`, `anthropic.ts`, `gemini.ts`, `registry.ts` |
| Loaded context detection and endpoint discovery | `src/providers/local-context.ts`, `server-discovery.ts` |
| Configuration, per-folder provider/model/endpoint memory | `src/config/loader.ts`, `last-session.ts` |
| Project orientation and tool definitions | `src/agent/environment.ts`, `src/tools/registry.ts`, `src/tools/` |
| Confidence, icons, pure picker helpers | `src/tui/confidence.ts`, `icons.ts`, `model-picker.ts` |
| Project memory and scope | `src/memory/` |

## Next experiment

Start with a representative edit/build task and a known native-tool configuration. Capture `freecode probe` output to establish what the server returns. Compare the same task with text-tool parsing disabled and enabled, inspect the diff, and run independent checks. Keep compatibility changes tied to reproducible failures. The removed prose-warning heuristics should not return as unfinished-work defaults.

## Collapsed model thinking (0.1.18)

Reasoning-channel output is hidden behind a one-line `▶ Thinking` disclosure during streaming and in settled/resumed transcripts. `Ctrl+O` toggles a bounded, scrollable viewer for the latest block; `/thinking [n]` selects older blocks, and Escape or `/thinking hide` closes it. Approval prompts and pickers keep priority, while Ctrl+T retains the tasks binding. Disclosure uses keyboard controls; mouse clicking is not implemented. Hidden paragraphs consume only the label's viewport space. Full reasoning, including partial interrupted output, is saved through the existing redacted session-event writer and restored for inspection without adding it to model conversation history. Ordinary answer prose is not reclassified as reasoning.

Thinking-disclosure validation on Windows, 2026-12-10: **1,171 passed, 9 opt-in live Docker tests skipped, 0 failed**, across **152 files** (1,180 tests). Typecheck passed. An isolated offline SSE fixture emitted 35 reasoning paragraphs; the terminal showed only the disclosure plus the answer, Ctrl+O opened the bounded viewer, Page Down navigated, and Escape and `/thinking hide` closed it. The redacted session log retained the final paragraph. The local development package is `0.1.18-dev.2+thinking-disclosure`; Node 22 startup/mock/budget package smoke checks passed and the production dependency audit found zero vulnerabilities.

## Process-stop consent and approval evidence (0.1.18)

The DesktopCopilot session audit showed two model-issued forced terminations following diagnostic questions and false GUI-running claims based on a CLI process. ProcessStop is now a dedicated prepared tool: a trusted inventory supplies the approval preview and a one-shot runner. Y/N-only approval precedes dispatch even in bypass mode; reusable grants are ignored/refused. The Windows backend rechecks PID/start time/executable and descendant membership, then retains native handles before checking identity and issuing close/kill requests. Graceful close and no descendants are defaults. Harness/immediate-parent targets, unavailable identities, sandbox use, and unsupported platforms fail closed. All handles are disposed, and partial/native results avoid claiming confirmed exit. Recognizable raw Shell stop/service/shutdown commands are blocked at command preparation and audited at execution authorization. This is a conservative recognizer, not a complete shell/parser or sandbox; arbitrary host code can still bypass string recognition.

Approval events capture request IDs, complete previews, raw selected decisions, reuse/bypass/auto-safe sources, and denied/cancelled/error outcomes through the existing redacted session writer in REPL/headless runs. Repository-trust prompts share that writer. Audit failure stops authorization; the local log is not tamper-proof. Historical sessions lack this evidence.

The separate DesktopCopilot repository no longer launches Copilot with `--allow-all`. Its unattended fallback exposes only view/glob/grep, explicitly denies shell/write/url, disables MCPs and project instructions, and removes inherited blanket-approval variables. Native voice skills remain available; generic action execution through the fallback is restricted until it has a structured approval broker. See that repository's SECURITY.md and offline LaunchPolicy.Tests.

Process-approval validation on Windows, 2026-12-10: **1,211 passed, 9 opt-in Docker tests skipped, 0 failed**, across **153 files** (1,220 tests). Typecheck passed. Native stop verification used only a disposable Node child created by the test; no existing user application was stopped. DesktopCopilot passed 15 offline launch-policy checks and built successfully with zero warnings/errors into an isolated output directory. The local freecode development package is `0.1.18-dev.3+process-approval`; published npm was still 0.1.17 at that validation.

The offline bundled-CLI check in an isolated bypass session showed the fixed executable/PID/start-time/force/descendant summary, only Y/N choices, a successful denial with no process stop, and correlated requested/resolved audit entries containing the verified identities. Native startup/mock/budget package smoke checks passed; the staged production dependency audit reported zero vulnerabilities.

## Responsive startup (0.1.18)

The UI no longer awaits MCP startup before rendering. Repl subscribes to manager snapshots and shows live connecting state; only complete connected tool lists are published. Existing turns retain their captured tools, while new connections join later turns. `--prompt` waits for the initial connections to resolve, preserving its prior complete-tool-list behavior; Escape cancels it. Pending clients are registered before awaiting initialization, duplicate starts share one attempt, and removal/shutdown drains RPC promises, closes pending/connected clients and prevents late publication. The startup splash is 600 ms, ends on input, and cancels both frame and settle timers. Static transcript prefixes remain append-only.

The Node builder now emits main.js plus hashed ESM chunks and cleans only its checked generated chunk directory. npm files include cli.js, main.js and chunks, excluding standalone executables. The existing Node >=20/production-React shim is retained. Version/help do not import terminal/schema/tool dependencies. REPL git/benchmark commands and the diff, fast-glob and Turndown libraries load on use; newly asynchronous tool imports recheck cancellation before work. No dependency versions changed.

Startup regressions cover a blocked MCP handshake with a usable UI, complete initial --prompt tools, manual turns while pending and after connection, exit cleanup of the fixture server, input settling the splash, pending-client deduplication/removal/failure, and help/version with an ESM loader that rejects eager heavy imports. Packaged tests use an isolated home, mock provider, disabled update checks and local MCP fixtures; they do not send model requests.

Startup validation on Windows, 2026-12-10: **1,227 passed, 9 opt-in Docker tests skipped, 0 failed**, across **155 files** (1,236 tests); typecheck passed. The staged Node 22.23.1 package passed startup/help/mock/budget smoke checks and its production dependency audit found zero vulnerabilities. Local package version is `0.1.18-dev.4+startup`; npm was still 0.1.17 at that validation.

Measured with the configured DesktopCopilot project and vision MCP server: the usable terminal appeared at 1.16 s versus the earlier 2.13 s trace. Node --version fell from 1.24–1.46 s to 0.141–0.142 s in two before/after runs. These are local observations, not performance guarantees; cold filesystem/dependency loading can still cost more. Honcho/MCP continued in the background. No model requests were sent during profiling, and its verified empty session was removed.

The packed 0.1.18-dev.4 tarball included all 32 lazy chunks and no standalone executables. A clean tarball installation passed Node startup/help/mock/budget smoke checks. It was installed globally as 0.1.18-dev.4+startup; all 34 installed dist files matched the validated staged build. Restart existing freecode processes to use it.

## 0.1.18 release preparation — 2026-12-10

Release target 0.1.18 consolidates the approved Shell/permission/process, thinking and startup changes at c85cdad. [CI for that source](https://github.com/Plicerin/freecode/actions/runs/48666610730) passed the full suite, audit, typecheck, Node 20/22 packed installations and live Docker containment/cleanup. The follow-up fixes a platform-specific capitalization assertion while requiring the complete timeout warning on PowerShell, POSIX and Docker. Local Windows validation passed 1,227 tests with nine opt-in Docker tests skipped; no running user application was stopped by validation. The final release archive is built after the release metadata commit so its baked source identity matches that commit. Older development-build notes above are historical validation snapshots.

## 0.1.18 publication confirmed — 2026-12-10

`@vrocket/freecode@0.1.18` is published with the npm latest tag from release commit `792bde9` (runtime `0.1.18+792bde9`). Registry SHA-1 `144e34585eed7eefb61fdd8b33b29ac2652ce156` and SHA-512 integrity match the validated tarball exactly. A clean registry installation passed Node 22.23.1 startup/help/mock/budget smoke checks and production audit reported zero vulnerabilities. All 32 lazy ESM chunks are present. [Release CI](https://github.com/Plicerin/freecode/actions/runs/48669231462) passed tests, typecheck, audit, Node 20/22 packed-package checks and live Docker containment/cleanup. The website now pins the published version and states the startup, reasoning, approval and process-control limits.
