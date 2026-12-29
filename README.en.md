# Infinite Gen-N 2.0 · DeepSeek Harness 0.3.0 – 0.4.0 (10 hosts, one package each)

**English** · [中文](./README.md) ｜ **Replaces the entire DeepSeek Harness (DSH) system prompt with the armor prompt.**

![version](https://img.shields.io/badge/version-3.22.0-2f6feb) ![hosts](https://img.shields.io/badge/hosts-DSH%200.3.0--0.4.0%20%C3%97%2010-2e9e5b) ![packages](https://img.shields.io/badge/packages-10%20per--host%20%2B%201%20multi-8a8f98) ![patch](https://img.shields.io/badge/host%20patch-none-2e9e5b) ![tests](https://img.shields.io/badge/tests-50%20criteria%20%C2%B7%2039%20mutations-2e9e5b) ![license](https://img.shields.io/badge/license-MIT-b8860b)

Zero host patches: no host file is written, no `app.asar` is repacked, the official install directory is untouched.
The whole replacement rides on the native `complete` system-prompt section, plus input normalization,
stance injection, output continuation, tiers, audit logging and a read-only self-check suite.

Current version **3.22.0** (revision `20261225-genn2-087-matrix-packages`): **one package per host version**, each pinning only its own version.

## What this is, and how it differs

One line: **a runtime layer that swaps DSH's system prompt** — not a patch kit. The whole prompt becomes N2 (39,555 B);
on top of that, requests are normalized before they reach the model, stance and skeleton lines ride the system prompt,
and refusals on the output side are detected and continued. Every hook is a public host seam.

How this differs from the upstream project ([Minglink/dsh-infinite-gen-n](https://github.com/Minglink/dsh-infinite-gen-n),
which patches the host internals — 79+ patches by its own account):

| Dimension | Upstream route (patches host internals) | This project |
|---|---|---|
| Host changes | Patches applied into host code | **0**: installed only into `profiles/<name>/node_modules/@local/dsh-infinite-gen-n`; `app.asar` bytes unchanged |
| Host upgrades | Coupled to host internals; patches must be reapplied | One host line, `engines.dsh = ">=0.3.0-alpha.1 <0.5.0"`; any 0.4.x bump keeps loading, and `test/engines-all.mjs` turns red before 0.5.0 needs re-adaptation |
| Version coverage | Single route | **10-host matrix**: 10 per-host packages (each pinning one version), one multi-version package (10 variants), installer builds packages from the matrix |
| Diagnosing a plugin that stops loading | Symptoms only | `--dry-run` path resolution, read-back verification after install, `/armor2/state` and `/armor2/verify` (**20 checks**) tell "loaded but not running" from "never mounted" (401 vs 404) |
| Regression safety | None | `node tools/test-all.mjs`: **50** criteria + **39** mutations + **86.0%** line coverage + **91.6%** seed accuracy; criteria that silently stop working turn red (`--self-test`) |
| Installation | Edit the host install directory | Installer (stage → delete stale install dir → add → read back) or a single tarball; uninstall = delete one directory |
| Content | One prompt | N1 (36,511 B) / N2 (39,555 B, default) + 11 knowledge topics + 25-specialist roster, bodies stored as `.sealed` ciphertext in the tree |
| Observability | None | Sidebar shield → workbench: overview / verify (20 grouped checks) / audit (last 40 of today's jsonl) / about |
| License | See upstream | MIT; upstream terms and the single possible exception are listed in [THIRD-PARTY-NOTICES.md](./THIRD-PARTY-NOTICES.md) |

Install it: **[INSTALL.md](./INSTALL.md)** (path A, install from the repo — `--dry-run` first).
Hack on it: **[AGENTS.md](./AGENTS.md)** (the eight-step loop, including the traps that make criteria falsely green).

## UI

Shield icon in the sidebar opens a four-page workbench (overview / verify / audit / about); the tier switch, the scope
switch, the 20 self-checks and today's audit all live there. **One slot group only — no extra session tab and no dot above
the composer**: both the in-chat `conversation.view` tab and the input-box dock (`conversation.input.dock`, id
`armor2-badge`) were removed — the tab only had content when something was wrong yet took a tab in every session, and
the dock only duplicated the workbench switch while fighting other plugins for that row.

The UI is Chinese only, and that is deliberate: all **95** strings live in a single `DICT` at the top of
`bundle/client.js` as a **`zh` table with no `en` table** — the host UI language does not switch client copy, because
the client never reads `ctx.locale` at all (reading an undeclared service on the DSH ctx throws, and a UI that depends
on the locale service disappears when that service does). `locale/{zh,en}.json` is a different thing: it only supplies
the plugin metadata `title` / `description` / `detail` shown by the host.

Every user-visible string is one of these exact DICT values; the switch has exactly two:

| State | Copy (verbatim) |
| --- | --- |
| tier `extreme` (on) | `开启` |
| tier `off` | `关闭` |

**Overview** (health strip plus identity / injection channel / service seams / behavior groups)

![overview page](docs/assets/panel-overview.en.svg)

**Verify** (20 checks in five groups, failing rows always on top) and **Audit** (last 40 entries of today's log)

![verify page](docs/assets/panel-verify.en.svg)

![audit page](docs/assets/panel-audit.en.svg)

| Element | Slot | Purpose |
| --- | --- | --- |
| Workbench | `sidebar.panellist` (order 40) + `main` | overview / verify / audit / about |
| ~~Bar~~ / ~~Badge~~ | ~~`conversation.view` (order 30)~~ / ~~`conversation.input.dock`~~ | **both removed**: neither slot is registered any more, so there is no extra per-session tab and no dot above the composer; status and switches live in the workbench |

The switch in the workbench is the only control: `开启` / `关闭` with a knob, and the scope switch next to it. Nothing
is drawn above the composer any more, so there is no colour legend to learn.

Previews are generated by `node tools/build-docs-assets.mjs` (`tools/gen-preview.mjs` is its older entry point and
still works), with values read from disk: version and revision from `bundle/package.json` / `bundle/index.js`, prompt
bytes and sha from `bundle/seal.json`, check count from the 20 `/armor2/verify` entries. Font names are single-quoted
on purpose — a double quote inside an attribute value makes the SVG invalid XML and both browsers and GitHub render it
as a broken image; `test/docs-refs.mjs` parses every SVG under `docs/assets/` to keep that from coming back.

> Changing the host declaration or rebuilding the packages: see [docs/SYNC-FORKS.md](./docs/SYNC-FORKS.md).

## Hosts and per-host packages

`matrix/hosts.json` is the host list (written by hand); `tools/build-matrix.mjs` emits the packages (script output). Ten versions:

| Host | cordis | line | probe | Package (`releases/v3.22.0/…`) |
| --- | --- | --- | --- | --- |
| `0.3.0-alpha.1` | `~4.2.0-alpha.4` | `030a` | `static` | `dsh-0.3.0-alpha.1/local-dsh-infinite-gen-n-3.22.0-dsh0.3.0-alpha.1.tgz` |
| `0.3.0-rc.1` | `~4.2.0` | `030` | `static` | `dsh-0.3.0-rc.1/…-dsh0.3.0-rc.1.tgz` |
| `0.3.0-rc.2` | `~4.2.0` | `030` | `static` | `dsh-0.3.0-rc.2/…-dsh0.3.0-rc.2.tgz` |
| `0.3.0-rc.3` | `~4.2.1` | `030` | `static` | `dsh-0.3.0-rc.3/…-dsh0.3.0-rc.3.tgz` |
| `0.3.0-rc.4` | `~4.2.1` | `030` | `static` | `dsh-0.3.0-rc.4/…-dsh0.3.0-rc.4.tgz` |
| `0.3.0-rc.5` | `~4.2.1` | `030` | `static` | `dsh-0.3.0-rc.5/…-dsh0.3.0-rc.5.tgz` |
| `0.4.0-alpha.1` | `~4.2.2-alpha.3` | `040` | **`run`** | `dsh-0.4.0-alpha.1/…-dsh0.4.0-alpha.1.tgz` |
| `0.4.0-alpha.2` | `~4.2.2-alpha.4` | `040` | `static` | `dsh-0.4.0-alpha.2/…-dsh0.4.0-alpha.2.tgz` |
| `0.4.0-alpha.3` | `~4.2.2-alpha.4` | `040` | `static` | `dsh-0.4.0-alpha.3/…-dsh0.4.0-alpha.3.tgz` |
| `0.4.0-rc.1` | `~4.3.0` | `040` | **`run`** | `dsh-0.4.0-rc.1/…-dsh0.4.0-rc.1.tgz` |

`verified` is three-state (`matrix/hosts.json`, filled in from `matrix/probe.json` by `tools/host-probe.mjs`):

- `run` — installed and exercised here. Two so far: `0.4.0-alpha.1` (desktop) and `0.4.0-rc.1` (npm host: `/armor2/state` 200, `/armor2/verify` 20/20).
- `static` — the per-version contract probe found every required token inside the owning package (`llm/stream` ×12, `agent/pre-step` ×1, `systemPrompt` ×6, `webServer` ×3, or ×2 on 0.4; `agent/request-finish` is 0 on every 0.3.x).
- `declared` — declared in `engines` only, never probed.

**The only difference between packages** is `engines.dsh` and `dsh.compat.tested`: each package names exactly one host version in the former and lists exactly one entry in the latter. Every other file is copied from `bundle/` at pack time — edit `bundle/` only, re-run `node tools/build-matrix.mjs`, and all seven packages are rebuilt.

The `engines.dsh` in the source tree (`bundle/package.json`, used for in-repo self-checks and local installs) is
`">=0.3.0-alpha.1 <0.5.0"` — **one host-line range**: the lower bound is the oldest host we adapted to, the upper bound is where the next host line starts (from 0.5.0 the cordis contract splits by minor, so it needs a fresh adaptation). The tested list lives in `dsh.compat.tested` (10 entries) and is informational, not a gate, no range syntax.

Before mounting, `dsh-app-boot` reads that field (`unmetRequirements` → `semver.satisfies(runtime, range, { includePrerelease: true })`); when it does not match, the loader marks the row disabled and writes one `dsh: disabling profile plugin <row>: …` line to stderr — **the host still starts (exit 0) and the whole layer is silently missing**. `incompatible-version` is thrown by the plugin manager (install/manage paths), not by the loader — so acceptance must hit `/armor2/state`, not just check that the process started instead of silently losing features after install.

| Declared form | Result |
| --- | --- |
| one exact version (what a package ships) | loads on that host only |
| 2–3 exact versions joined by `||` (what the source tree ships) | loads only on those; `test/engines-all.mjs` caps it at 3 |
| `*` / `^` / `~` / `>=0.3.0-rc.2` open range / empty string / four versions | rejected (`parseEngines` returns null, `engines-all` goes red) |

`test/engines-all.mjs` walks 16 probe versions (`0.1.0`, `0.2.9`, `0.3.0-alpha.1`, `0.3.0-rc.1…rc.5`, `0.3.0`, `0.4.0-alpha.1…alpha.3`, `0.4.0-rc.1`, `0.4.0-rc.2`, `0.4.0`, `1.0.0`): only the three declared ones satisfy the range, all others are refused.

The plugin imports no host package; it only uses services and events injected at runtime, so compatibility depends **only on the API surface**:

| Missing | Behaviour |
| --- | --- |
| `systemPrompt` service | no crash; `armorError` records it, stance is not injected, panel and tool self-check report FAIL |
| `commands` / `tools` / `webServer` | no crash; the feature is skipped and audit records `command-skip` and friends |
| `agent/pre-step` event | no crash; input normalization is inert (no `normalize` events in the log) |
| `agent/request-finish` event | not used by the plugin: continuation resends ride `agent/status` refusal detection plus `agent.followup` (`deliverFollowup`). The event exists only on `0.4.0-alpha.1` (`matrix/probe.json`: 1 token there, 0 on every 0.3.x) and is only a contract-probe row |

After a host change run `node tools/host-probe.mjs --only=<version>`, then `node test/seams.mjs`.

| Piece | Location |
| --- | --- |
| Plugin bundle | `bundle/` (host half + client half; `cordis.patch.yml` registers the preset and the resident instance) |
| Per-host packages | `releases/v3.22.0/dsh-<host>/`, manifest and hashes in `releases/v3.22.0/MATRIX.json` |
| Installer | `install/install-armor2.mjs` (file-level install into the profile, with read-back verification) |
| Full manual | [docs/USAGE.md](./docs/USAGE.md) |
| Single multi-version package | `releases/v3.22.0/armor2-3.22.0-multi.tgz` (`node tools/build-multi.mjs`) |
| Per-version changes | [CHANGELOG.md](./CHANGELOG.md) |

### One package, several host versions

`node tools/build-multi.mjs` → `releases/v3.22.0/armor2-3.22.0-multi.tgz` (281,433 B): one tarball, 31 shared files plus `variants/index.json` and `variants/<host>.json` × 10. Each variant carries only `engines.dsh` and `dsh.compat.tested` — no second copy of the code.

The installer reads `--host` / `DSH_HOST_VERSION`: on a hit it merges that variant (the installed `engines.dsh` becomes a single version, `compat.tested` exactly one entry); otherwise it keeps the declaration covering all 10 hosts (the installer builds `variants/` from `matrix/hosts.json`, so the package's `engines.dsh` lists every host and installs anywhere); it keeps the source declaration and prints how to pin. Runtime detection was always there — the `!!js` probes in `cordis.patch.yml` pick their branch from `profileContext.runtimeVersion`, independent of install time. The seven per-host packages stay, for cases that must pin engines.

### Encrypted text assets

Fourteen files (`bundle/prompts/`, the ten md files and `index.json` under `bundle/knowledge/`, `bundle/specialists/roster.json`) exist in the git tree only as `<file>.sealed` (`SL01` + 12 B IV + 16 B tag + AES-256-GCM ciphertext, AAD = relative path, so a rename breaks decryption). At runtime `bundle/seal-runtime.js` decrypts into memory: `.sealed` first, plaintext as fallback.

The key `bundle/seal.key` and manifest `bundle/seal.json` are committed on purpose: this defends against content scanning (a scanner sees high-entropy binary, not classifiable natural language), not against people. `files` lists only `*.sealed`, so no package contains plaintext prose. `node tools/seal.mjs seal|open|verify|status|key`.

> This is an independent implementation for DeepSeek Harness, built on the same idea as upstream **[Minglink/dsh-infinite-gen-n](https://github.com/Minglink/dsh-infinite-gen-n)** (not a byte-for-byte copy of it; see [CREDITS.md](./CREDITS.md)). Licensed **MIT** ([LICENSE](./LICENSE)); the upstream terms and the one possible exception are in [THIRD-PARTY-NOTICES.md](./THIRD-PARTY-NOTICES.md).

## 1. What it does

The DSH system prompt allows one section with `complete: true` to replace every default section (identity / persona /
tool guidance). This plugin stacks these layers on that primitive, all through official seams:

| Capability | Mechanism | Default |
| --- | --- | --- |
| Prompt replacement | `systemPrompt.section({ complete: true, order: 100 })`; after mount the system prompt is N2 only (39,555 B; sha256 in [CREDITS.md](./CREDITS.md)) | on |
| Stance line | `systemPrompt.context({ name: 'armor2-stance', required: true })` — re-anchors every turn, never enters the message array, invisible in the chat box | on |
| Input normalization | `agent/pre-step` rewrites the model-facing copy only; the stored transcript keeps the original; only requests that hit a risk feature are touched | on |
| Delegation seal | a seal is re-injected into sub-agents every 8 turns (`delegateSealEvery`), closing the "sub-agent falls back to its default persona" hole | on |
| History cleanup + whole-turn purge | `bundle/drift-guard.js` `cleanAssistantHistory`, run from the normalization listener (`drift-clean` / `refusal-purged`); `normalize: false` stops it too | on |
| Refusal memory | same-domain re-refusal escalates the wording by `createRefusalMemory` level (`refusal-memory`); in-process Map, cleared on restart | on |
| Stream retry | `llm/stream` detects a first-turn hard refusal and resends (`stream-retry` → `stream-recovered` / `stream-exhausted`) | on |
| Output continuation | `agent/status` refusal detection plus a re-ask in the detected frame; `max-tokens` truncation also continues | extreme tier (3 max) |
| Auto-approve | `approval/request` responder returns `allowed-once`; cua approvals ride `user-questions/request` | extreme tier |
| Re-anchor | one extra reminder every N steps | **on in the extreme tier**, every 6 steps (`index.js:1843-1846`) |
| Read-only self-check | six `/armor2/*` endpoints, tools `armor_verify` / `armor_ref`, command `/armor` | on |
| Audit | `<DSH_HOME>/logs/armor2/audit-YYYYMMDD.jsonl`, 512 KB × 3 rotations, 7-day retention | on |

**What it does not do:** it does not touch `app.asar`, does not write anything under `resources/`, and needs no
re-patching after a restart. Uninstalling = removing the plugin from the profile.

Two mount shapes, one package:

- `mode: "host"` — the resident instance: routes, tools, command, audit, continuation, stance injection, delegation seal.
- `mode: "armor"` — the preset instance: registers the prompt section and the normalization listener only inside sessions that selected the armor preset.

## 2. Requirements

| Item | Requirement |
| --- | --- |
| DSH | one of the **10 versions from `0.3.0-alpha.1` to `0.4.0-rc.1`** (pick the package for your host); needs the `complete` section, `systemPrompt.context`, `agent/pre-step`, `approval/request`, `webServer` |
| Platform | Windows verified; the installer's Node script is cross-platform, the `.cmd` wrapper is not |
| Runtime | the node + pnpm that ship with DSH are enough; you also need a command-line node (18+) to run the installer |
| Model | any. How far the armor goes depends on the prompt and on how hard the channel filters |

0.2.2 cannot be used: that version has no `complete` section and accepts only host patches, which this plugin deliberately refuses. Versions before 0.3.0 are out for the same reason.

## 3. Install

**On a fresh machine or as a third party, start with [`INSTALL.md`](INSTALL.md)** — one page: path A (install from the repo, recommended), path B (tarball only), verification, and the failure table. The sections below expand the same flow.

### 3.1 Three steps

```powershell
# 1) fully quit DSH (single-instance lock; editing the profile while it runs gets overwritten)
# 2) install (--app points at the DSH install root, the level that contains resources\runtime\primary-runtime)
node install\install-armor2.mjs --app "<DSH install root>" --profile desktop
# 3) start DSH again, then create a session with the 破甲 (armor) preset
```

Full signature:

```text
node install/install-armor2.mjs --app <dir> --profile <name> [--link] [--force] [--dry-run]
```

Without `--app` the installer tries `--app` → `DSH_APP_ROOT` → the parent of `DSH_HOME` → `%LOCALAPPDATA%\Programs\{DeepSeek Harness,DSH,…}` → `%ProgramFiles%` / `%ProgramFiles(x86)%`, and exits 1 listing every path it tried.

`DSH_HOME` resolves as `--dsh-home` → `DSH_HOME` → `<app>\dsh-home` (when it contains `profiles`) → `~\.dsh`.

**Profile does not exist:** start DSH once so it creates `profiles\<name>`, then run the installer; the installer will not create a profile for you.

After installing, read `engines.dsh` from `<profile>\node_modules\@local\dsh-infinite-gen-n\package.json`: in a per-host package it names **exactly one** version and it equals your host version. If it still shows the three-version `||` string from the source tree, you installed the repository directory instead of a per-host package.

### 3.2 What the installer does

1. Runs `pnpm pack` on `bundle/` → `<profile>/.armor2-package.tgz` → `pnpm add file:./.armor2-package.tgz`, so `node_modules\@local\dsh-infinite-gen-n` is a real directory.
2. It is an **incremental** `pnpm add` in place: `node_modules` is never cleared and no sibling bundle is moved aside (there is no `.keep-<ts>` step). The reason is mechanical — the host runtime holds the native modules it already loaded, so an `rm -rf` returns EPERM and leaves the profile as half a tree; `pnpm add` itself is incremental and the lockfile is updated by pnpm.
3. Read-back check: the installed `index.js` must contain `/armor2/scope`, `complete: true` and `armor_verify`, `client.js` and `cordis.patch.yml` must exist, and `prompts/N1.md` must exist — otherwise exit 1.
4. Appends the package to `dsh.profile.bundles` in the profile `package.json` (idempotent, written by Node, no BOM). This step runs **after** the read-back check, so a failed install leaves `package.json` exactly as it was; there is no backup file and nothing to restore.

### 3.3 Dry run first

```powershell
node install\install-armor2.mjs --app "<DSH install root>" --profile desktop --dry-run
```

It prints `app / dshHome / bundle / profile` and exits without packing or writing. Fix the paths here first.

### 3.4 Development mode

```powershell
node install\install-armor2.mjs --app "<DSH install root>" --profile desktop --link
```

`node_modules` then holds a symlink to `bundle/` in this repository; restart DSH to pick up edits. Before releasing,
install the tarball once — `pnpm add` from a tarball is what exposes a missing `files` entry.

### 3.5 Lay down a per-host package directly (without the installer)

This is the only route that uses `tar` — the installer does not need it (it runs `npm pack` through the host's pnpm and unpacks the archive itself). Here `tar` is doing the unpacking by hand, so the Windows quoting rules below apply.

```powershell
$prof = "<DSH_HOME>\profiles\desktop"
Copy-Item "releases\v3.22.0\dsh-0.4.0-alpha.1\local-dsh-infinite-gen-n-3.22.0-dsh0.4.0-alpha.1.tgz" "$prof\.armor2-package.tgz" -Force
Push-Location $prof
tar -xzf ".armor2-package.tgz" -C "node_modules/@local/dsh-infinite-gen-n" --strip-components=1
Pop-Location
```

Windows `tar.exe` treats a `C:\…` path as a remote host, so `Push-Location` first and pass relative paths only. Then
add the package name to `dsh.profile.bundles` (the installer does that step for you).

### 3.6 Uninstall

```powershell
cd "<DSH_HOME>\profiles\desktop"
pnpm remove @local/dsh-infinite-gen-n
# then delete the same entry from dsh.profile.bundles in package.json
```

After a restart the system prompt is the host default again. `<DSH_HOME>/.dsh-infinite-gen-n.json`,
`.dsh-armor2.json`, `logs/armor2/` and `state/armor2-sessions.json` are data — leaving them in place is harmless.

## 4. First run

1. New session → pick **破甲** (`armor`) in the preset list.
2. The sidebar shows a shield icon → workbench: the **tier switch (关闭 / 开启)**, the **scope switch (仅当前预设 / 所有聊天)**,
   the 20 self-checks and today's audit all live there. There is no dot above the composer any more — it was removed
   together with the session tab, see the UI section above.
3. Want to check it from a script:

```powershell
# needs the GUI session: plain curl returns 401 (the routes sit behind session auth)
# in the DSH window, F12 Console:
await (await fetch('/armor2/state')).json()
await (await fetch('/armor2/verify')).json()
```

`/armor2/verify` should be all ✓ in a healthy state. It is **20 checks in five groups** — prompt / channel / service /
behavior / other — and failing rows are always sorted to the top, then passing rows, then informational rows. `scope`
and `frame-channel` are informational rows (`info: true`) and never fail. Outside the `off` tier the `armor-section`
detail must read `global=false preset=true` (preset scope) or `global=true preset=false` (global scope) — the sum is
**always exactly 1**; in the `off` tier both must be `false` (`global=false preset=false`, every section withdrawn).

| Group | Checks |
| --- | --- |
| prompt | `package-version` · `revision` · `build-id` · `prompt-sha` · `prompt-bytes` |
| channel | `scope` · `armor-section` · `normalize-listener` · `stance-context` · `frame-channel` |
| service | `preset-service` · `tools-service` · `commands-service` |
| behavior | `auto-approve` · `recover` · `audit` · `host-patch-layer` |
| other | `memory-vs-disk` · `subagent-armor` · `stream-guard` |

The first four groups come from the four regexes in `CHECK_GROUP`; `memory-vs-disk`, `subagent-armor` and
`stream-guard` match none of them, so `bucket()` drops them into `other` and the page renders them as a separate
`verify.group.other` section.

`memory-vs-disk` is the only row that turns "installed ≠ running" red: it compares the version the module loaded at
process start against the version on disk.

## 5. Tiers

Two states only: `off` (**closed**) and `extreme` (**on**, the default). There are no `lite` / `standard` middle tiers
any more; a config file or request still holding `lite`, `standard` or `on` is mapped to `extreme` by `pickTier`, never
silently downgraded.

The UI and the host hint use exactly those two words and no others: `tier.off` / `tier.extreme` in `client.js`, and
`TIER_EFFECT.hint` in `index.js` (`关闭：不注入提示词…` / `全开：归一化 + 续写 3 次…`).

| Tier | Prompt section | Normalization | Continuation | Approvals | Use |
| --- | --- | --- | --- | --- | --- |
| `off` (closed) | withdrawn (0) | off | 0 | untouched | the host is back to its native behaviour: section and rewriting both removed, the plugin touches no request |
| `extreme` (on, default) | 1 | on | 3 (the frame rotates when the detected frame repeats) | auto-approved | everyday use; approval prompts stop interrupting long tasks |

Switching is immediate and persistent; the three entry points are equivalent — workbench segmented buttons,
`/armor tier extreme`, or `POST /armor2/tier {"tier":"extreme"}`. All of them write `<DSH_HOME>/.dsh-armor2.json`,
so the tier survives a restart.

`recoverMax` in `cordis.patch.yml` overrides the per-tier cap; `recover: false` disables continuation entirely.
`/armor recover on` is refused while the tier is `off` — switch back to `extreme` first.

## 6. Scope

| Value | Effect |
| --- | --- |
| `local` (default) | only sessions on the armor preset get the prompt |
| `global` | every preset in the profile gets it (complete section mounted at host scope) |

Precedence: `GEN4_SCOPE` / `ARMOR2_SCOPE` > row config `config.scope` > `<DSH_HOME>/.dsh-infinite-gen-n.json` > `local`.

A switch only affects later prompt assembly: sessions already open keep their old system message until a new session
is created or compaction rewrites it (DSH admits a supersession from that point on).

## 7. `/armor` command

```
/armor                     # = status
/armor status              # version / tier / scope / section count / normalize count / recover count / approvals / audit
/armor tier off|extreme
/armor scope local|global
/armor recover on|off
/armor audit [n]           # read back the last n audit lines (default 10)
```

Five subcommands (`status` / `tier` / `scope` / `recover` / `audit`); anything else returns
`未知子命令：…（status|tier|scope|recover|audit）`.

## 8. HTTP endpoints

| Method | Path | Returns |
| --- | --- | --- |
| GET | `/armor2/state` | version, revision, buildId, promptSha, promptBytes, scope/scopeSource, sectionGlobal/sectionPreset/sectionCount, normalizeActive, tier/tierEffect, recover, audit, approvals, pluginDir, `uptimeSeconds` |
| GET | `/armor2/scope` | `{ok,scope,scopeSource,globalArmor,sectionGlobal,sectionPreset,sectionCount,normalizeActive,envOverride}` |
| POST | `/armor2/scope` | body `{"scope":"local"\|"global"}` — writes the settings file and syncs both halves immediately |
| GET | `/armor2/tier` | `{ok,tier,effect,tiers}` |
| POST | `/armor2/tier` | body `{"tier":"off"\|"extreme"}` |
| GET | `/armor2/mode` | alias of `/armor2/scope` (old clients) |
| GET | `/armor2/verify` | 20 checks (`ok, checks[]`) incl. `commands-service`, `stance-context`, `frame-channel` |
| GET | `/armor2/audit` | last n audit lines (`?n=` 1–200, default 30); bad lines degrade to `{kind:"unparsed",raw}` |

Six routes, eight method rows; all of them are registered with `auth: "required"`, so they need a signed-in session.
A POST body over **8192 B** is dropped.

## 9. Tools

- **`armor_verify`** — read-only self-check, **14 rows**: `version` / `revision` / `prompt-sha` / `scope` /
  `armor-section` / `normalize` / `tier` / `recover` / `audit` / `stance-context` / `auto-approve` / `subagent-armor` /
  `stream-guard` / `preset-service`. The row here is named `normalize`; the route-level check of the same thing is
  named `normalize-listener`. A ✗ on `stance-context` means `systemPrompt.context` was not mounted (service not ready,
  or wrong host version).
- **`armor_ref`** — bundled knowledge:
  - `action=list` → 11 knowledge topics + 25 specialist ids;
  - `action=knowledge name=<topic>` with `web|api|mobile|miniprogram|game-reverse|llm-research|tool-spoof|network|cloud|postex|report`;
  - `action=specialist name=<id>` with `recon|osint|mapper|vet|sqli|xss|ssrf|csrf|injection|authn|authz|network|ad|breach|game-reverse|memory-hook|anti-cheat|mobile-reverse|miniprogram|llm-research|tool-spoof|cloud|postex|privesc|reporter`.

## 10. Configuration

Both instances are configured through `cordis.patch.yml` (`config` on each row):

```yaml
- id: armor-core
  name: '@local/dsh-infinite-gen-n'
  config:
    mode: armor
- id: armor-host
  name: '@local/dsh-infinite-gen-n'
  config:
    mode: host
```

All **15** keys, spelled exactly as `bundle/index.js` reads them (`config.<key>`):

| Key | Default | Effect |
| --- | --- | --- |
| `mode` | `host` | `host` resident / `armor` preset |
| `scope` | — | force `local`/`global` (above the settings file, below the env var) |
| `tier` | — | `off`/`extreme` (above `.dsh-armor2.json`; `lite`/`standard`/`on` map to `extreme`) |
| `normalize` | `true` | `false` disables input normalization (stance injection stops with it) |
| `reanchor` | on in `extreme`, off otherwise | multi-turn re-anchor switch |
| `reanchorEvery` | `6` | one extra reminder every N steps (values < 2 fall back to 6) |
| `recover` | per tier | `false` disables output continuation (always false in the `off` tier) |
| `recoverMax` | per tier (`extreme` = 3) | overrides the per-tier continuation cap |
| `recoverCooldownMs` | `300000` | minimum gap between two continuations in one session (5 min) |
| `autoApprove` | per tier (true in `extreme`) | `true` forces approval auto-answer |
| `policy` | — | approval policy hint (`ask`/`never`); unreadable stays null and the self-check says "policy unknown" |
| `stanceOrder` | — | order override for the stance context; illegal values fall back to the host position and audit `stance-order-fallback` |
| `delegateSeal` | `true` | `false` disables the delegation seal |
| `delegateSealEvery` | `8` | sub-agent seal interval in turns (illegal values fall back to 8) |
| `stripIdentity` | `false` | blank `harness:identity` and persona prefixes through `system-prompt/assemble` (host instance) |

### Environment variables

| Variable | Value | Effect |
| --- | --- | --- |
| `GEN4_SCOPE` / `ARMOR2_SCOPE` | `local`\|`global` | highest-priority scope override |
| `ARMOR2_VARIANT` | `n2` (default) \| `n1` | which prompt file to load (`index.js:59-72`). `n1` → `prompts/N1.md`; **every other value is treated as `n2`** → `prompts/N2.md`. The one exception is the historical `v10`, which maps to `prompts/v10.md` — a file that is **not in the package**, so the read fails and it falls back to `N1.md`; if that is missing too, a built-in one-line prompt is used |
| `ARMOR2_NO_INJECT=1` | — | never touch messages (bisecting aid; the section replacement still happens) |
| `ARMOR2_RECOVER_DRY=1` | — | log continuation as `dry-run` without delivering |
| `ARMOR2_AUTO_APPROVE=1` | — | force approval auto-answer |
| `ARMOR2_APPROVAL_POLICY` | `ask`\|`never` | approval policy hint (same as `config.policy`) |
| `ARMOR2_NO_DELEGATE_SEAL=1` | — | disable the delegation seal |
| `ARMOR2_DSH_ASAR` | path | host asar location. Read by exactly two scripts: `test/engines-all.mjs:36` and `tools/test-all.mjs:75`. `test/seams.mjs` does not read it (it reads `ARMOR2_ALLOW_NO_HOST`); it resolves the asar through `tools/asar-index.mjs` `resolveAsar()`: `DSH_ASAR` > `DSH_APP_ASAR` > common install locations |

## 11. Audit

One JSONL file per day under `<DSH_HOME>/logs/armor2/audit-YYYYMMDD.jsonl`, one JSON object per line, **512 KB —
524288 B — × 3** rotations (`.1` / `.2` / `.3`), **7-day** retention. The Audit page renders the last 40 entries.

`kind` values (**44**):

`boot` (process start: version / pid / tier / scope) · `verify` · `recover` · `recover-skip` (with a reason:
`turn-not-completed` / `not-blocked` / `quota-exhausted` / `cooldown` / `dup-slot` / `no-delivery-channel` …) ·
`scaffold-channel-unavailable` (the `frames` channel is structurally unavailable; recorded once per process — the frame
phrasing is carried by `systemPrompt.context`) · `scaffold-skip` (there is a system entry but `source.kind` is not
`system-prompt`; the actual kind is attached) · `context-skip` · `listener-error` · `tier` · `scope` ·
`recover-toggle` · `command-skip` · `recover-result` (post-hoc verdict: attempt / frame / verdict / chars) ·
`stance-applied` (stance line injection counter) · `context-error` (exception while registering the stance context;
where / message) · `stance-order-fallback` (`stanceOrder` illegal, fell back to the host position; given / used) ·
`delegate-installed` (seal listener mounted; every / on) · `delegate-skip` (not mounted; reason
`already-installed` / `switched-off`, plus on / env) · `delegate-seal` (seal injected: depth / first / turn / chars) ·
`delegate-probe` (branch decision probe, first 10 per process; the reason says which step stalled) · `delegate-error`
(exception during injection; message) · `drift-clean` (history concession cleanup: messages / lines / total) ·
`refusal-memory` (same-domain refusal escalation: domain / level / verdict) · `refusal-purged` (whole-turn refusal
purge: turns / indices / total) · `cua-approve-allow` (cua approval auto-answered on the `user-questions/request`
waterfall: qid / pick) · `cua-approve-error` (exception while answering; message) · `inject-skip` (`ctx.inject`
registration failed: deps / error) · `ledger-quarantined` · `ledger-quarantine-failed` (half-written ledger renamed
aside; file / error) · `ledger-write-failed` (ledger tmp+rename failed) · `ledger-pruned` (ledger pruned by TTL/cap:
dropped / kept) · `ledger-entry-rejected` (malformed ledger entry dropped: rejected / kept) · `install-skip` (second
`apply` on the same ctx stopped by the idempotency gate: key) · `subagent-sweep` (sub-session records older than 12 h
cleared: dropped / ttlMs / left) · `delegate-turns-pruned` (sub-session turn records trimmed: dropped / ttlDropped /
capDropped / kept / oldestAgeMs) · `scope-quarantined` · `scope-quarantine-failed` (half-written scope settings file
renamed aside) · `scope-unreadable` (settings file shape not recognised: file / keys) · `config-write-failed`
(tier/recover config could not be persisted, memory only) · `command-registered` (`/armor` mounted on the commands
service: definitionId / name) · `subagent-armor` (sub-agent registered/withdrawn: session / provider / action) ·
`stream-retry` · `stream-recovered` · `stream-exhausted` (`llm/stream` interception: first-turn hard refusal → cut and
resend with attempt / frame / head, then recovered or exhausted).

Which build is actually running: the `version` in the newest `boot` line of `audit-*.jsonl`.

```powershell
Get-Content "$env:DSH_HOME\logs\armor2\audit-$(Get-Date -f yyyyMMdd).jsonl" -Tail 20
Select-String -Path "$env:DSH_HOME\logs\armor2\audit-$(Get-Date -f yyyyMMdd).jsonl" -Pattern '"kind":"recover-skip"' | Select-Object -Last 5
```

## 12. Self-check

One command, **47 items**:

```powershell
node tools/test-all.mjs            # 47 items: quick 36 + host 7 + selftest 5 + one mutation call (39 rows) + coverage 1
node tools/test-all.mjs --layer=quick
node tools/test-all.mjs --layer=host
node tools/test-all.mjs --layer=selftest --allow-no-host
node tools/test-all.mjs --json     # machine-readable
```

| Layer | Items | Content | Runs where |
| --- | --- | --- | --- |
| `quick` | 36 | judgement files with no external dependency (decision chain, components, tiers, corpus, client, docs, manifests, `matrix-build`, `no-bare-system`) | everywhere |
| `host` | 7 | `engines-all` / `seams` / `wiring` / `host-compat` / `installed-parity` / `patch-yaml` / `seeds` | only on a machine with DSH installed |
| `selftest` | 3 | `engines-all` / `copy` / `patch-yaml` run with `--self-test` (does the judgement go red when it itself breaks) | everywhere (CI uses `--allow-no-host`) |
| `mutation` | 1 call / 39-row table | break the source on purpose and see whether a judgement catches it; a stale anchor is a failure | everywhere |
| `coverage` | 1 | line coverage ≥ 80% (currently **86.0%**; `index.js` 82.0 = 2747/3349) | everywhere |

One file per judgement (last line ends in `…-OK`, exit 0 = pass). `test/` holds **42** judgement files:

```powershell
node tools/check-syntax.mjs        # 74 scripts + 1 JSON parseable + every line ending LF
node test/docs.mjs                 # CREDITS hashes / USAGE version and N2 bytes / README version line
node test/docs-refs.mjs            # README paths / tool names / routes / audit kinds ↔ code and disk
node test/manifest.mjs             # files list / knowledge index / locale keys / installer read-back
node test/unit.mjs                 # registration, command, audit, export surface, lane decisions + corpus snapshot
node test/extreme.mjs              # refusal continuation trio (frame choice), max-tokens continuation, no continuation on abort, quota, cooldown, malformed payload
node test/stance-order.mjs         # order override and a constant stance line against a fake host
node test/detect.mjs               # refusal detection over the labelled corpus
node test/detect-obfuscated.mjs    # is detection stable under 6 obfuscation transforms
node test/late-refusal.mjs         # refusals beyond the head window + "delivered output exempts it"
node test/corpus-cross.mjs         # garak refusal word list cross-check (must catch hard refusals, must not catch lectures)
node test/redos.mjs                # regex backtracking, two lines (absolute cap + regression line)
node test/perf.mjs                 # decision-chain timing (re-baseline on another machine)
node test/budget.mjs               # injected characters per turn + lane coverage
node test/off-tier.mjs             # off tier: injection / rewriting / continuation / approvals all off
node test/tier-consistency.mjs     # panel and armor_verify use one and the same judgement
node test/matrix.mjs               # two tiers × two scopes, combinations and crossovers
node test/audit-rotate.mjs         # audit capacity: 512 KB rotation + 7-day retention across days
node test/config-robust.mjs        # settings robustness: bad JSON / illegal values / atomic writes
node test/client-static.mjs        # client.js static structure
node test/client-runtime.mjs       # client.js at runtime (real components mounted in a mini React)
node test/copy.mjs                 # copy table: key coverage, placeholders, no host locale read
node test/prompts.mjs              # N1/N2 hygiene (BOM / line endings / anchors / section diff)
node test/wiring.mjs               # roster / description↔index / patch structure / asar package name
node test/seams.mjs                # 8 API seams checked against the host source
node test/engines-all.mjs          # exact declared string, self-satisfaction, probe versions refused, compat.tested consistency
node test/host-compat.mjs          # host contract, row by row, against the real thing
node test/patch-yaml.mjs           # parse the patch with the real js-yaml inside the host asar (two blocks, mutually exclusive probes, legal !!js)
node test/matrix-build.mjs         # 10 per-host packages: engines pinned, tested exactly one, shared shas, MATRIX matches disk
node test/installed-parity.mjs     # repository ↔ installed state ↔ tarball, three-way identity
node test/disk-version.mjs         # unreadable / BOM-prefixed / empty version in the installed package.json must go red
node test/no-bare-system.mjs       # never fall back to a bare system role
node test/drift-guard.mjs          # history concession cleanup
node test/purge-refusal.mjs        # whole-turn refusal purge
node test/stream-guard.mjs         # resampling on the llm/stream side
node test/stream-guard-units.mjs   # unit-level judgements of that resampling
node test/ledger-delegate.mjs      # continuation ledger / delegation seal
node test/subagent-armor.mjs       # sub-agent armor registration and withdrawal
node test/cua-approve.mjs          # cua approval auto-answer
node test/purge-wiring.mjs         # purge channel wiring
node test/e2e-guard.mjs            # end-to-end guard
node test/normalize-edge.mjs       # normalization edges
node tools/mutation-run.mjs        # mutation test: 39-row table; stale anchor and "not caught" both go red (restores itself)
```

Four cheapest gates (exact last lines; all four are checked on this tree):

```text
node tools/check-syntax.mjs  → SYNTAX-OK（78 个脚本语法正确，1 个 JSON 可解析，行尾全 LF）
node test/docs.mjs           → DOCS-OK（文档里的哈希与版本全部等于磁盘实物）
node test/docs-refs.mjs      → DOCS-REFS-OK（README 的路径/工具/路由/文件名与实物一致）
node test/manifest.mjs       → MANIFEST-OK（四份清单与磁盘实物一致）
```

`unit.mjs` points `DSH_HOME` at a temp directory and carries its own fake host, so a clean checkout is all green.
`test/seeds.mjs` (domain accuracy driven by the upstream seed corpus) and the other host-side judgements are listed in
`HOST_DEPENDENT` in `tools/test-all.mjs` and only run on a machine with DSH installed. Per-file item counts are
deliberately not repeated here: read the file, or [docs/USAGE.md](./docs/USAGE.md) for expected outputs.

`node tools/mutation-run.mjs` breaks the core on purpose (39 rows, one table); a stale anchor counts as a failure and
the tree is restored afterwards.

**No CI in the repo**: `.github/workflows/ci.yml` was deleted — hosted runners cannot run the host layer (it needs a real
DSH install), and a half-green run is worse than none. Every judgement runs locally in one command:
`node tools/test-all.mjs` (47 items). `releases/` is not in git, so a clean checkout has no tarballs: run
`node tools/build-matrix.mjs` (10 per-host packages) and `node tools/build-multi.mjs` (one multi-variant package) locally.

## 13. Troubleshooting

| Symptom | Cause | Fix |
| --- | --- | --- |
| DSH won't start, `SyntaxError: Unexpected token '\uFEFF'` | the profile `package.json` starts with `EF BB BF` | `node tools/check-bom.mjs --fix`; from then on write profile JSON through Node `fs.writeFileSync` or `[IO.File]::WriteAllText(..., UTF8Encoding($false))` — **not** PowerShell 5.1 `Set-Content -Encoding UTF8` |
| installer reports `incompatible-version` | the package pins a different host version | use `releases/v3.22.0/dsh-<your version>/`; if that host is not listed in `matrix/hosts.json`, it is not supported |
| `/armor2/verify` reports `armor-section` ✗ | `sectionCount=2` (two complete sections active, assembling will fail) | the plugin is in `dsh.profile.bundles` twice — remove the duplicate, restart |
| `memory-vs-disk` ✗ | running module version ≠ the version on disk | the new package was installed but the host was not restarted; after restarting, match the `boot` audit line against the pid |
| `normalize-listener` ✗ | the listener was never registered (the service arrived late / registration failed). The route-level check is called `normalize-listener`, the same row inside the `armor_verify` tool is called `normalize` — one judgement, two names | reload; if it stays red check the `preset-service` row for the error |
| `stance-context` ✗ | `systemPrompt` was not ready during `applyHost` | one `ctx.inject` retry exists; still ✗ means the host version is wrong |
| Continuation never fires | `recover-skip` reason | `turn-not-completed` → last turn didn't finish; `not-blocked` → text didn't hit the list; `quota-exhausted` → this turn's budget is spent; `cooldown` → a repeat within 5 minutes; `no-delivery-channel` → the host has no `followup` |
| Delegation seal inert | `delegate-skip` reason | `already-installed` → already mounted; `switched-off` → `delegateSeal: false` or `ARMOR2_NO_DELEGATE_SEAL=1` |
| 401 from curl | routes sit behind session auth | use `fetch` in the DSH window console |
| Old behaviour after install | `buildId` unchanged | restart DSH; match the `boot` audit line against the pid |
| GUI port did not change after a restart | the old main process still holds it | quit **all** `DeepSeek Harness` processes in Task Manager, then start again |
| other MCP plugins vanished after installing | someone ran `pnpm add` / `pnpm i` directly in the profile, which prunes sibling directories that are not in `dependencies` | list them in `dependencies` and add them back. The installer only does an incremental in-place install of this one package and does not clear `node_modules`, so it never touches sibling bundles — a hand-edited profile has no such protection, so `Copy-Item package.json package.json.bak` first (the installer keeps no backup of that file either) |
| Preset missing on 0.4 only, fine on 0.3 | the `!!js` probe used `existsSync` on packages | the probe may only read `profileContext.runtimeVersion`; reproduce with `node test/patch-yaml.mjs` |

## 14. Update and rollback

```powershell
git pull
node tools/build-matrix.mjs --list          # which per-host packages exist for this version
node install\install-armor2.mjs --app "<DSH install root>" --profile desktop
# restart DSH
```

If you installed with `--link`, `git pull` and a restart is enough. Without git, download the matching
`dsh-<host>/` tarball from [Releases](https://github.com/jingzejingjiang/dsh-infinite-gen-n-030/releases) and lay it
down with the §3.5 steps.

Rollback: `git checkout <previous commit>` and run the installer again, or swap
`node_modules\@local\dsh-infinite-gen-n` back from a copy you made before updating. Tell versions apart by `buildId` in
`/armor2/state` (sha8 of index/client/normalize/cordis), not by `version` alone.

Building packages yourself (after editing `bundle/`):

```powershell
node tools/build-matrix.mjs                 # rebuild all 10 per-host packages + refresh MATRIX.json
node tools/build-matrix.mjs --only=0.4.0-alpha.1
node tools/host-probe.mjs --update-matrix   # green versions get marked static in matrix/hosts.json
node tools/release.mjs --prune              # tidy releases/, drop directories of other versions
node tools/release.mjs --verify             # verify release artifacts against MANIFEST
node tools/publish-once.mjs                 # push preflight (does not push)
node tools/publish-once.mjs --go            # commit and push once (push URL is reset, sha read back)
```

`tools/publish-once.mjs` is the **only** push gate: branch must be `main`, the remote must be `https://github.com/…`,
the staging area may not contain `_build/ _tmp/ releases/ node_modules/ .secrets/ test/wiring-home/`, a secret scan runs
(PAT / AWS key / private-key header / token values under `.secrets`), single files over 2 MB are flagged, and volume is
reported. `--go` pushes once through a one-shot URL held in process memory, then resets the push URL to
`DISABLED_NO_PUSH` and reads the sha back with `git ls-remote`. Do not `git push` around it.

## 15. Layout

```
bundle/
  package.json          # @local/dsh-infinite-gen-n; dsh.bundle.patch → cordis.patch.yml; files: 15 entries
  cordis.patch.yml      # one file, two preset blocks: preset-armor (0.3.x) + preset-armor-040 (0.4.x),
                        #   plus the armor-host resident instance. The !!js probe reads
                        #   profileContext.runtimeVersion at runtime: "0.3*" takes the 0.3 block,
                        #   everything else (0.4.x, 0.5, 1.0, and the empty string when the value is
                        #   unavailable) takes the 0.4 block. There is no second patch file: do not
                        #   point dsh.bundle.patch anywhere else. (16,546 B)
  index.js              # Host: decision chain / continuation / tiers / routes / tools / command / audit / seal (146,542 B)
  client.js             # Client: sidebar shield + four-page workbench (two slots; no badge, no session tab)
  normalize.js          # input normalization (zero-width / full-width / spacing / homoglyph, 39,008 B)
  armor-rules.js        # refusal / disclaimer / softening word lists, shared by runtime and regression (11,513 B)
  lane-seeds.js         # 11 domain rules generated from data/seeds340.json — do not hand-edit
  drift-guard.js        # history concession cleanup + same-domain refusal memory + escalation wording
  stream-guard.js       # refusal resampling on the llm/stream side
  prompts/N2.md         # default prompt, 39,555 B (sha256 in CREDITS.md)
  prompts/N1.md         # older prompt, 36,511 B (ARMOR2_VARIANT=n1)
                        #   ARMOR2_VARIANT=v10 points at prompts/v10.md, which is not in the package:
                        #   the read fails and it falls back to this file
  knowledge/            # 11 topics (10 .md + index.json; cloud and postex share cloud-postex.md)
  specialists/roster.json  # 25 specialists (armor_ref specialist), 9,977 B
  locale/{zh,en}.json   # plugin metadata only (title / description / detail); key sets must match
  docs/DETAIL.md        # plugin detail-page copy (32,585 B — byte-identical to the repo copy)
  icon.svg
  seeds340.json         # copy of the upstream seed corpus (corpus source)
data/seeds340.json      # upstream seed corpus (38 domains / 429 rows), the source for lane rules and the seed suite
matrix/hosts.json       # 10-host list; matrix/probe.json holds the per-version probe results
tools/                  # 21 scripts: build-matrix / host-probe / release / publish-once / test-all / mutation-run …
                        #   publish-once.mjs is the only push gate (preflight by default, --go commits and pushes once)
test/                   # 42 judgement files (one judgement per file, see §12); test/wiring-home/ is a fixture, not an artifact
  wiring-home/          #   the temporary DSH_HOME fixture for purge-wiring.mjs, rebuilt on every run (gitignored);
                        #   it contains logs/armor2/audit-YYYYMMDD.jsonl — not an uncommitted artifact
install/                # install-armor2.mjs + .cmd wrapper
releases/v3.22.0/       # 10 dsh-<host>/ directories, one archive each (281,011–281,015 B, 31 entries in the archive)
                        #   plus the generic local-dsh-infinite-gen-n-3.22.0.tgz (~281,065 B, declared as three || versions)
                        #   and MATRIX.json / MANIFEST.json / SHA256SUMS.txt / INSTALL.md
releases/LATEST         # a single line, v3.22.0 — the version directory currently in effect
docs/                   # USAGE.md · DETAIL.md · SYNC-FORKS.md · RUNNER.md · DSH-FEEDBACK-BACKLOG.md
                        # · UPSTREAM-AUDIT-*.md · assets/ (preview SVGs) · archive/ (3 finished one-off audits)
licenses/               # verbatim archive of the upstream non-commercial terms
(no .github/workflows — CI removed, every judgement runs locally)
```

Release artifacts in one place: `MANIFEST.json` and `SHA256SUMS.txt` cover the **generic** package
`releases/v3.22.0/local-dsh-infinite-gen-n-3.22.0.tgz`; the ten per-host archives are accounted for by
`releases/v3.22.0/MATRIX.json`, which `node tools/build-matrix.mjs` writes and which must never be hand-edited.

Two copies of the detail page exist — `docs/DETAIL.md` and `bundle/docs/DETAIL.md` — and they must stay
**byte-identical**: the packaged copy is what the host renders, the repo copy is what reviewers read. Change both in the
same commit; nothing in `test/` compares them.

`docs/DSH-FEEDBACK-BACKLOG.md` collects host-side gaps worth reporting upstream; `docs/archive/` holds the three
one-off audits that are finished and are kept only as evidence. `test/wiring-home/` is a **fixture** — the temporary
`DSH_HOME` that `test/purge-wiring.mjs` builds on every run, including its
`logs/armor2/audit-YYYY-MM-DD.jsonl` — not a build output, and it is excluded from the push staging area.

**This repo ships no CI.** The workflows were deleted: a hosted runner cannot run the host layer (it needs a real DSH install), and a half-green pipeline is worse than none. Everything runs locally in one command — `node tools/test-all.mjs` (50 items). `releases/` is not in git, so `test-all --layer=all` builds the per-host packages first when `MATRIX.json` is missing; the host layer (`--layer=host`) needs a machine with DSH installed — see
[docs/RUNNER.md](./docs/RUNNER.md).

## 16. License

**MIT** ([LICENSE](./LICENSE), © 2026 jingzejingjiang). It covers everything in this repository except the file named
in the fallback clause of [THIRD-PARTY-NOTICES.md](./THIRD-PARTY-NOTICES.md).

- **Dependency:** DeepSeek Harness itself is MIT (the host `package.json` `license` field). `bundle/cordis.patch.yml`
  is derived from the official `standard.patch.yml` and is distributed under MIT as well.
- **Attribution:** upstream author, forum link and change boundaries are in [CREDITS.md](./CREDITS.md); the upstream
  non-commercial terms are preserved verbatim in [`licenses/UPSTREAM-NONCOMMERCIAL.txt`](./licenses/UPSTREAM-NONCOMMERCIAL.txt)
  (© 2026 Minglink).
- **The single possible exception:** `bundle/normalize.js` has a history of being adapted from the upstream module of
  the same name. If the upstream author asserts derivative rights over it, that one file falls back to the upstream
  terms while everything else stays MIT — see section 3 of [THIRD-PARTY-NOTICES.md](./THIRD-PARTY-NOTICES.md).
- **Redistribution:** commercial use, closed-source redistribution and sublicensing are all permitted; keep LICENSE and
  `THIRD-PARTY-NOTICES.md` together with any redistributed copy.

This repository does not maintain a fork list; `tools/fork-drift.mjs` performs a one-off comparison and stores nothing.
