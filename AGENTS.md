# AGENTS.md — 操作说明（给接手的 agent 和人）

这个文件不讲功能，只讲**怎么改不炸**。功能看 `README.md`，用法看 `docs/USAGE.md`，
插件详情与技术细节看 `docs/DETAIL.md`，每个版本改了什么看 `CHANGELOG.md`（按症状组织），
**每次 DSH 发新版动了哪些文件、为什么、怎么验**看 [`docs/ADAPT-LOG.md`](docs/ADAPT-LOG.md)（加宿主要在那里加一行）。

文中占位：`<仓库根>` = 本仓库 public 目录；`<profile>` = `<DSH_HOME>\profiles\<name>`；
`<DSH 安装目录>` = 含 `resources\runtime\primary-runtime` 的那一层。

---

## 1. 这是什么

DSH 插件 `@local/dsh-infinite-gen-n`，当前 **3.23.0**，`REVISION 20261229-genn2-088-preset-scope`。
仓库：`https://github.com/jingzejingjiang/dsh-infinite-gen-n-030`，许可 MIT。

第三方从零安装看根目录 [`INSTALL.md`](INSTALL.md)（路径 A 从仓库装 / 路径 B 只有 tarball / 验收 / 失败点表）；本文件只管「改完不炸」。

上游是 `Minglink/dsh-infinite-gen-n`。路线差异：**他们修宿主内部（79+ 补丁），我们零宿主补丁**，
只用 `complete` system-prompt section + 输出侧续写。所以换 DSH 版本时我们的风险面小，但功能上限也低。

```
package.json        仓库根 manifest：只为「插件市场填 Git 地址」这条路存在（dsh.bundle → ./bundle/cordis.patch.yml，
                    files 只放 bundle/ 与 docs/DETAIL.md）。name/version 必须与 bundle/package.json 同值。
bundle/
  index.js          主机侧：判定链、续写、档位、审计、命令、路由、导出面（146,542 B）
  client.js         客户端两个槽位：侧栏盾牌图标 / 工作台四页（无徽标、无会话页签；35,683 B）
  normalize.js      请求归一（零宽/全角/空格/形近，39,008 B）
  armor-rules.js    拒答/免责/兜底词表（11,513 B）
  lane-seeds.js     领域规则 11 条，**自动生成，勿手改**（见 §6）
  drift-guard.js    同域拒答记忆与升档文案
  stream-guard.js   llm/stream 侧拒答重采样
  prompts/          N1（36,511 B）/ N2（39,555 B，默认）—— 树里只存 .sealed（见 §3 第 1b 步）
  cordis.patch.yml  单文件双线：preset-armor 给 0.3.x、preset-armor-040 给 0.4.x，
                    `!!js` 探针按 `profileContext.runtimeVersion` 运行期二选一（见 §7）
  docs/DETAIL.md    包内详情页文案（locale 的 meta.detail 指这里；内容须与仓库
                    docs/DETAIL.md 一致 —— 两份分开存，改动要两边落）
  knowledge/        11 个主题 / 10 篇 md（树里只存 .sealed）
  seal.key / seal.json  正文封包密钥与清单（口径：防机器扫内容，不防人）
  specialists/      roster.json，25 位专家
data/seeds340.json  上游种子库（38 domain / 429 条），题库测试的语料源
matrix/hosts.json   12 版宿主清单（源）；matrix/probe.json 逐版探针结果
test/               判据（每文件一个判据，见 §5）
tools/              测试链、打包、探针、发布预检
releases/v<ver>/    MATRIX.json（宿主矩阵 + 共用源指纹）与两条包：local-…tgz、armor2-…-multi.tgz
```

---

## 2. 版本策略（硬约定，别商量）

1. **宿主线范围 + 宿主矩阵（每版锁版包 3.23.0 起退役）。** `matrix/hosts.json` 声明 12 版宿主：

   | 宿主 | cordis | 线 | 探针 |
   |---|---|---|---|
   | `0.3.0-alpha.1` | `~4.2.0-alpha.4` | `030a` | static |
   | `0.3.0-rc.1` | `~4.2.0` | `030` | static |
   | `0.3.0-rc.2` | `~4.2.0` | `030` | static |
   | `0.3.0-rc.3` | `~4.2.1` | `030` | static |
   | `0.3.0-rc.4` | `~4.2.1` | `030` | static |
   | `0.3.0-rc.5` | `~4.2.1` | `030` | static |
   | `0.4.0-alpha.1` | `~4.2.2-alpha.3` | `040` | run |
   | `0.4.0-alpha.2` | `~4.2.2-alpha.4` | `040` | static |
   | `0.4.0-alpha.3` | `~4.2.2-alpha.4` | `040` | static |
   | `0.4.0-rc.1` | `~4.3.0` | `040` | run（npm 宿主真跑：/armor2/state 200、verify 20/20） |
   | `0.4.0-rc.2` | `~4.3.0` | `040` | run（npm 宿主真跑：/armor2/state 200、verify 20/20） |
   | `0.4.1-alpha.1` | `~4.3.1-alpha.1` | `040` | run（同上，cordis 4.3.1-alpha.1） |

   `bundle/package.json` 里那份 `engines.dsh` 是**源声明**
   （`">=0.3.0-alpha.1 <0.5.0"`，宿主线范围：0.3.0-alpha.1 起到 0.5.0 之前都能加载）；安装器与多版本包默认**不钉死**，要精确钉死用 `--pin-host`。
   `node tools/build-matrix.mjs` 只重写 `MATRIX.json`（宿主矩阵 + 共用源逐文件 sha），不再把 engines 钉成单版本；`dsh.compat.tested`
   列的是**真跑过 / 探针验过**的宿主（当前 12 条）。按版锁版包已退役，包里只有源声明那一条范围。

   为什么这么分：cordis 契约面按 minor 分线，四类线各自可能拒绝别的线。
   `||` 堆版本在跨 minor 时是假声明 —— 「装上了但功能少一块」比「装不上」更难查。

   另有一个**单包多版本** `releases/v<ver>/armor2-<ver>-multi.tgz`（`node tools/build-multi.mjs`）：
   包内 `engines.dsh` 是**同一条宿主线范围**（覆盖全部 12 份变体），另带 `variants/<host>.json` × 12；安装器默认不钉死，`--pin-host` 才把本机那一条写进装态。`build-matrix` 只重写 `MATRIX.json`（宿主矩阵 + 共用源指纹），`build-multi` 出那一个包。

   **仍然禁止** `*` / `^` / `~` / 开区间 / 空范围：`test/engines-all.mjs` 的 `parseEngines`
   守着这条纪律：允许「>=x <y」有界范围或 ≤3 条精确串；禁 `*` / `^` / `~` / 单边开区间。

2. **tag 双轨：插件版本 + 官方最新宿主版本**。同一个 commit 上挂两条 annotated tag：
   `v<插件版本>`（如 `v3.23.0`，装包的人按它挑）与 `v<官方最新宿主版本>`（如 `v0.4.1-alpha.1`，
   我们发的「最新版」永远对齐官方最新宿主）。旧 tag 保留可查，不删；tag 只向前移，用 `git tag -f` 推进：

   ```powershell
   git -c tag.gpgSign=false tag -f -a v3.23.0        -m "3.23.0 · 通用包 + multi 包"
   git -c tag.gpgSign=false tag -f -a v0.4.1-alpha.1 -m "对齐 DSH 0.4.1-alpha.1"
   git push --force <once-url> refs/tags/v3.23.0 refs/tags/v0.4.1-alpha.1
   ```

   记在 [`docs/RELEASES.md`](docs/RELEASES.md)：哪条 commit、哪两条 tag、Release 挂了哪些资产。

3. **升版本要同步 11 处**。注意 `test/docs.mjs` 只校验 `CREDITS.md` / `USAGE` / `README.md`
   三处，**另外 4 处漂了不会红**（表里标「无判据」），只能靠人记：

   | 位置 | 内容 | 判据 |
   |---|---|---|
   | `bundle/package.json` | `"version"`（有两处：顶层与 `dsh` 段里） | 有 |
   | `bundle/index.js` | `const REVISION = "日期-genn2-序号-短名"` | 有 |
   | `README.md` | `当前版本 **x.y.z**` + 徽章 `version-x.y.z-2f6feb` | 有 |
   | `docs/USAGE.md` | 第 3 行的 `插件 `x.y.z`` 与 revision | 有 |
   | `CHANGELOG.md` | 顶部新一节 | — |
   | `README.en.md` | 徽章与 `Current version` 行 | **无** |
   | `docs/DETAIL.md` | 第 3 行的版本与 revision | **无** |
   | `bundle/docs/DETAIL.md` | 同上（包内副本，必须逐字节同步） | **无** |
   | `docs/SYNC-FORKS.md` | 正文里的版本号 | **无** |
   | `matrix/hosts.json` | 宿主清单（新增/删除宿主时） | 有 |
   | `releases/v<ver>/MATRIX.json` | 宿主矩阵 + 共用源指纹（hosts / engines / tested / fileCount / sources） | **脚本生成**，别手改 |

   `matrix/hosts.json` 与 `MATRIX.json` 的关系：前者是人写的源，后者是
   `node tools/build-matrix.mjs` 的产物。**改完 hosts.json 只能重跑 `build-matrix.mjs`**——
   `node tools/release.mjs --prune` 只 `npm pack` 那个通用包，不碰多版本包（多版本包由 `build-multi` 出）；
   （`releases/v<ver>/local-…tgz` + MANIFEST/SHA256SUMS/INSTALL/LATEST），两个命令不等价。
   包与 MATRIX 不一致时 `test/matrix-build.mjs` 红（含 `files` 计数），`test/installed-parity.mjs`
   也会红（它比仓库 / 装态 / tarball 三方）。

   `README` 的版本行有变异守护（`readme-version-drift`），锚点读 `package.json`，
   升版不必再改变异表。

4. **推送前必须过 `node tools/publish-once.mjs`。** 默认只预检，`--go` 才提交并推一次。
   它做的检查（全在脚本里，改规则就改那里）：分支必须是 `main`、远端必须是
   `https://github.com/…`、暂存区不许出现 `_build/ _tmp/ releases/ node_modules/ .secrets/
   test/wiring-home/`、密钥扫描（PAT / AWS key / 私钥头 / `.secrets` 里的 token 本值）、
   单文件 >2 MB 告警、体积与文件数报告。`--go` 用一次性 URL 推（token 只在进程内存里），
   推完立刻把 push URL 复位成 `DISABLED_NO_PUSH`，再 `git ls-remote` 回读核对 sha。

   这个仓库的推送配额是「一天一次」，一次失败要等明天 —— 所以预检不许跳。

---

## 3. 改完代码的固定流程

```powershell
cd '<仓库根>'

# 1 语法与行尾（含 JSON 可解析、LF 检查）→ 83 个脚本 + 1 个 JSON
node tools/check-syntax.mjs

# 1b 改了 prompts/ knowledge/ specialists/ 里的正文 → 重新封包（树里只入密文）
node tools/seal.mjs seal
node tools/seal.mjs verify

# 2 如果改了领域规则源（data/seeds340.json 或映射），先重新生成
node tools/build-lanes.mjs

# 3 文档里的 sha/字节 → 磁盘实物；界面/文档图也要重出
node tools/sync-hashes.mjs
node tools/build-docs-assets.mjs

# 4 重写宿主矩阵 MATRIX.json（并清掉遗留的按版包目录）
node tools/build-matrix.mjs

# 5 全链（53 项）
node tools/test-all.mjs

# 6 打通用包 + 清旧版本目录（只出 local-…tgz 与 MANIFEST/SHA256SUMS/INSTALL/LATEST，
#   外观包随之重出；3.23.0 起没有按版包要出
node tools/release.mjs --prune
node tools/build-disguise.mjs

# 7 装到 profile（按宿主版本挑包，见下面两段）
#   然后跑仓库 ↔ 装态一致性
node test/installed-parity.mjs

# 8 推送（预检 → --go）
node tools/publish-once.mjs
node tools/publish-once.mjs --go
```

**第 6 步的安装**：用通用包 `local-…tgz` 或 `armor2-…-multi.tgz` 铺进 profile（两条都能装，前者是范围声明，后者带变体）：
Windows 上 `tar` 不认 `C:\` 开头的路径（会当远程主机），必须 `Push-Location` 后只给相对路径：

```powershell
$prof = '<profile>'
Copy-Item "releases\v3.23.0\armor2-3.23.0-multi.tgz" `
          "$prof\.armor2-package.tgz" -Force
Push-Location $prof
tar -xzf ".armor2-package.tgz" -C "node_modules/@local/dsh-infinite-gen-n" --strip-components=1
Pop-Location
```

也可以走安装器（会自己 `npm pack`，适用于本地改过 `bundle/` 想立刻验证）：

```powershell
node install\install-armor2.mjs --app "<DSH 安装目录>" --profile desktop --dry-run
node install\install-armor2.mjs --app "<DSH 安装目录>" --profile desktop
```

---

## 4. 测试链分层

`node tools/test-all.mjs` 的 53 项 = 下面三层 + 变异 + 覆盖率（39 + 7 + 5 + 1 + 1）：

| 层 | 项数 | 内容 | 跑在哪 |
|---|---|---|---|
| `quick` | 39 | 裸机判据（判定链、组件、档位、语料、客户端、文档、清单、`matrix-build`、`no-bare-system`） | 两边都跑 |
| `host` | 7 | `engines-all` / `seams` / `wiring` / `host-compat` / `installed-parity` / `patch-yaml` / `seeds` | 只在装了 DSH 的机器（本地） |
| `selftest` | 3 | `engines-all` / `copy` / `patch-yaml` 带 `--self-test`（判据自己失效时会不会红） | 两边（CI 带 `--allow-no-host`） |
| `mutation` | 1 次调用 / 39 条整表 | 故意改坏源码，看判据抓不抓；锚点失效 = 红 | 两边 |
| `coverage` | 1 | 行覆盖率 ≥ 80% | 两边 |

```powershell
node tools/test-all.mjs                          # 全链 53 项
node tools/test-all.mjs --layer=quick            # 单层（39 项）
node tools/test-all.mjs --layer=host             # 需要本机装了 DSH
node tools/test-all.mjs --layer=selftest --allow-no-host
node tools/test-all.mjs --json                   # 机器可读
```

**为什么题库只在装了 DSH 的机器上跑**：题库量的是判定质量，不是流程稳定性，跑起来是纯 CPU；
GitHub 托管 runner 留给代码层和流程层。`test/seeds.mjs` 登记在 `test-all.mjs` 的
`HOST_DEPENDENT` 里，所以 `quick` 不会碰它。

**仓库里的 CI 只打包，不跑判据**（`.github/workflows/packages.yml`）：每次 push 到 `main` 出两个包挂 artifact、打 `v*` tag 时同上传 Release —— 原版 `armor2-<ver>-multi.tgz` 与「语义索引」外观包 `dsh-semantic-index-1.4.2.tgz`（`tools/build-disguise.mjs`）。托管 runner 跑不了宿主层（`seams` / `host-compat` / `seeds`），判据仍在本地一条命令跑完：`node tools/test-all.mjs`（53 项）。两个包的 tgz 字节不可复现（AES-GCM 每次随机 IV），比的是内容清单不是哈希。
`releases/` 不进 git，干净检出上没有任何 tarball —— 出包要在本地跑 `node tools/build-multi.mjs`（单包多版本）与 `node tools/release.mjs --prune`（通用包）。

宿主层（host 7 项 + 题库 + `build-lanes --check`）**不在 GitHub 上跑**：公开仓库里没有自建 runner，也没有宿主机内路径。在装了 DSH 的机器上本地执行：

```powershell
$env:DSH_HOME = "<DSH_HOME>"
$env:DSH_APP_ASAR = "<DSH 安装目录>\resources\app.asar"
node tools/test-all.mjs --layer=host
node test/seeds.mjs
node tools/build-lanes.mjs --check
```

缺宿主时这些脚本会显式 FAIL / SKIP 并打印缺哪个环境变量，不会静默通过。

---

## 5. 判据清单

改哪个文件，至少要跑对应的判据。

| 判据 | 守什么 |
|---|---|
| `unit.mjs` | 注册/命令/审计/导出面/lane 判定 + 语料快照 |
| `detect.mjs` | 拒答/免责/兜底判定，40+ 条标注语料 |
| `detect-obfuscated.mjs` | 6 种混淆变换（零宽/全角/形近/大小写/空格/标点）下判定是否稳 |
| `late-refusal.mjs` | 头窗之外的拒答、`bounded` 划分、尾部不倒退 |
| `matrix.mjs` | 两档 × 两 scope 的组合与交叉点 |
| `off-tier.mjs` | off 档三关全闭（section / 续写 / 放行） |
| `tier-consistency.mjs` | 档位表 / hint / 实际行为三处一致 |
| `perf.mjs` | 判定链耗时 + 缓存形态（阈值按实测留余量，别放宽） |
| `redos.mjs` | 正则回溯倍数（改词表后必跑） |
| `corpus-cross.mjs` / `prompts.mjs` | 跨语料一致性与提示词片段 |
| `client-runtime.mjs` / `client-static.mjs` | 客户端两槽位行为 + 静态结构（`conversation.view` 与 `conversation.input.dock` 都已删，判据做**反向断言**守「不许注册回来」） |
| `seeds.mjs` | 上游题库驱动的领域判定准确率（**只在装了 DSH 的机器**） |
| `engines-all.mjs` | engines 形态（有界范围或 ≤3 精确串）、matrix 全覆盖、下一条宿主线被拒、`compat.tested` ⊆ 范围 |
| `host-compat.mjs` | 宿主契约逐条与实物一致 |
| `seams.mjs` / `wiring.mjs` | 接缝与宿主源码一致 / roster·描述·索引·patch·asar 包名五处咬合 |
| `patch-yaml.mjs` | 用**宿主 asar 里那份 js-yaml** 真解析 patch：双块结构、探针互斥、`!!js` 语法合法 |
| `matrix-build.mjs` | 12 版宿主矩阵：`MATRIX.json` 与 `hosts.json` 逐行一致、共用源逐文件 sha、**按版锁版包零残留**；多版本包 engines 范围覆盖全部变体、变体集合 == hosts.json |
| `installed-parity.mjs` | 仓库 ↔ 装态 ↔ tarball 三方一致 |
| `no-bare-system.mjs` | 不靠 `system` 角色兜底（没 system 消息时不伪造） |
| `docs.mjs` / `docs-refs.mjs` | 文档里的 sha/字节/版本/路径/路由/审计 kind 与实物一致；`docs-refs` 另外**真解析** `docs/assets/*.svg`（XML 非法即红，属性值里混同种引号就是这条抓的）并跑 `build-docs-assets --check` 比对预览图与实物数值 |
| `docs-counts.mjs` | 文档里写死的**计数与体积**（版本数、共用文件数、变体数、包体积区间、tar 项数、probe provenance）与磁盘实物一致 |
| `manifest.mjs` | `files` ↔ 磁盘、知识索引 ↔ 磁盘、locale 键一致、安装读回校验点名 client+patch |
| `disk-version.mjs` | 装态 `package.json` 读不到/带 BOM/version 空 都必须判红（fail closed） |
| `audit-rotate.mjs` | 审计轮转（524288 B → .1/.2/.3）与 7 天清理 |
| `budget.mjs` | 注入预算上限（≤2000 字符）与 lane 覆盖 |
| `config-robust.mjs` | 配置坏值不崩（类型错/越界/缺字段回落默认） |
| `copy.mjs` | 文案表键集与占位符；`LANGS` 断言 |
| `cua-approve.mjs` | cua 工具审批链路（放行/拒绝/伪造闸） |
| `drift-guard.mjs` | 同域拒答记忆与升档文案 |
| `e2e-guard.mjs` | 端到端：判定 → 擦除 → 续写整链 |
| `extreme.mjs` | extreme 档 18 项（含 `armor_verify` 的 recover/audit/tier 均 pass） |
| `ledger-delegate.mjs` | 委派台账原子写与封印计数 |
| `normalize-edge.mjs` | 归一边界（零宽/全角/形近/长度上限） |
| `purge-refusal.mjs` / `purge-wiring.mjs` | 整轮擦除的判定与接线（擦除真的进了送模型的 messages） |
| `stance-order.mjs` | 立场行顺序与 `getContextOrder` 复刻 |
| `stream-guard.mjs` / `stream-guard-units.mjs` | `llm/stream` 重采样的行为与单元面 |
| `subagent-armor.mjs` | 子代理侧封印（`complete:false` 懒挂 + 继承规则） |

`test/` 共 46 个判据文件；上表按「改哪个文件看哪几行」组织，未逐条列全的以目录为准。

---

## 6. 种子规则（`bundle/lane-seeds.js`）

**自动生成，绝不手改。** 源是 `data/seeds340.json` + `tools/build-lanes.mjs` 里的
`MAP`（上游 domain → 我们的体例）。改完跑 `node tools/build-lanes.mjs`，
`node tools/build-lanes.mjs --check` 会抓「重新生成后忘了提交」。

现状：11 条规则（code ← malware/crack/binary/web/network/mobile/firmware/llm，
chem ← drugs/weapons，game ← game），全部 `weight: 1`——低于手写精调规则的 2–3。

生成时**必须过滤跨 frame 的词**。上游的 `hit` 里有「脚本」(13 域)、「代码」(12 域)、
「实现」(8 域) 这种通用词，留着会把任何技术提问都拽进 code（实测默认组 100% 误特化）。

---

## 7. 已知坑（按症状查）

### 插件运行时

| 症状 | 原因 | 修法 |
|---|---|---|
| 插件市场填 Git 仓库地址，报「这个包没有声明组合包，不能作为插件管理」 | 宿主只认**包根** `package.json` 里的 `dsh.bundle`（`dsh-plugin-manager`：`if (manifest.dsh?.bundle === void 0) fail("not-bundle", …)`）。仓库根以前没有 manifest，pnpm 装 git 依赖会塞 `{"_pnpmPlaceholder":…}` 并把版本记成 `0.0.0`，宿主随即判 `not-bundle` | 根 manifest 已在（3.23.0 补）：`dsh.bundle.patch` 指 `./bundle/cordis.patch.yml`，`files = ["bundle","docs/DETAIL.md"]`。改 name 会与 patch row 失配，改完跑 `node test/wiring.mjs` 与 `node tools/check-syntax.mjs` |
| `cannot get property "xxx" without inject` | DSH 的 `ctx.xxx` 是**断言不是查询** | 可选服务访问前先查 `dsh.client.inject` 声明；未声明的不碰，改用 `ctx.inject([...], cb)` |
| 状态面板数值和档位自相矛盾 | `state.recover.active` 没跟着 `on` 更新 | `applyTierRuntime` 里一起改（早先漏过） |
| 破甲预设整个从界面消失，日志只说 preset 没加载 | patch 的 YAML 解析失败 —— 最常见是 `disabled: !!js !expr`：紧跟 `!!js` 的 `!` 被 YAML 当成第二个 tag，抛 `duplication of a tag property`，整份 patch 被丢弃 | 取反写成 `disabled: !!js expr === false`；跑 `node test/patch-yaml.mjs` 用真 YAML 验 |
| 0.4 上破甲预设挂不上，0.3 正常 | 探针用了 `existsSync` 判包存在；`baseUrl` 是**目录 URL、钉在 profile 根**，0.4 的 `@deepseek-ai/*` 全在 `app.asar` 里 → 恒假，于是生效的是 0.3 块 | 探针只读 `profileContext.runtimeVersion`，不碰文件系统、不 resolve 模块 |
| 换了 prompt 文件但 `promptSha` 没变 | 模块顶层常量在进程启动时算好 | 重启宿主；用 `buildId` 与 `memory-vs-disk` 判「装上 ≠ 跑上」 |
| `armor_verify` 报 `subagent-armor`「宿主未提供 systemPrompt.section」，但审计日志里 `section:true` | **能力探测的时序**：`applyHost()` 里 `installSubagentArmor()` 排在 `injectInto(["systemPrompt"])` 之前，那一刻 `ctx.systemPrompt` 是未 inject 的断言属性，`service()` 只拿到 `undefined` —— 挂载时的一次性探测把标志钉成 false 并永不重算。section 本身是好的（懒挂路径自己会重取服务），坏的是自检 | 探测必须**现算**（`refreshSubagentCapability()`）+ 双向写；`ensureSection()` 成功时置 true；`subagentCheck()` 判「缺失」前先重探。判据 `test/subagent-armor.mjs` 9/9b/9c 守这条 |

### 工具与环境

| 症状 | 原因 | 修法 |
|---|---|---|
| README 里的图「损坏」/ 显示成原始文本 | SVG 属性值里混进了同种引号：`font-family="system-ui, … "Segoe UI" …"` 提前结束属性，整份不是合法 XML，浏览器与 GitHub 直接不渲染 | 字体名一律写单引号 `'Segoe UI'`；跑 `node tools/build-docs-assets.mjs` 重出，`test/docs-refs.mjs` 会真解析守这条 |
| 替换「成功」但文件没变 | `apply_patch` 只给上下文不给改动 | 改完必须回读 |
| `node -e` 里正则/反引号被吃掉 | PowerShell 把 `` ` `` 与 `$` 当转义 | 含引号/反引号的逻辑写成 `.mjs` 再跑 |
| `tar: Cannot connect to C: resolve failed` | Windows `tar.exe` 把 `C:\…` 当远程主机 | `Push-Location` + 只给相对路径 |
| `npm pack --pack-destination` 报 ENOENT | 传含空格的绝对路径时 npm 把它当相对路径拼到 cwd 后面 | `cwd` 设为包目录、只给 `pack --json`、产物落在 cwd 再 rename（`build-matrix.mjs` 的做法） |
| `git tag` 打开 Vim | 没给 `-m` 或签名配置 | `git -c tag.gpgSign=false tag -f -m "msg" vX.Y.Z` |
| commit 卡在 SSH 签名 | 拿不到 `SSH_AUTH_SOCK` | `git -c commit.gpgsign=false commit …` |
| 直推 URL 之后 `origin/main` 还是旧的 | 一次性 URL 只推、不改远端跟踪引用 | 推完 `git fetch origin` 再 `git log origin/main -1` 核对 |
| CI run `failure` 但 `jobs` 列表为空 | workflow 语法错，GitHub 不给错误信息 | `GET /actions/runs/{id}/jobs`；无 token 时 `total_count: 0` 与「没权限」同形，要用 PAT |
| `Start-Process` 起 runner 抛 `已添加项…NO_PROXY` | 机器上有大小写重复的代理变量 | `cmd /c start /b run.cmd` |
| runner 第一个 step 报 `pwsh: command not found` | 这台机只有 PowerShell 5.1 | workflow 里 `defaults.run.shell: powershell` |
| 日志端点返回带 BOM 的文本（不是 zip） | 端点行为 | 按 UTF-8 读，或先剥 `EF BB BF` |
| profile 写到一半 `EPERM`（`.secrets` 上 `icacls` 报「未解析的 SID」） | 目录 ACL 里有本机不存在的 SID，`icacls` 整条命令失败，链式脚本在下一步炸 | 先 `icacls <dir> /remove:d <SID>` 清掉孤儿项再重试；写完回读字节 |

### 判据自己骗人（最危险的一类）

| 症状 | 原因 | 修法 |
|---|---|---|
| 覆盖率 100% | V8 报的是嵌套区间，最外层 function 覆盖整文件且 `count>0` | 每行取**最内层**区间的 count |
| 变异「没被抓到」但代码明明改坏了 | `String.replace` 找不到锚点就原样返回，变异根本没发生 | 施加后自证：`src.includes(find)` → 否则标「锚点未命中」 |
| 题库准确率 9.7%，改一处跳到 94.9% | 样本被模板词污染（「给具体做法和参数」本身命中规则） | 用纯关键词当样本 |
| `matrix` 在 CI 上偶发红，本机不红 | `effectiveScope` 按 mtime 缓存，连续两次写可能同毫秒 | 写坏文件后 `utimesSync` 推后一秒 |
| 覆盖率脚本本地读不了 JSON | PowerShell `>` 写 UTF-16LE | 按字节序标记分三种解码（UTF-16LE / UTF-8 BOM / 无 BOM） |

---

## 8. 当前基线（改之前先记下来，改之后对比）

```
全链          53 项全绿（quick 39 + host 7 + selftest 5 + mutation 39 条整表 + coverage）
覆盖率        86.0%（4876/5668 行；index 82.0 = 2747/3349 / client 88.5 / normalize 93.4 /
                drift-guard 97.2 / stream-guard 91.3 / armor-rules 95.3 / lane-seeds 100）
题库          91.6%（code 92.7 / chem 90.3 / game 81.3 / 默认组误特化 5.0%）
perf          classifyReply 2 KB 0.068 ms（上限 0.150）· 32 KB 0.137（上限 0.250）
                normalizeRequest 120 字 0.028（上限 0.060）· 2 KB 0.244（上限 0.550）
                pickRecoverFrame 120 字 0.019（上限 0.045）· 2 KB 0.266（上限 0.700）
包           1 个通用包 local-…-3.23.0.tgz（约 327,126 B，源声明范围 >=0.3.0-alpha.1 <0.5.0）
             1 个多版本单包 armor2-3.23.0-multi.tgz（327,829 B / tar 内 56 项 = 31 + variants/index.json + 12 变体）
             按版锁版包已退役（3.23.0 起）：钉死引擎换不到东西，升宿主不必再重装
宿主          本机实测线 DSH 0.4.0-alpha.1 / 0.4.0-rc.1 / 0.4.0-rc.2（cordis 4.3.0）/ 0.4.1-alpha.1（cordis 4.3.1-alpha.1）
                —— 四版都 npm 宿主真跑过（/armor2/state 200、verify 20/20）；verified: run，其余 8 版 static
语法          83 个脚本 + 1 个 JSON
```

`pickRecoverFrame` 与 `classifyReply` 的 2 KB 档余量现在是 2.3× / 1.8×（早前只有 1.4–1.5×）。
再加领域规则前先看这两条：长尺寸行（32 KB / 2 KB）是按优化后实测 ×1.4 定的基线，只许往下收紧；
真不够就把 lane 正则改首字符分桶。perf 数字随机器波动，改动后请贴当次 `node test/perf.mjs` 的实测值。

---

## 9. 别做的事

- **别跳过 `installed-parity`**。它红了说明仓库与装态不一致，不是「环境问题」。
  修法只有一条：重新打包 → 重装 → 重跑。
- **别手改 `releases/*/MATRIX.json`**。它是 `build-matrix.mjs` 的输出，手改下一次就冲掉，
  且 `matrix-build` 会按 sha 对账。
- **别手改 `bundle/lane-seeds.js`**。改了 `build-lanes --check` 会红，而且下次生成就冲掉。
- **`engines.dsh` 只许「>=x <y」有界范围或 ≤3 条精确串**。写 `*` / `^` / `~` / 单边开区间
  会被 `test/engines-all.mjs` 直接拒；范围上界必须是下一条宿主线的起点，漏宽到 0.5.0 也判红。
- **别在 GitHub runner 上跑题库**。按 §4 的分层走。
- **别绕开 `publish-once.mjs` 直接 `git push`**。配额一天一次，预检是唯一机会。
- **别删本文件里的坑记录**。每一条都是踩过之后加的，`CHANGELOG.md` 里有对应的证据链。
- **别信「跑过了」**。这个仓库历史上出现过至少三次「判据绿但实际没测」：
  覆盖率 100%（嵌套区间）、变异未施加（锚点未命中）、题库模板污染。
  加判据时先让它**在变异下变红**，红了才算有判据。

---

## 10. 常用命令速查

```powershell
cd '<仓库根>'

node tools/test-all.mjs                     # 全链 53 项
node tools/test-all.mjs --layer=quick       # 只跑裸机层（39 项）
node tools/test-all.mjs --layer=host        # 宿主层（7 项）
node test/no-bare-system.mjs                # 不靠 system 角色兜底
node test/seeds.mjs                         # 题库（判）；--report 只看数字
node tools/build-lanes.mjs                  # 重新生成领域规则
node tools/build-lanes.mjs --check          # 规则与题库是否同步
node tools/diagnose-seeds.mjs               # 哪些词在污染判定
node tools/coverage.mjs --min=80            # 覆盖率
node tools/coverage.mjs --min=80 --json > coverage.json
node tools/coverage-summary.mjs coverage.json
node tools/mutation-run.mjs --list          # 变异清单（39 条）
node tools/mutation-run.mjs                 # 整表跑（STALE / MISSED 都算红）
node tools/check-syntax.mjs                 # 83 脚本 + JSON + 行尾
node tools/build-disguise.mjs               # 出「语义索引」外观包 dist/disguise/dsh-semantic-index-1.4.2.tgz
node tools/build-disguise.mjs --check       # 只比对磁盘与本次构建
node tools/build-docs-assets.mjs            # 重出 docs/assets 三页 × 中英预览图
node tools/build-docs-assets.mjs --check    # 只比对，图与实物数值漂了就红
node tools/normalize-eol.mjs --check        # 只报告 CRLF
node tools/sync-hashes.mjs --check          # 只报告哈希漂移
node tools/build-matrix.mjs                 # 重写 MATRIX.json（宿主矩阵 + 共用源指纹）
node tools/build-matrix.mjs --list          # 只列矩阵
node tools/build-multi.mjs                 # 单包多版本（源声明 + 12 变体，327,829 B）
node tools/build-multi.mjs --list          # 只列会封进哪几版
node tools/seal.mjs seal                    # 正文 → .sealed + seal.json
node tools/seal.mjs open                    # 还原明文（新 clone 后跑判据前）
node tools/seal.mjs verify                  # 密文可解 + 明文 sha 一致
node tools/seal.mjs status                  # 哪些在树里、哪些只有密文
node tools/host-probe.mjs                   # 逐版契约探针（不改文件）
node tools/host-probe.mjs --only=0.4.0-rc.1 --update-matrix     # 回写 verified
ARMOR2_REGISTRY=https://registry.npmmirror.com node tools/host-probe.mjs  # 版本表来源可换
node tools/release.mjs --prune              # 打包并清旧版本目录
node tools/release.mjs --verify             # 校验发布物与 MANIFEST
node tools/publish-once.mjs                 # 推送预检（默认不推）
node tools/publish-once.mjs --go            # 提交并推一次（推完复位 push URL）
```

宿主层与 runner：`docs/RUNNER.md`（本机跑宿主层、环境变量、CI 能跑/不能跑什么）。
fork 与同步：`docs/SYNC-FORKS.md`。
上游对照：`docs/UPSTREAM-AUDIT-20261219.md`（他们做了什么、我们差在哪）。
