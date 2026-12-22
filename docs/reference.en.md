# dsh-rtk-workbench reference

> This document covers 1.3.3; the published version is whatever npm / the GitHub tag says.

Applies to DSH `0.2.x` and `0.3.0-rc.4` (see the declared ranges below; the release target follows `dshTarget`), rtk `1.4.0`, Node `^22.19.0 || >=24`. Restart `dsh web` after installing — a bundle change is not a page refresh.

## 1. Install and verify

```sh
dsh plugin --profile <profile> add dsh-rtk-workbench
```

After the restart:

```
/rtk status     # binary, source, pipeline health, switches, this session's savings
/rtk doctor     # deep check: version, pipeline, a real round trip, recall, trust
/rtk tools      # how each visible tool resolved (canonical / alias / explicit)
```

The `binary` line names the source: `bundled` (shipped with the package), `path` (`rtk` on PATH), or `config`/`env` (explicit override). Resolution order: `rtkPath` → `RTK_BIN` / `DSH_RTK_BIN` → bundled platform package → `rtk` on PATH.

## 2. Commands

| Command | What it does |
|---|---|
| `/rtk status` | Binary and source, probe result, version, recall store, pipeline mode and health, rewrite/compress/awareness switches, patched tools, this session's savings and skip reasons |
| `/rtk stats [--json]` | Full session report: compressions, UTF-8 bytes in/out, net savings (may be negative), legacy-measure marker, time, per tool, rewrites and fallbacks, learned verbs, error counters |
| `/rtk tools` | Tool resolution detail: `canonical`, `alias` (e.g. `ops_bash`), `explicit` |
| `/rtk explain <cmd>` | Why a command would (not) be rewritten: the local pre-filter (dialect, exclude list, circuit breaker, `command`/`builtin`/`exec` skip, Windows grep backslash risk) plus rtk's own `rtk hook check` decision |
| `/rtk doctor` | Item-by-item self-check: binary, `pipeline show/validate/status`, `methods`, `trust`, a `hook claude` round trip, recall |
| `/rtk gain` | Forwards to `rtk gain` — rtk-wide totals, not this session. The plugin appends a note about the known shadow/headline bias in the bundled rtk; keep it until measurements show the bias is gone |
| `/rtk recall <hash\|last>` | Restores elided text in the host process; `last` reuses this session's latest hash or reports the latest spill path without reading it |
| `/rtk on\|off <rewrite\|compress\|ui>` | Toggle; `rewrite`/`compress` apply to this session (`/rtk off compress` isolates a competing result transformer), while `ui` writes the profile config and **persists** across restarts until `/rtk on ui` |
| `/rtk help [topic]` | Command list; `topic` is `pipeline`, `sandbox`, `recovery` or `config` |

The host's ghost hint after `/rtk ` lists only the short syntax `help · status · on/off <switch>`; the table above or `/rtk help` has the full list.

**Web pill and overlay.** In the web GUI the plugin renders one pill in the composer dock row under the input box (beside the host's activity/usage pills) — `saved 12.4k tok · ↓81%` — with the compression and rewrite counts beside it (rewrites only when non-zero) and the guard count only after a rejection. It matches the host's dock readings: no border and no background, the headline in `label-secondary`, the detail in `label-tertiary`; the `·` separator has 6px on each side and uses `separator-primary`, like the official readings. The pill leads with a 14px icon and a state dot; it shrinks when space is short, and narrow viewports converge in three steps: ≤767px drops the compression/rewrite counts, ≤480px keeps only `saved X tok`, and ≤360px collapses the savings headline to icon plus dot (state words such as ready/unavailable/off stay). Three colours: normal, warning (`RTK unusable`, or the injected pipeline fell back), grey (the first probe is initializing, compression is switched off, or the status route never answered); a slow first probe shows `RTK initializing` and turns green after a retry succeeds. Clicking it opens an overlay in this order: health, this session, lifetime, by-tool rows, the last three events, then **Diagnostics** and **Feedback & export**. The health block ends with a "View diagnostics ↓" outlined button that scrolls to the diagnostics block. Diagnostics starts collapsed as `Last check · time` (`Last check failed · time` when the request failed; the date appears when it is not today) and expands to the full text; while running, the button reads "Running self-check…" with a short hint, and a completed or failed run expands automatically while reopening the overlay collapses it again. Its buttons are Run self-check / Clear / Copy check text, and the copied text starts with `Checked at …`. Feedback & export has Copy status JSON, a one-line explanation, and a "Click here to see how to read this data →" inline button that opens a drawer (reading the self-check / what the status JSON is / why it shows 0 / very little / common failures and next steps; Escape or the backdrop closes it). Skip reasons are their own row in the session block, shown with labels and counts (too small 10× / file-search 6× / already marked / payload too large / passive tool / no gain) while the JSON and `/rtk stats` keep the raw keys. The pill is hidden until the first status document arrives, except that a failed first fetch renders a grey `RTK unreachable` pill whose overlay shows the error, so a fail-closed route is visible instead of looking like the plugin never loaded. It can be turned off with `uiPill: false` or `/rtk off ui`; the command writes the profile config and stays off across restarts.

**Zero states and switches.** A session that only rewrites (no compression) shows `N rewrites applied / no compressible output this session` in the pill; "this session" shows `0 compressions · N rewrites` and one of four state notes (compressed / rewrites only / too small / nothing yet). Savings are net estimates from the raw output R to the final model-visible text B, including rewrite/recovery notes; `A = R + rewrite annotation`, and a compressed body replaces the original only when `tokens(A) > tokens(B)`. Rewrite compaction itself is still not counted. A negative net is shown as `cost X extra tok`; old ledgers without `measureVersion` use the old measure and are marked as legacy. Setting `RTK_DISABLED=1` stops automatic rewrites (compression still tries; manual `/rtk` commands are unaffected), and `/rtk doctor` shows `disabled   : RTK_DISABLED=1 (automatic rewrite skipped)`. rtk processes spawned by the plugin default to `RTK_TELEMETRY_DISABLED=1` (telemetry off); rtk in your own shell is unaffected.

**Counter persistence.** Lifetime totals and per-session counters share `<DSH_HOME>/rtk-workbench/stats.json` (format v2): sessions are kept by last activity up to 512 entries and dropped after 60 days; only counts, tool names and timestamps are stored — never command text or output. Writes flush on a 5-second timer, retain failed work for retry, and dispose waits for an in-flight write. `netSavedTokens`/`measureVersion` are new; old ledgers are not recalculated and are marked legacy when loaded. After a host restart, the same conversation's pill resumes its numbers and keeps accumulating. `statsPersist: off` disables both.

The browser half reads one read-only route the host half mounts on the profile's webserver: `GET /api/rtk-workbench/status` (counts and enums only — no command text, output or paths) and `POST /api/rtk-workbench/doctor` (runs the same diagnostics as `/rtk doctor`). Both endpoints sit behind the host's client-connection admission fence — a Host header fence against DNS rebinding, Origin/`sec-fetch-site` same-origin checks, and the signed browser cookie: unauthenticated requests get 401, cross-site or untrusted Hosts get 403, and if that service is missing the route fails closed (401 for everything). `GET /status` accepts `?session=<id>` to serve one session's snapshot (an unknown id answers `session: null`); the browser half learns its session id from the session-scoped slot, refetches immediately on a session switch, and renders "loading" instead of the previous session's numbers while the snapshot key does not match. A headless profile has no webserver, so the route is simply absent there. `/rtk doctor` reports the route's exposure in its `web route` line (authenticated / fail-closed / not mounted).

Example `/rtk status` summary:

```
session    : 12 compressions 48.2 KB → 9.1 KB (-81%, ~9.8k tok saved), 1.4 s, 3 rewrites
skipped    : size 9, scope 4, ptc 3
learned    : rewrite suppressed for ls
lifetime   : 2 831 compressions, ~1.2M tok saved since 2026-11-05
```

## 3. Configuration

Every key can be overridden from `cordis.patch.yml`; values are validated at load time.

| Key | Default | Meaning |
|---|---|---|
| `rtkPath` | `''` | Explicit binary; empty = `RTK_BIN` / `DSH_RTK_BIN` / bundled / PATH |
| `rtkSource` | `auto` | `auto` prefers the bundled binary; `path` resolves through PATH |
| `timeoutMs` | `2000` | Steady-state per-call budget; a timeout means no rewrite and no compression |
| `coldStartTimeoutMs` | `8000` | First-call budget; scanning an unsigned binary takes 2.7–5.8 s on first spawn. The background first probe uses at least 15 s and retries a timeout once |
| `rewriteEnabled` | `true` | Master switch for rewriting |
| `rewriteFallback` | `retry` | Replay the original command when rtk itself failed (rtk failure signatures only) |
| `rewriteSandboxGuard` | `auto` | Windows + confined sandbox skips rewrites (see `help sandbox`); `off` forces them |
| `rewriteSemanticGuard` | `enforce` | Verify the proposal still runs the original command; `off` trusts rtk's stdout. `next build` → `rtk next` is accepted (rtk injects `build`); `python -m pytest` → `rtk pytest` is refused |
| `shellTools` | `['bash','pwsh']` | Names treated as shells for detection |
| `rewriteTools` | `['bash','ops_bash','pwsh']` | Tools eligible for rewriting; `discoverShellTools` also accepts shell-like names |
| `rewriteExcludeCommands` | `['cat','type','bat','less','more','head','tail']` | Command words never rewritten |
| `compressEnabled` | `true` | Master switch for compression |
| `compressTools` | `['*']` | Tools eligible for compression; `*` = every text result |
| `excludeTools` | `[]` | Tools never touched |
| `compressThresholdBytes` | `2048` | Global compression threshold |
| `maxPayloadBytes` | `2097152` | Skip above this (rtk caps hook stdin at 64 MiB) |
| `compressFileTools` | `false` | Also compress file-reading tools (off: the host already bounds them and rtk's cap would truncate requested source) |
| `compressThresholdByFamily` | see below | Per-verb threshold overrides, e.g. `pytest: 512` |
| `spillOriginal` | `auto` | Spill the pre-compression text to session-private storage: `auto` (when rtk recall is unreachable) / `always` / `off` |
| `maxSpillBytes` | `1048576` | Do not spill above this size |
| `statsPersist` | `aggregate` | Persist lifetime and per-session counts (never text) to `<DSH_HOME>/rtk-workbench/stats.json` so both survive a restart (up to 512 sessions / 60 days); `off` keeps them in memory |
| `uiPill` | `true` | Show the savings pill and its overlay in the web GUI; `/rtk off ui` writes the profile config and persists across restarts, `/rtk on ui` restores it |
| `awarenessEnabled` | `true` | Inject the prompt section (only after the probe proves rtk works) |
| `denyEnabled` | `false` | Honour rtk's deny verdict; DSH has no host permission rules, so this stays off |
| `pipelineMode` | `auto` | `auto` respects an existing user pipeline; `plugin-owned` always injects; `user` never injects |
| `annotateRewrites` | `true` | Add the `[rtk] ran:` line |
| `annotateStyle` | `short` | `short` names the bare `rtk <cmd>`; `full` includes the absolute binary path |
| `annotateMinBytes` | `500` | Skip the annotation below this body size |
| `rewriteCacheTtlMs` | `600000` | Reuse one rewrite answer per `cwd + command`; 0 disables |
| `discoverShellTools` | `true` | Treat shell-like tool names as shells even when unlisted |

`compressThresholdByFamily` defaults: `pytest`, `cargo`, `docker`, `git`, `npm`, `pnpm`, `yarn`, `make`, `go`, `mvn`, `gradle` at 512 B; anything else uses `compressThresholdBytes`.

`RTK_DB_PATH` and `RTK_TEE_DIR` are deliberately **not** overridden: the model runs `rtk recall` through the ordinary shell, and redirecting the tee/DB would make recovery impossible.

## 4. What the model sees

- `[rtk] ran: rtk git status` — the command ran in rtk form (`annotateStyle: full` adds the binary path).
- `[rtk] fell back: git status` — rtk could not run; the original command was replayed, and that verb is suppressed for the session.
- `[rtk] <note>` — rtk's own warning, e.g. that a Read output was format-converted and must not be used as an `Edit` `old_string`.
- `[rtk] original saved: <path> — …` — the original text is in session-private spill storage; read or grep it directly.
- `rtk recall <hash>` at the end — rtk's own recovery pointer.
- One static prompt section, registered only after the probe succeeds.

## 5. Recovery

1. `[rtk] original saved: <path>` → read that path (works inside a sandbox).
2. `rtk recall <hash>` → run it in a normal shell, or ask the user to run `/rtk recall <hash>` (the host process is not sandboxed).
3. Know you just compressed something but not the hash → `/rtk recall last` reuses this session's latest recovery pointer (in-memory, lost on restart; with only a spill path it reports the path and does not read it).
4. Neither present and the result looks incomplete → `/rtk doctor` for recall and pipeline state.

## 6. Compatibility

| Component | Version |
|---|---|
| DeepSeek Harness | `0.2.x` and `0.3.0-rc.4` (compatibility ranges; `dshTarget 0.3.0-rc.4`) |
| rtk | `1.4.0` (bundled; `dshRtkVersion`) |
| Node | `^22.19.0 || >=24` |

**Verified hosts.** One row is added or refreshed before every release; the evidence is that commit's gates plus a runtime smoke.

| Host | rtk | Checked | Evidence | Notes |
|---|---|---|---|---|
| `0.3.0-rc.4` | `1.4.0` | 2026-12-22 | 1.3.3-test.1 win32 fat tarball: typecheck + 343 tests + build + manifest 46/docs 14/preview + `verify-host`; headless mock: `pwsh` rewrites `git status --short`; non-rewritten large output 64,137 B → 8,506 B (net 13,908 tok); web route authenticated `200`/`OPTIONS 204`/unauthenticated `401`/cross-origin `403`; `/rtk tools` 34 visible tools via `getAll()`; `/rtk status` shows `patched: pwsh`; `/rtk doctor` bundled rtk 1.4.0, pipeline ok, 31 methods, round trip 189 B, recall reachable; `/rtk recall last` restores the original in the same session | 1.3.3 (GitHub Release, 2026-12-23); L2 completed on the 1.3.3-test.1 candidate |
| `0.2.2-rc.5` | `1.3.0` | 2026-11-30 | 1.3.2 fat tarball: typecheck + 313 tests + build + manifest/docs/preview + `verify-host`; headless rewrite; command-level `/rtk tools` (40 tools, `patched: pwsh`), `/rtk gain`, `/rtk doctor` (bundled rtk 1.3.0, pipeline ok, 31 methods, round trip 189 B, recall reachable); compression `git diff` 49,009 B → 7,448 B | 1.3.2 (released 2026-11-30) |
| `0.2.3-alpha.3` | `1.3.0` | 2026-11-30 | 1.3.2 fat tarball: web/route `200/204/401`; agent rewrite; `/rtk tools` 33 tools via `getAll()` (`patched: pwsh`), `/rtk gain`, `/rtk doctor`; compression 49,009 B → 7,448 B | 1.3.2; L2 smoke only, not a support baseline |
| `0.2.2-rc.5` | `1.2.1` | 2026-11-27 | typecheck + 293 tests + build + manifest 46/docs 14/preview + `verify-host`; local tarball smoke: authenticated `200` JSON, unauthenticated `401` JSON, `OPTIONS 204` | 1.3.1 (released 2026-11-27) |
| `0.2.3-alpha.2` | `1.2.1` | 2026-11-27 | upstream source check (alpha.1 removed `requestRejection`, handler gained the Peer argument); local L2 B-step: 1.3.1 tarball answered `200` JSON with a cookie and `204` for `OPTIONS`; an unauthenticated call is a host `401 plain`; not a full machine acceptance | 1.3.1; alpha.3 later completed L2 in 1.3.2 (smoke only) |
| `0.2.2-rc.5` | `1.2.1` | 2026-11-24 | typecheck + 285 tests + build + manifest/docs/preview + `verify-host`; `0.2.2-rc.5` / `0.2.2-rc.3` dual baseline; Windows x64 test tarball smoke-pack + user acceptance | 1.3.0 (released 2026-11-24) |
| `0.2.2-rc.3` | `1.2.0` | 2026-11-15 | typecheck + 256 tests + build + manifest/docs/preview + `verify-host`; `0.2.2-rc.3` / `0.2.1-rc.5` dual baseline; npm main and Windows fat tarball `smoke-pack` | 1.2.0 (released 2026-11-15) |
| `0.2.2-rc.3` | `1.2.0` | 2026-11-14 | typecheck + 235 tests + build + manifest/docs + `verify-host`; Windows x64 and Linux arm64 (dsh-go) acceptance | 1.1.2 |
| `0.2.2-rc.1` | `1.2.0` | 2026-11-13 | typecheck + 225 tests + build + manifest/docs + `verify-host`; web profile acceptance | 1.1.1 |
| `0.2.2-rc.1` | `1.2.0` | 2026-11-12 | typecheck + 220 tests; `build-vendor` on 5 platforms + checksums; benchmark re-run | 1.1.0 |
| `0.2.2-rc.1` | `1.1.0` | 2026-11-05 | typecheck + 200 tests; `smoke-pack`; maintainer desktop smoke | 1.0.0 target |
| `0.2.1-rc.5` | `1.1.0` | 2026-11-03 | typecheck + 145 tests; Windows 11 smoke | 0.2.0 target, historical |
| `0.2.1-rc.3` / `rc.4` | `1.1.0` | 2026-11-01 | M0 headless findings (exit codes, hook round trip, sandbox) | 0.1.x line, historical |

**Declared ranges.**

| Field | Range | Meaning |
|---|---|---|
| `engines.dsh` | `>=0.2.0-0 <0.3.0-0 \|\| >=0.3.0-0 <0.4.0-0` | Host lines the plugin loads on (0.2 and 0.3; excludes 0.4 prereleases) |
| `@deepseek-ai/dsh-tools` (peer) | `>=0.2.0-0 <0.3.0-0 \|\| >=0.3.0-0 <0.4.0-0` | Tool runtime contract |
| `@deepseek-ai/cordis` (peer) | `^4.0.2` | Plugin/context runtime |

Check a host: `node scripts/verify-host.mjs` (detect the installed one), `--host-version <ver>` (a specific version), or `--self-test` (exercise the range matcher); it validates `engines.dsh` and the peer ranges and exits non-zero on a mismatch.

"Verified" means that commit's gates pass and the maintainer installed the packed tarball into a clean profile, restarted the host, and ran `/rtk status`, `/rtk doctor`, one rewrite and one compression; it does not claim every platform × sandbox × co-install combination.

The matrix describes the plugin's *observable* behaviour. "skipped" usually means
a refusal before spawning (too small, file/search, already marked, payload too
large, passive tool); `noop` means rtk was tried and judged the change not worth
it, and still counts as a skip. An rtk that cannot start, times out, or returns
an unparseable body is counted under `errors`, not as a compression or a skip.

| Environment | Rewrite | Compress | Recover | Notes |
|---|---|---|---|---|
| Linux x64/arm64 native | full | full | full | Preferred: bash native, rtk native, store writable |
| macOS x64/arm64 native | full | full | full | Same as Linux; the unit suite runs on macOS in CI, and both macOS binaries are smoked by the `binary` jobs |
| Windows + `danger-full-access` | full | full | full | Verified on the maintainer's machine; `ls`/`grep` rewrites work |
| Windows + `workspace-write` | **skipped** | full | spill | The host denies rtk its child process (`os error 5`); `rewriteSandboxGuard: off` forces and will fail |
| Windows + `read-only` | **skipped** | full | spill | Same denial; nothing is writable |
| Windows + `wsl.exe` as the shell backend | unsupported | partial | spill | Windows `rtk.exe` is invisible inside the distro; set `rewriteTools: []` |
| DSH inside WSL (Linux host) | full | full | full | Treated as Linux |

`spill` means the original text is saved through the host's spill store and named in the result when rtk's own recall is unreachable.

**Coexistence.** Shell tools republished under another name (e.g. an `ops_` prefix) are recognised through the alias table and `discoverShellTools`; rewriting calls the tool's own `execute`, so the owning plugin's sandboxing still applies. The compression listener always awaits `next()` first; when downstream really replaced `content` (structural block comparison, not mere array identity or an equal rebuilt array), this layer neither compresses nor rewrites it again. It only prepends a separate `[rtk] ran:` block when the uncompressed body reaches `annotateMinBytes`, increments the `observed` count in `/rtk status`, and never names the plugin. If another plugin keeps replacing our `execute` wrapper, the plugin stops re-wrapping after three attempts and reports it under `skipped`. Results already replaced by the host spill policy carry a marker and are not compressed again. `RTK_CONFIG_DIR` is only set for the plugin's own spawns (and only in `plugin-owned`/`auto`); the user's `config.toml` and `filters.toml` are never overridden.

**Co-installation matrix.** "Cannot" means both plugins claim the same host seam and only one can be active.

| Co-installed plugin | Result | What to do |
|---|---|---|
| Shell-executor replacements (`dsh-rtk`, `dsh-bash-rtk`, `dsh-pwsh-rtk-rewrite`) | Cannot coexist: each replaces `ctx.shell`, which the host allows once per context | Pick one; disable the others |
| `dsh-rtk-bridge` (also wraps `execute`) | Both try to own the wrapper; one stops re-wrapping after three attempts and reports `skipped` | Prefer one rewriter; check `/rtk status` |
| `dsh-router-ext-rtk` (short-circuits `tools/execute`) | Its rewrite runs first; this plugin sees an `rtk` prefix, skips rewriting, and still compresses the result | Safe, single rewrite |
| `dsh-token-saver` (trims in `tools/post-execute`) | Safe: its trimming markers are recognised and this layer leaves the text alone | No double trimming |
| `billion-context` (folds old dialogue, ACP markers) | Safe: ACP-marked content is skipped | None |

**Semantic guard.** Before executing a proposal, the plugin checks that every rewritten segment still carries the original command: a plain prefix (`git status` → `rtk git status`), a `gradle` → `gradlew` mapping, a `next build [args]` → `rtk next [args]` mapping (rtk's `next` always injects the `build` subcommand, so no argument is lost), a `read` mapping whose path and line window survive, or an rtk insertion inside a transparent wrapper (`env`/`timeout`/`time`/`nohup`/`nice`/`uv run`/`nocorrect`/`noglob`; wrapper parameters and the inner command must survive token for token (whitespace is normalized), and `command`/`builtin`/`exec` are never accepted). Compound commands are assembled per segment: a rejected segment stays verbatim, an accepted one uses the rtk form (`command grep … && git status` → `command grep … && rtk git status`). Patch producers (`git diff`, `git show`, `git log -p`, `git stash show -p`) are not rewritten when the next pipeline stage consumes their stdout: rtk answers with a summary table, so `head`/`grep`/a script would read different bytes; the segment stays verbatim while the rest of the command still follows the rules above. On Windows a `grep` segment containing backslash escapes is deferred locally (rtk 1.4.0's MSYS argv drops backslashes; upstream #5579, remove once #5580 ships in a stable engine). A proposal that dropped a token — including `pnpm lint` → `rtk lint` — is refused, the original command runs, and the call is counted under `guard` in `/rtk stats`. `/rtk explain <command>` shows the verdict and names the mapping that proved equivalence. Rejected rewrites still get post-execute compression on their output.

**Token figures.** The estimator prices ASCII-dense characters at 0.25 tokens each and CJK/full-width forms at 0.6; the byte delta is never a proxy. `savedTokens` covers only the compressed body; `netSavedTokens = tokens(R) − tokens(B)` prices the raw output R to the final model-visible text B (including rewrite/recovery notes, and may be negative); `measureVersion = 2` marks this basis, and old ledgers are not recalculated. Size statistics use UTF-8 bytes (`Buffer.byteLength`); compression/annotation thresholds keep their existing trigger semantics in 1.3.3. Every surface — `/rtk stats`, `--json`, the pill, the overlay, the benchmark script and the README — reads the same set of functions. It is an estimate, not provider billing.

**Version policy.** Platform subpackages share the main package's version and record the bundled rtk version; a DSH upgrade re-runs the compatibility check against the new tag before release. The reference rtk source should match the bundled binary's release tag (currently bundled `1.4.0`; the read-only `references/` checkout is unchanged in this round), never `develop`.

## 7. Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| `rtk is not usable` | Missing binary or timeout | Check the `probe` line; allow the cold start; set `rtkPath` |
| Compression never fires | Below threshold, skipped by scope, or pipeline fell back | `/rtk stats` for `skipped`; `/rtk doctor` for `validate`/`pl status` |
| `compress : on` but zero savings | Injected pipeline failed and rtk fell back to `rtk:default` | The `pipeline` line and the `compress` warning; `/rtk doctor` |
| A command fails unexpectedly | rtk could not spawn the real command | The sandbox guard already skips these; turn `rewriteSandboxGuard` back on |
| `rtk recall` reports a store error | Sandboxed shell | Ask the user for `/rtk recall`, or read the spill path |
| One verb keeps failing | The environment cannot run it | It is tripped; see the `learned` line |
| A rewritten command looks like a different command | rtk's proposal dropped an argument (`python -m pytest` → `rtk pytest`) | The semantic guard runs the original; see `guard` in `/rtk stats` and `/rtk explain <cmd>` |
| Results look changed by someone else | Another result transformer | The `observed` line; compare with `/rtk off compress` |
| The pill never appears | Headless profile (no webserver), the route failed to mount, or the UI switch is off | `/rtk status` still works; check `uiPill` and `/rtk on ui` |
| `platform pkg: none for …` in `/rtk doctor` | rtk publishes no build for this platform (e.g. Windows arm64) | Point `rtkPath` at an rtk on PATH or inside WSL, or use a different plugin |

## 8. Known limitations (host differences, not missing work)

- DSH has no PreToolUse command-rewrite hook; a plugin can only wrap tool execution.
- DSH has no `RTK.md` include; a static prompt section replaces it.
- `rtk session` / `discover` / `learn` read Claude Code history and have no DSH counterpart.
- rtk's deny rules read `~/.claude` permissions; DSH has no such rules, so deny stays off.
- A Windows confined sandbox cannot let rtk spawn the real command, so rewriting is unavailable there (compression still works).
- `fish` wrapping, `rtk init` claiming DSH, and the Windows-with-WSL backend are unsupported.
- The pill and overlay exist only in the web GUI; headless and CLI surfaces use `/rtk status`.
- Token figures are an estimate with a fixed heuristic; no provider tokenizer is available offline.

## 9. Design notes

- The plugin wraps `ToolDefinition.execute` rather than re-dispatching, so registry signal fusion and accounting are preserved.
- It treats rtk as a pure function (`rtk rewrite` in/out strings, `rtk hook claude` in/out JSON); DSH has no hook to install.
- The pipeline is plugin-owned via `RTK_CONFIG_DIR`, and `auto` removes that override when the user's pipeline already compresses.
- A failed rewrite is replayed as the original command and that verb is suppressed, so a broken environment degrades to a normal command.
- Compression scope follows the call shape (file/search results stay untouched), downstream-replaced content is skipped, the original is spilled when rtk recall is unreachable, and final notes are included in the net-gain gate.
- Session counters and the aggregates are both persisted in `<DSH_HOME>/rtk-workbench/stats.json` (v2): the newest 512 sessions are kept by last activity and dropped after 60 days; counts only, never command text or output.
- Savings accumulate as R→B net estimates (the old body-only field is kept; legacy ledgers are marked) and sizes use UTF-8 bytes; not provider billing.
- The browser half writes nothing: it reads one read-only route, renders, and disposes its poll and styles with the plugin lifecycle.
- A Windows confined sandbox skips rewrites up front because rtk cannot spawn the wrapped command there; compression is unaffected.
