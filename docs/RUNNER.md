# 宿主层怎么跑（本机 / CI）

这个仓库的判据分两层：**代码层**在 GitHub 托管 runner 上跑；**宿主层**必须在一台装了
DeepSeek Harness 的机器上跑，因为它要读真实的 `app.asar` 与 profile 装态。公开仓库里
没有自建 runner，也没有任何机器内路径 —— 宿主层靠环境变量指路。

## 1 两个环境变量

```powershell
$env:DSH_APP_ASAR = "<DSH 安装目录>\resources\app.asar"
$env:DSH_HOME     = "<DSH_HOME>"      # 例如 <安装根>\DSH-data\dsh-home
```

`DSH_APP_ASAR` 不给时按下列顺序探测，都不存在就明确报「设置 DSH_APP_ASAR」：

1. `ARMOR2_APP_DIR`（可以是安装目录，也可以是它的 `resources`）
2. `%LOCALAPPDATA%\Programs\DeepSeek Harness\resources\app.asar`
3. `%ProgramFiles%\DeepSeek Harness\resources\app.asar` / `%ProgramFiles(x86)%\…`
4. 便携/重定位安装：`%DSH_HOME%\..\..\deepseek\resources\app.asar`
5. `~/.dsh/resources/app.asar`

`DSH_HOME` 不给时默认 `~/.dsh`；`test/installed-parity.mjs` 还认 `ARMOR2_PROFILE`。

## 2 跑什么

```powershell
node tools/test-all.mjs --layer=host   # 宿主 7 项：engines-all / seams / wiring /
                                       # host-compat / installed-parity / patch-yaml / seeds
node test/seeds.mjs                    # 题库（判定质量，纯 CPU，跑几分钟）
node tools/build-lanes.mjs --check     # 领域规则与题库是否同步
node tools/host-probe.mjs              # 逐版契约探针（7 个宿主版本）
```

`node tools/test-all.mjs`（不带 `--layer`）会把 quick + host + selftest + mutation + coverage
一次跑完，共 47 项；缺宿主时宿主层会显式标成「缺宿主环境」并给出缺哪个变量，不会静默通过。

## 3 CI 能跑什么、不能跑什么

| 层 | 跑在哪 | 说明 |
|---|---|---|
| syntax / quick / selftest / mutation / coverage / package | GitHub 托管 `ubuntu-latest`（job `pack`，node 20） | 顺序：`check-syntax` → `build-multi` → `build-matrix` → `build-disguise` → `seal.mjs open` → `test-all.mjs --allow-no-host`。`releases/` 不进 git，所以判据跑在出包之后；缺宿主的 8 项显式 SKIP |
| host 7 项 / 题库 / `build-lanes --check` | 装了 DSH 的那台机器（本地） | 需要真实 `app.asar`，托管 runner 上不存在 |

## 4 缺宿主时的行为（负向实测）

```
DSH_APP_ASAR=<不存在的路径> node test/host-compat.mjs
  → HOST-COMPAT-FAIL（1 项）✗ 宿主 app.asar 可解析 — 未找到 app.asar（设置 DSH_APP_ASAR：…）· ENOENT
  → exit 1

DSH_APP_ASAR=<不存在的路径> node test/patch-yaml.mjs
  → SKIPPED  patch-yaml · 未找到宿主 app.asar（…）  → exit 2

DSH_APP_ASAR=<不存在的路径> node test/engines-all.mjs
  → ENGINES-FAIL（拿不到宿主 semver，无法验证一宿主一版本）  → exit 1
```

三种都不是「通过」，只是退出码不同：`1` = 判据失败，`2` = 环境缺失（SKIP）。

## 5 常见问题

| 症状 | 原因 | 做法 |
|---|---|---|
| 宿主层报「缺 app.asar」 | 没设 `DSH_APP_ASAR`，且装在非标准位置 | 显式设环境变量；或在装 DSH 的机器上跑 |
| `installed-parity` 红 | 仓库 → 装态 → tarball 三方不一致 | 重跑 `node tools/build-matrix.mjs`，按宿主版本挑包解到 `<profile>\node_modules\@local\dsh-infinite-gen-n`，再跑判据 |
| 题库跑得慢 | 429 条 × 11 条领域规则，纯 CPU | 正常，几分钟量级；`--report` 只看数字 |
| 换了 `prompts/` 但 `promptSha` 没变 | 宿主的 prompt 常量在进程启动时算好 | 重启宿主；用 `buildId` 与 `memory-vs-disk` 判「装上 ≠ 跑上」 |
