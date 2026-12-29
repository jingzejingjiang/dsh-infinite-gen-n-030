# 适配台账（ADAPT-LOG）

每次 DSH 宿主发新版，这份文件加一行：**动了哪些文件、为什么动、怎么验的**。
没有这一行的升级一律不算适配完成 —— `test/adapt-log.mjs` 会拿台账里的宿主集合与 `matrix/hosts.json` 对账。

---

## 1 一次适配要动的六个面

改动永远落在这六处之一；台账每行必须点名落在哪一处，否则说明我没想清楚。

| 面 | 文件 | 什么情况下要动 |
|---|---|---|
| ① 宿主清单 | `matrix/hosts.json` | 每个新宿主版本加一条（`host` / `cordis` / `line` / `patch` / `verified`） |
| ② 预设序列 | `bundle/cordis.patch.yml` | 宿主 `dsh-web-app/presets/standard.patch.yml` 的 `plugins` 增删行 → 我们的 `preset-armor`（0.3 线）/ `preset-armor-040`（0.4 线）必须逐位跟随，多出的只有 `armor-core` |
| ③ 契约接缝 | `bundle/index.js`、`bundle/seams` 断言 | 宿主改服务名 / 改方法签名 / 改事件参数时才动。`test/seams.mjs` 与 `test/host-compat.mjs` 对着 asar 源码逐条验 |
| ④ 引擎范围 | `bundle/package.json` 的 `engines.dsh` + `dsh.compat.tested` | 只在跨宿主线（新 minor）时改范围；同线内只往 `compat.tested` 加一条 |
| ⑤ 交付包 | `releases/v<ver>/`（`local-…tgz` + `armor2-…-multi.tgz` + `MATRIX.json`） | 任何一次源码或清单改动都要重出，`installed-parity` 拿装态逐字节比 |
| ⑥ 文档计数 | `README.md` / `README.en.md` / `AGENTS.md` / `INSTALL.md` / `docs/USAGE.md` | 版本数、变体数、tar 项数、包体积、共用文件数变了就同步，`test/docs-counts.mjs` 判 |

**3.23.0 起退役的那一项**：`releases/v<ver>/dsh-<host>/` 按版锁版包。理由写在 `tools/build-matrix.mjs` 头注释里 —— 钉死 `engines.dsh` 只换来「升宿主必须先重装」，契约面在 0.3.0-alpha.1 到 0.4.1-alpha.1 之间实测同构，钉死没有换来任何保护。现在交付只有两条包：范围通用包 + 多版本单包。

---

## 2 台账

`verified` 两档：`run` = 在真宿主进程里起过、`/armor2/verify` 跑满；`static` = 只做探针（宿主包内 CORE 接口存在性）+ 契约源码比对，没起进程。

| 宿主版本 | 发布日期 | cordis | 线 | 探针 | 本轮改了什么（文件） | 为什么 | 验证方式 |
|---|---|---|---|---|---|---|---|
| `0.3.0-alpha.1` | 2026-12-11 | `~4.2.0-alpha.4` | `030a` | static | 基线：`bundle/` 全量 + `matrix/hosts.json` 首条 | 首版对着当时的 `standard.patch.yml` 抄的预设序列 | 探针 ok |
| `0.3.0-rc.1` | 2026-12-15 | `~4.2.0` | `030` | static | `matrix/hosts.json` +1 条 | 同线补丁，序列无变化 | 探针 ok |
| `0.3.0-rc.2` | 2026-12-16 | `~4.2.0` | `030` | static | — | 同上，零改动 | 探针 ok |
| `0.3.0-rc.3` | 2026-12-18 | `~4.2.1` | `030` | static | — | cordis 补丁级，服务名与方法签名不变 | 探针 ok |
| `0.3.0-rc.4` | 2026-12-19 | `~4.2.1` | `030` | static | — | 同上 | 探针 ok |
| `0.3.0-rc.5` | 2026-12-22 | `~4.2.1` | `030` | static | — | 同上 | 探针 ok |
| `0.4.0-alpha.1` | 2026-12-23 | `~4.2.2-alpha.3` | `040` | **run** | `bundle/cordis.patch.yml` **新增第二块** `preset-armor-040`（0.3 块保留）；`bundle/index.js` 八个接缝按 0.4 契约复核；`engines.dsh` 从三条 `\|\|` 改成宿主线范围 | 0.4 线把 `agent-preset` 的 `plugins` 结构换了（`compaction` 拆成 `compaction` + `compaction-basic`，`tool-workflow*` 删除），一块 patch 服务不了两条线 | 真机 `/armor2/state` 200 + `/armor2/verify` 20/20 |
| `0.4.0-alpha.2` | 2026-12-24 | `~4.2.2-alpha.4` | `040` | static | — | 同线 | 探针 ok |
| `0.4.0-alpha.3` | 2026-12-26 | `~4.2.2-alpha.4` | `040` | static | — | 同线 | 探针 ok |
| `0.4.0-rc.1` | 2026-12-27 | `~4.3.0` | `040` | **run** | `matrix/hosts.json` +1；`bundle/package.json` 的 `compat.tested` +1 | cordis minor 抬到 4.3，`agentPresets` 服务仍在，无代码改动 | 真机 20/20（桌面宿主） |
| `0.4.0-rc.2` | 2026-12-29 | `~4.3.0` | `040` | **run** | `matrix/hosts.json` +1；`compat.tested` +1；`test/engines-all.mjs` 探测表 +1 | npm `@deepseek-ai/dsh` 依赖表 95 → 95，零增零减（补丁级），八条闸点一处不用改 | npm 装独立宿主 + 独立 `DSH_HOME`/profile，`/armor2/state` 200、`verify` 20/20 |
| `0.4.1-alpha.1` | 2026-12-29 | `~4.3.1-alpha.1` | `040` | **run** | `bundle/cordis.patch.yml` 的 `preset-armor-040` 块在 `tool-jobs` 与 `tool-schedule` 之间插 `tool-cua` 行（带 `disabled: !!js (ctx.get('profileContext')?.runtimeVersion ?? '').startsWith('0.4.0')`）；`matrix/hosts.json` +1；`compat.tested` +1；`test/engines-all.mjs` 探测表补 `0.4.1-alpha.1` / `0.4.1` | 宿主 `standard.patch.yml` 新增 `tool-cua`（`@deepseek-ai/dsh-tool-cua`，`config.exposedTool: cua_run_code`），位置在 `tool-jobs` 之后。我们的预设序列必须逐位跟随，否则 `test/host-compat.mjs` 判「首个分歧位 9」。0.4.0.x 没有这个包，故用 `runtimeVersion` 前缀判定单行 disable —— 宿主 `dsh-app-boot` 的 `prepareProfileEntries → preflight → denial()` 对解析不出 manifest 的行只单行 disable + stderr，不会让整块 preset 挂载失败 | `test/host-compat.mjs` / `patch-yaml` / `wiring` / `seams` 四条全绿；npm 独立宿主真跑 `verify` 20/20；桌面宿主升到 0.4.1-alpha.1 后 `armor_verify` 15 项全绿、审计 boot 行 pid 与 GUI 进程一致 |

---

## 3 3.23.0 本轮的结构性改动（不是某个宿主带来的）

| 项 | 改了什么 | 为什么 |
|---|---|---|
| 退役按版锁版包 | 删 `releases/v<ver>/dsh-<host>/` 12 个目录与 `_build/` 舞台；`tools/build-matrix.mjs` 从「每版出一个 tarball」改成「只写 `MATRIX.json`」；`test/matrix-build.mjs` 重写成 14 条矩阵判据，并新增一条「按版锁版包已退役（`releases` 下无 `dsh-*` 目录、无按版 tarball）」 | 钉死 `engines.dsh` 换不到保护，只换来升宿主必重装 |
| `MATRIX.json` 换结构 | 旧：`packages[{host, bytes, tgz, files, sha}]`；新：`{plugin, version, sharedRoot, $note, engines, tested, fileCount, sources{rel:sha}, hosts[{host,cordis,line,verified,patch}]}` | 不再有 per-host tarball，`bytes/tgz` 无对象；`sources` 逐文件 sha 让「共用源」可判 |
| `test/docs-counts.mjs` 跟着改 | 2b 共用文件数改用 `matrix.fileCount`（保留旧 `packages[].files` 兜底）；3 体积的按版包区间判定改成「已退役」文案；4 tar 项数只认 multi 包 | 判据不能还在数已经不存在的包 |
| 文档措辞 | `README.md`(11 行) / `README.en.md`(3 行 + 宿主表 12 行删「包」列) / `AGENTS.md`(16 行) / `INSTALL.md`(4 行) / `docs/USAGE.md`(1 行) | 写明「每版锁版包自 3.23.0 起退役」，交付只剩通用包 + multi |
| 本文件 | 新建 | 用户要求：每次更新动了哪些地方、哪些地方做的适配都要有记录 |

---

## 4 加一条新宿主的完整命令序列

```powershell
cd "C:\DDDD\Agent Work\projects\dsh-infinite-gen-n\public"

# 1 探针：新宿主包里的 CORE 接口在不在
node tools/host-probe.mjs --only=<新版本>

# 2 同线就只加 hosts.json 一条 + compat.tested 一条；跨线要先比预设序列
node tools/build-matrix.mjs --list          # 看当前 12 版与各自的 line

# 3 逐位比预设序列（这一步是 0.4.1-alpha.1 那次抓到真红的地方）
node test/host-compat.mjs                   # 首个分歧位会点名是哪个 id

# 4 重出交付物（顺序不能反：先 pack，再 multi，最后矩阵）
node tools/release.mjs --prune
node tools/build-multi.mjs
node tools/build-matrix.mjs

# 5 装态换成新通用包（不要用安装器，安装器会装 multi）
$prof = "C:\DDDD\app\DSH-data\dsh-home\profiles\desktop"
Copy-Item "releases\v3.23.0\local-dsh-infinite-gen-n-3.23.0.tgz" "$prof\.armor2-package.tgz" -Force
Push-Location $prof
Remove-Item -Recurse -Force "node_modules\@local\dsh-infinite-gen-n" -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force -Path "node_modules\@local\dsh-infinite-gen-n" | Out-Null
tar -xzf ".armor2-package.tgz" -C "node_modules\@local\dsh-infinite-gen-n" --strip-components=1
Pop-Location

# 6 判据
$env:DSH_HOME = "C:\DDDD\app\DSH-data\dsh-home"
$env:DSH_APP_ASAR = "C:\DDDD\app\deepseek\resources\app.asar"
node test/installed-parity.mjs
node tools/test-all.mjs                     # 53 项 0 失败才算完

# 7 台账 + CHANGELOG 各加一行，然后才推
```

---

## 5 已知边界（写在台账里，避免下次重复判断）

- `engines.dsh` 上界是 `<0.5.0`。0.5.0 一发布，装载器会把整条 bundle 判 unmet、**整层 disable**（宿主照常启动、退出码 0，侧栏盾牌与「破甲」预设一起消失，stderr 只有一行 `dsh: disabling profile plugin …`）。这不是装坏，是按新宿主线重出包。
- 宿主 `dsh/app.asar` 里的包路径判定恒真（0.4 线全部包都在 asar 里），所以「包在不在」不能当分支条件，只能用 `profileContext.runtimeVersion`。
- `!!js` 探针里不要以 `String((ctx.get(` 开头 —— `test/wiring.mjs` 用它数「双线探针恰好一条取反」，多一条同形状的会被误判。
- 客户端两个槽位（侧栏盾牌、工作台四页）在 0.4.0-rc.2 / 0.4.1-alpha.1 上只验了主机侧证据（`/armor2/state`、`verify`），没在浏览器里点开看渲染。
- 桌面壳没有 0.4.1 之前的 npm 包（`dsh-desktop` / `dsh-desktop-host` / `dsh-desktop-runtime` 在 registry 上 404），所以「桌面壳 + 某版本」的组合只能等官方安装包到了再验。
