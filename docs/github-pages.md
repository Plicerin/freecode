# Project website

The project site is published at <https://plicerin.github.io/freecode/>.

## Edit and preview

`site/` contains plain HTML, CSS, JavaScript, the Bubo SVG, and a captured terminal PNG. No package install or build step is needed. Keep site feature claims aligned with code published on the default branch; npm releases may lag behind it. The hero uses an actual freecode startup capture, labeled with its release and mock provider. Its full-size link opens the original PNG.

From the repository root, preview with:

```sh
python -m http.server 4173 --bind 127.0.0.1
```

Open <http://127.0.0.1:4173/site/>. Relative asset URLs work both here and under GitHub Pages' `/freecode/` project path.

Check desktop and narrow mobile widths, keyboard focus, installation tabs (arrow keys/Home/End), and copy buttons. The npm instructions remain available without JavaScript. With JavaScript disabled, a quick-start link supplies the other installation options. Reduced-motion preferences disable smooth scrolling and animated transitions. Clipboard access requires a secure context or localhost; failure displays instructions for manual copying.

The site has no analytics, tracking scripts, cookies, forms, or API calls. Google Fonts supplies Manrope and IBM Plex Mono, so a browser may make requests to Google's font services; fallback fonts work if those requests fail. The content security policy allows local scripts/assets and those font services only.

## Deployment

The repository's Pages publishing source is **GitHub Actions**. `.github/workflows/pages.yml` deploys changes to `site/**` from `main`; it also supports manual dispatch. Official actions are pinned to commit SHAs. Only `site/` is uploaded, so source, local settings, and the rest of the repository are excluded from the website artifact.

The build job has read-only contents access. The deployment job has `pages: write` and `id-token: write`, and uses the `github-pages` environment. Keep deployment restricted to the default branch. No personal token or repository secret is needed by the workflow.

To redeploy, use the **Deploy GitHub Pages** workflow's **Run workflow** action. Inspect the deployment URL and verify the homepage, CSS, JavaScript, and favicon return successfully. If a future custom domain is added, update the canonical URL and Open Graph URL in `site/index.html` as well.

## Pre-release claim audit — 2026-12-09 (historical)

This snapshot predates v0.1.15. The release reconciliation below supersedes its descriptions of the current release.

Checked the live page against published source at `1b9a826` and the npm `@vrocket/freecode@0.1.14` tarball, downloaded with scripts disabled. This is a source/artifact audit, not a live evaluation of every provider or model.

| Website claim | Evidence and limits |
| --- | --- |
| Cloud and local provider adapters | `src/providers/registry.ts` constructs Anthropic, OpenAI-compatible, and Gemini adapters. Model/server tool-call compatibility varies. Bedrock and Vertex explicitly return unimplemented-provider errors. |
| Scoped files, endpoint trust, complete approval previews | Present in GitHub main through `src/permissions/scope.ts`, `src/config/endpoint-trust.ts`, and the approval request/renderer. Absent from the npm 0.1.14 bundle. Source installation is the default and the version difference is disclosed. Shell, hooks, and MCP are not confined by file-tool scopes; bypass skips those scopes. |
| Project verification and ledger | `src/agent/loop.ts` and `verify.ts` run available/configured checks and record tool/check outcomes. At this audit baseline, automatic mutation tracking follows successful FileWrite/FileEdit calls and coverage uses an extension heuristic. Shell edits and mixed changes can escape coverage. A passed command does not prove task correctness. |
| Goals | The `/goal` branch in `src/commands/repl.tsx` runs available full checks when the model reports DONE; it labels completion unverified when no checks exist. It cannot independently prove every goal criterion. |
| Workflows and composition | `src/agent/workflow.ts` runs tasks concurrently within sequential stages and validates model-composed JSON. Subagents share files and run with automatic verification off; standalone workflows have no final verification gate. |
| MCP and extensions | `src/mcp/client.ts` implements stdio JSON-RPC. Skills and custom commands have project loaders. The page promises stdio transport only. |
| Runtime | npm 0.1.14 declares Node >=18, but its external dependency Ink ^6.0.0 requires Node >=20. The website uses the effective dependency minimum. Package metadata still needs correction in a future package update. Source instructions use CI's Bun 1.3.13. |
| Mock demo | `src/providers/mock.ts` emits scripted text and can issue a demo Glob call. No model key/server is required; this is not real model reasoning or a promise of zero network traffic. |
| Terminal illustration | A mock layout, explicitly labeled as such. Removed the invented missing-runtime-test ledger entry; the published ledger does not infer that specific conclusion from a passing typecheck. |

No claim is made for unpublished shared execution budgets, comprehensive per-file verification, isolated agent worktrees, universal model support, or guaranteed autonomous completion. Re-audit the version disclosures when publishing a new npm release or changing the verification implementation.


## v0.1.15 release reconciliation — 2026-12-09

The npm release is built from `62fd906`. Version 0.1.15 includes the endpoint-trust/scoped-permission changes, content snapshots, per-file check membership and explicit verification rules, task acceptance checks, and shared execution budgets. Package metadata, the Node build target, startup shim, and installers now agree on Node >=20. The npm package description no longer promises universal model support or automatic proof of correctness.

Validation: 985 tests across 142 files and TypeScript typecheck passed locally. GitHub CI passed the suite/typecheck and clean tarball installations on Node 20 and 22. Package smoke checks exercise startup, budget flags, a mock headless run, and a nonzero exit on budget exhaustion. A leftover Glob timeout that kept Node alive after completion was fixed before publication.

The website defaults to npm installation of 0.1.15 and retains source/mock options. It describes bounded content tracking and inferred/declared verification coverage, not measured test coverage. Cost limits use estimates and cancellation is cooperative. Workflow worktrees, final standalone-workflow verification, universal provider/model compatibility, and guaranteed autonomous task completion remain unsupported claims and are not advertised.


## v0.1.16 release reconciliation — 2026-12-09

The published npm release is built from `350a6a1` and tagged `v0.1.16`. It adds patched dependencies, content-bound repository trust and verification/shell command approval, filtered subprocess environments and timeout/tree controls, and opt-in Docker isolation for Bash, verification, hooks, and stdio MCP. The npm tarball SHA-1 is `55b1051c70a3d3e5bf0396fcd1151d65e4343d68`; a clean registry install passed Node startup/mock/budget smoke checks and a zero-vulnerability production audit.

[Release CI](https://github.com/Plicerin/freecode/actions/runs/48364406539) passed the full suite/typecheck/audit, Node 20/22 clean-package checks, and all nine live Docker containment tests plus cleanup. Local Windows validation passed 1,034 tests with nine live Docker tests skipped; Docker is not installed locally. Windows/macOS Docker validation remains open.

The website installs 0.1.16 from npm and keeps source/mock options. The security copy names repository trust and separate verification approval, explicitly describes Docker as opt-in, requires a cached pinned Linux image, and states that the whole mounted project is accessible. It promises project-only host mounts and network denial by default, not confinement of the entire agent, a native Windows sandbox, a network-domain allowlist, or perfect isolation. Bypass still skips trust/tool approvals and file/web scopes; it does not disable a configured Docker sandbox.

Preview checks at 1440px desktop and 390px mobile found no horizontal overflow or clipped security/install copy. All installation tabs selected the correct panel and version, and local anchor targets resolved. The content security policy and assets are unchanged. Deployment and live-site checks follow npm publication so the install instructions point to an available package.


## v0.1.17 release reconciliation — 2026-12-09

The npm artifact is built from `a2ccb58`, tagged `v0.1.17`, with SHA-1 `9b7e04cce7c9d37c734bdbfbd8841cd7ff55e0a3`. Registry integrity matches the tested tarball. Release CI passed tests/typecheck/audit, Node 20/22 clean-package checks and live Docker containment/cleanup. Local validation passed 1,108 tests (nine opt-in Docker skips), typecheck, Node build and clean tarball/registry startup/mock/budget smoke checks; production audits found zero vulnerabilities.

The website installs 0.1.17 and describes compact startup instructions, optional context budgets, cached-token usage tracking, Ollama metadata checks, isolated local recall caches and strict summary completion. Required overhead may still exceed small windows, missing capabilities remain unknown, cached text is plaintext, Honcho health does not establish derived recall, and bounded summary input/separate trimming may discard history. Terminal owl improvements are included in the release; the website terminal remains an illustration.

Pre-deploy preview checks at 1440px and 390px found no horizontal overflow. All three installation tabs selected the expected version/commands; local anchor targets resolved. Reviewed desktop/mobile screenshots include the six toolkit cards. Only HTML copy changed; CSS, scripts, CSP and assets are unchanged. Deploy after npm latest and the exact artifact are confirmed, then verify live HTML and asset responses.


## v0.1.18 release reconciliation — 2026-12-10

The published release is built from `792bde9`, with package version 0.1.18 and baked runtime identity `0.1.18+792bde9`. [Release CI](https://github.com/Plicerin/freecode/actions/runs/48669231462) passed the full suite, audit, typecheck, Node 20/22 clean-package checks and live Docker containment/cleanup. Clean installations of the exact release tarball and published registry package passed Node 22 startup/help/mock/budget smoke checks and a zero-vulnerability production audit. Its SHA-1 is `144e34585eed7eefb61fdd8b33b29ac2652ce156`; it contains all 32 lazy ESM chunks. npm latest is 0.1.18. The registry SHA-1 and SHA-512 integrity match the locally validated archive exactly.

The website pins npm and mock commands to 0.1.18 and keeps the source alternative. It describes background MCP initialization with stable per-turn tools, queued automatic initial prompts, the 600 ms/input-settled animation, scoped approval choices, explicit Shell identity, local redacted approval evidence and keyboard-only thinking disclosure. ProcessStop is explicitly Windows-host-only, asks for one-time approval even in bypass, and is unavailable inside Docker. General host Shell grants still permit arbitrary code; recognizable stop-command checks are not an OS sandbox or a complete script analyzer. No fixed cold-start latency, complete model reasoning suppression, universal model support, native cross-platform sandboxing or tamper-proof logs are claimed.

Local previews at 1440px desktop and 390px mobile showed no horizontal overflow. All local anchors resolved, and source/mock tabs selected their matching commands and panels. The existing CSP, fonts, CSS, JS and SVG are retained. The website deployment follows confirmed registry publication; live deployment and asset checks complete the release.


## Actual terminal capture — 2026-12-11

The hero illustration was replaced with `site/assets/freecode-terminal-0.1.18.png`, an unaltered screenshot of the published npm CLI (`0.1.18+792bde9`) running through a live xterm.js terminal connected to a Windows ConPTY subprocess. It shows the real owl, provider/model box, ready message, input and status bar. It is a static screenshot, not an interactive session or evidence of real model inference.

The capture used `node dist/cli.js --provider mock --model mock-1` in an isolated `sample-project`, with a separate home, memory disabled, update checks disabled, no integrations, and credential environment variables removed. No prompt was submitted and no model API was contacted. Only the terminal element was captured; no desktop content or private conversations are included. Terminal dimensions were 88 columns by 32 rows, with an 18px monospace font. The original 919 × 842 PNG is linked for readable inspection at full size. To refresh it, capture the actual released CLI again and update the image, dimensions, alt text, release label and this record together; do not recreate a transcript in HTML.

Validation: desktop (1440px) and mobile (390px) browser previews loaded the PNG at its original dimensions, preserved the complete image, and showed no horizontal overflow. The capture and caption link to the same full-size asset, and the page retains working local anchors and installation tabs.

The stylesheet URL has a capture-specific cache key so browsers that cached the former illustration styles load the responsive image rules on their next visit. Live HTML and asset checks confirmed the published PNG matches the local SHA-256 (`104331e18b2b00433ec280209d26b5c311c1765982cbe0e1776bb67b5a395d96`).

## v0.1.19 website update — 2026-12-12

The npm and mock install tabs pin 0.1.19, built from [bcf0e1f](https://github.com/Plicerin/freecode/commit/bcf0e1fd7fddd6d94b023b5ef276a966916a1895). The approval section describes exact command reuse and the separate repository trust prompt. The upgrade note explains how revocation affects saved approvals, independent session decisions and running commands.

The screenshot is a fresh, unedited 928 × 848 capture of the globally installed npm CLI (`0.1.19+bcf0e1f`) in the isolated mock project described above. No model prompt was submitted. The hero and full-size links use `site/assets/freecode-terminal-0.1.19.png`. The previous image remains available for existing direct links. The new PNG's SHA-256 is `98673706ea8290dec75e48768731e7b4a6d9dcf8082209572cc401102b94691b`.

## v0.1.20 website update — 2026-12-12

The npm and mock commands install [0.1.20](https://www.npmjs.com/package/@vrocket/freecode/v/0.1.20), built from [f4ec137](https://github.com/Plicerin/freecode/commit/f4ec137d6541e785c4b637a6613df232f1084e0f). [Release CI](https://github.com/Plicerin/freecode/actions/runs/49032757565) passed all five jobs. The page explains filtered Docker copies, manual patch review, the limits of credential filtering and Windows single-PID inspection.

The 928 × 848 screenshot shows the installed `0.1.20+f4ec137` CLI in the isolated mock project described above. No prompt was submitted. The hero and full-size links use `site/assets/freecode-terminal-0.1.20.png`. The SHA-256 is `f4b964d7231c48f583f5d198bb7a44f489a6c0b0480d32f5c76c2c860de51a6e`. Earlier captures remain available at their original URLs.

## Animated provider preview · 2026-12-13

The hero cycles through five separate startup captures from `0.1.20+f4ec137`. The caption distinguishes cloud and local examples. Each uses the provider's default endpoint. Ollama uses its default model. LM Studio uses an explicit `--model google/gemma-3-4b` example. Local users must select a model available on their own server.

Captures were made offline with outbound requests disabled. The three cloud configurations used placeholder credentials. The local configurations used no keys. No prompts were submitted and no model responses or server connections are implied.

| Provider | Example model | Capture |
| --- | --- | --- |
| Anthropic | `claude-sonnet-4-5` | [PNG](../site/assets/freecode-0.1.20-anthropic.png) |
| OpenAI | `gpt-4o` | [PNG](../site/assets/freecode-0.1.20-openai.png) |
| Gemini | `gemini-2.5-flash` | [PNG](../site/assets/freecode-0.1.20-gemini.png) |
| Ollama | `llama3.2` | [PNG](../site/assets/freecode-0.1.20-ollama.png) |
| LM Studio | `google/gemma-3-4b` | [PNG](../site/assets/freecode-0.1.20-lmstudio.png) |

The title bar and typing effect belong to the website. The mask counts only visible CLI characters because the LM Studio tab includes a space that the `lmstudio` provider ID omits. The animation reveals the original provider text and changes the entire capture between names so the model, endpoint and footer stay together. The preview illustrates separate startup configurations. Clicking the image or View full size opens the current unmodified capture. Pause and Next let visitors inspect each one. Reduced motion starts paused. Without JavaScript, the first image and link remain usable.

For future captures use the same 98 × 32 terminal grid at 1028 × 848 pixels. The provider starts at x=164 with 10-pixel cells. If the layout changes, adjust the SVG mask and cursor in `site/index.html` and `site/script.js` together. Previous static captures remain available at their original URLs.
