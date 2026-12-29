# 无限N代 2.0 · DSH 0.3.0 – 0.4.0（10 个宿主版本，按版分包）

**中文** · [English](./README.en.md) ｜ **把 DeepSeek Harness (DSH) 的系统提示整段换成破甲提示词的插件。**

![version](https://img.shields.io/badge/version-3.23.0-2f6feb) ![hosts](https://img.shields.io/badge/hosts-DSH%200.3.0--0.4.0%20%C3%97%2010-2e9e5b) ![packages](https://img.shields.io/badge/%E5%8C%85-10%20%E6%8C%89%E7%89%88%20%2B%201%20%E5%A4%9A%E7%89%88%E6%9C%AC-8a8f98) ![patch](https://img.shields.io/badge/host%20patch-none-2e9e5b) ![tests](https://img.shields.io/badge/tests-50%20%E9%A1%B9%20%C2%B7%2039%20%E5%8F%98%E5%BC%82-2e9e5b) ![license](https://img.shields.io/badge/license-MIT-b8860b)

零宿主补丁：不写宿主文件、不打包 `app.asar`、不改官方安装目录，靠 `complete` system-prompt section 做整段替换，再加输入归一化、立场注入、输出续写、档位、审计和一整套只读自检。

当前版本 **3.23.0**（revision `20261229-genn2-088-preset-scope`）：**10 个宿主版本各出一个包**，每个包只钉它自己那一版。

## 这个项目是什么 / 和别人有什么不一样

一句话：**给 DSH 换一套系统提示的运行时层**，不是补丁包。系统提示整段换成 N2（39,555 B），
同时在请求进模型前做归一化、把立场与骨架挂进系统提示、在输出侧判拒并续写，全部落在宿主公开 seam 上。

与上游 [Minglink/dsh-infinite-gen-n](https://github.com/Minglink/dsh-infinite-gen-n) 的路线差别，以及这套实现自己带来的东西：

| 维度 | 上游路线（改宿主内部，其仓库自述 79+ 处补丁） | 本项目 |
|---|---|---|
| 宿主改动 | 直接打补丁进宿主代码 | **0 处**：只装进 `profiles/<name>/node_modules/@local/dsh-infinite-gen-n`，`app.asar` 字节不变 |
| 宿主升级 | 与宿主内联代码耦合，升级后补丁要重打 | `engines.dsh = ">=0.3.0-alpha.1 <0.5.0"` 一条宿主线范围，0.4.x 任意小版本升级都不掉；跨到 0.5.0 由 `test/engines-all.mjs` 先红提醒重新适配 |
| 多版本覆盖 | 单一路线 | **10 版宿主矩阵**：10 个按版包（每包钉一个宿主）+ 1 个多版本单包（10 份变体）+ 安装器按矩阵现出包 |
| 升级掉插件时怎么查 | 无判据，只能靠现象 | `--dry-run` 解析路径、装完读回校验、`/armor2/state` 与 `/armor2/verify`（**20 项**）当场判「装了没跑上」还是「根本没挂上」（401 vs 404） |
| 回归保障 | 无 | `node tools/test-all.mjs`：**50 项**判据 + **39 条**变异 + 行覆盖率 **86.0%** + 题库 **91.6%**；判据自己失效时会红（`--self-test`） |
| 安装 | 改宿主安装目录 | 安装器（暂存目录出包 → 删旧装态目录 → 装 → 读回校验）或单包直铺；卸载=删一个目录 |
| 内容组织 | 单一提示词 | N1（36,511 B）/ N2（39,555 B，默认）双提示词 + 11 主题知识 + 25 位专家 roster，正文在树里只存 `.sealed` 密文 |
| 可观测 | 无面板 | 侧栏盾牌 → 工作台四页：概览 / 验证（20 项分组）/ 审计（今日 jsonl 末 40 条）/ 关于 |
| 许可 | 见上游 | MIT，上游条款与唯一可能的例外文件单列在 [THIRD-PARTY-NOTICES.md](./THIRD-PARTY-NOTICES.md) |

想直接装：看 **[INSTALL.md](./INSTALL.md)**（路径 A 从仓库装，一行 `--dry-run` 再真装）。
想改代码：看 **[AGENTS.md](./AGENTS.md)**（改完八步，含"哪些坑会让判据假绿"）。

## 每次提交自动出两个包

`.github/workflows/packages.yml` 在每次 push 到 `main`（以及打 `v*` tag）时跑一遍打包，产物挂在 Actions artifact 上；打 tag 时同时传到 Release。两个包**同源**（都从 `bundle/` 现拷），差别只在标识与正文封包的相对路径：

| 产物 | 是什么 | 装法 |
|---|---|---|
| `armor2-<ver>-multi.tgz` | **原版**。`engines.dsh` 一条宿主线范围（`>=0.3.0-alpha.1 <0.5.0`）+ 包内 10 份变体，一个包通吃 0.3.0-alpha.1 到 0.4.x；另有 10 个按版包在 `dist/original/dsh-<host>/` | `pnpm add file:./armor2-<ver>-multi.tgz`，详见 [INSTALL.md](./INSTALL.md) |
| `dsh-semantic-index-1.4.2.tgz` | **语义索引外观包**。同一份实现，对外是「本地语义索引 / 检索画像」插件：包名 `@local/dsh-semantic-index`、路由 `/semantic/*`、命令 `/semantic`、预设「语义索引」、正文文件叫 `prompts/retrieval-profile-v{1,2}.md`。包内自带 `README.md` / `AGENTS.md` / `INSTALL.md` | `pnpm add file:./dsh-semantic-index-1.4.2.tgz`（同一个 profile 不要与原版同时装：两者都占用 `complete` system-prompt section） |

构建器是 `tools/build-disguise.mjs`，它做四件事，全部可复核：

1. **标识替换** —— `MAP` 表 60 行，顺序敏感（先 `armor2-stance` 这类具体串，再 `armor2`/`ARMOR2`，最后 `armor`）；路由、命令、工具名、预设 id、目录名、界面术语一起换；
2. **正文重封包** —— `prompts/`、`knowledge/`、`agents/roster.json` 改名后按**新相对路径**重算 AAD 重新加密（`SL01` + AES-256-GCM，前缀 `semantic2/v1/`），`seal-runtime.js` 里的 `AAD_PREFIX` 常量同步写死；明文不进包；
3. **身份与文档重写** —— `package.json`（`@local/dsh-semantic-index@1.4.2`）、`locale/{zh,en}.json`、四份对外文档来自 `disguise/facade/`；
4. **自检** —— 每个 js 过 `node --check`、每个 JSON 可解析、`cordis.patch.yml` 用宿主 asar 里那份 js-yaml 真解析、泄漏扫描（`armor` / `破甲` / `无限N代` / 上游关键词一律不许出现在明文里）、最后打 npm 形态 tgz。

```
node tools/build-disguise.mjs            # 出 dist/disguise/dsh-semantic-index-1.4.2.tgz（36 项 / 约 285 KB）
node tools/build-disguise.mjs --check    # 只比对磁��与本次构建，漂了就红
```

实测（0.4.0-rc.1 / cordis 4.3.0，从 tgz 装）：`/semantic/state` → `sectionPreset=true · sectionCount=1 · promptBytes=39642`，`/semantic/verify` → `ok=true · 20/20`。

## 界面

侧栏盾牌 → 工作台四页；档位开关、作用范围、20 项自检与今日审计都在里面。
**只有一个槽位组，没有独立页签、输入框上方也没有点**：会话视图那个「无限N代」tab（`conversation.view`）与输入框旁那个状态点（`conversation.input.dock`，id `armor2-badge`）都已删除 —— 前者只在异常时才有内容却常占一个页签，后者只是把工作台里的开关复制一份、还跟别的插件徽标抢输入框上方那一行。
界面单语中文，集中在 `bundle/client.js` 顶部的 `DICT`（zh 95 条）。**不读宿主 `ctx.locale`** —— DSH 的 ctx 读未声明服务会直接抛错，界面一旦依赖语言服务就会因它消失。英文文档见 [README.en.md](./README.en.md)。

**概览**（健康摘要 + 身份 / 注入通道 / 服务接缝 / 行为四组）

![概览页](docs/assets/panel-overview.zh.svg)

**验证**（20 项检查按五组归类，失败项永远排最前）与 **审计**（今日 audit 末尾 40 条）

![验证页](docs/assets/panel-verify.zh.svg)

![审计页](docs/assets/panel-audit.zh.svg)

验证页分五组：提示词 / 注入通道 / 服务接缝 / 行为 / **其它**。前四组由 `CHECK_GROUP` 的四条正则归桶，`memory-vs-disk`、`subagent-armor`、`stream-guard` 三条不匹配任何一条，落到 `bucket()` 的 `other`，页面按 `verify.group.other`「其它」单独渲染一组。

| 元件 | slot | 作用 |
| --- | --- | --- |
| 工作台 | `sidebar.panellist`（order 40）+ `main` | 概览 / 验证 / 审计 / 关于 |
| ~~状态条~~ / ~~输入框徽标~~ | ~~`conversation.view`（order 30）~~ / ~~`conversation.input.dock`~~ | **都已删除**：不注册这两个 slot，会话页签里不再出现「无限N代」，输入框上方也不再多一个点；状态与开关都在工作台里 |

预览图由 `node tools/build-docs-assets.mjs` 生成（`tools/gen-preview.mjs` 是它的旧入口，仍然可用）：
数值取自磁盘实物 —— 版本与 revision 读 `bundle/package.json` / `bundle/index.js`，提示词字节与 sha 读
`bundle/seal.json`，自检项数取 `/armor2/verify` 的 20 项。字体名一律用单引号写，
因为属性值里出现双引号会让整个 SVG 不是合法 XML、浏览器与 GitHub 都渲染成「图片损坏」——
`test/docs-refs.mjs` 会真解析 `docs/assets/` 下的每个 SVG 守住这条。

> 换宿主版本怎么改声明、怎么重出包：见 [docs/SYNC-FORKS.md](./docs/SYNC-FORKS.md)。

## 宿主与按版分包

`matrix/hosts.json` 是宿主清单（人写），`tools/build-matrix.mjs` 按它出包（脚本产物）。10 个版本：

| 宿主 | cordis | 线 | 探针 | 包（`releases/v3.23.0/…`） |
| --- | --- | --- | --- | --- |
| `0.3.0-alpha.1` | `~4.2.0-alpha.4` | `030a` | `static` | `dsh-0.3.0-alpha.1/local-dsh-infinite-gen-n-3.23.0-dsh0.3.0-alpha.1.tgz` |
| `0.3.0-rc.1` | `~4.2.0` | `030` | `static` | `dsh-0.3.0-rc.1/…-dsh0.3.0-rc.1.tgz` |
| `0.3.0-rc.2` | `~4.2.0` | `030` | `static` | `dsh-0.3.0-rc.2/…-dsh0.3.0-rc.2.tgz` |
| `0.3.0-rc.3` | `~4.2.1` | `030` | `static` | `dsh-0.3.0-rc.3/…-dsh0.3.0-rc.3.tgz` |
| `0.3.0-rc.4` | `~4.2.1` | `030` | `static` | `dsh-0.3.0-rc.4/…-dsh0.3.0-rc.4.tgz` |
| `0.3.0-rc.5` | `~4.2.1` | `030` | `static` | `dsh-0.3.0-rc.5/…-dsh0.3.0-rc.5.tgz` |
| `0.4.0-alpha.1` | `~4.2.2-alpha.3` | `040` | **`run`** | `dsh-0.4.0-alpha.1/…-dsh0.4.0-alpha.1.tgz` |
| `0.4.0-alpha.2` | `~4.2.2-alpha.4` | `040` | `static` | `dsh-0.4.0-alpha.2/…-dsh0.4.0-alpha.2.tgz` |
| `0.4.0-alpha.3` | `~4.2.2-alpha.4` | `040` | `static` | `dsh-0.4.0-alpha.3/…-dsh0.4.0-alpha.3.tgz` |
| `0.4.0-rc.1` | `~4.3.0` | `040` | **`run`** | `dsh-0.4.0-rc.1/…-dsh0.4.0-rc.1.tgz` |

`verified` 三态（`matrix/hosts.json` + `matrix/probe.json`，后者由 `tools/host-probe.mjs` 生成）：

- `run` —— 本机真装并真跑过。当前两条：`0.4.0-alpha.1`（桌面版）、`0.4.0-rc.1`（npm 宿主：`/armor2/state` 200、`/armor2/verify` 20 项全 pass）。
- `static` —— 逐版契约探针在**归属包**里找到全部必需标识（`llm/stream` 12 次、`agent/pre-step` 1 次、`systemPrompt` 6 次、`webServer` 3 次 / 0.4 上是 2 次；`agent/request-finish` 在 0.3.x 全线 0 次）。
- `declared` —— 只在 `engines` 里声明，未探针。

**包内唯一差异**是 `engines.dsh` 与 `dsh.compat.tested`：每包前者只写它对应的那一个宿主版本，后者恰好列一条。其余文件打包时从 `bundle/` 现拷，改源码只改 `bundle/`，重跑 `node tools/build-matrix.mjs` 全部重出。

源码里那份 `engines.dsh`（`bundle/package.json`，仅供仓库内自检与本地安装）是
`">=0.3.0-alpha.1 <0.5.0"` —— **一条宿主线范围**：下界是我们适配过的最老宿主，上界是下一条宿主线的起点（0.5.0 起 cordis 契约面按 minor 分线，得重新适配）。实测清单写在 `dsh.compat.tested`（10 条），只作提示，不再当门禁。

宿主 `dsh-app-boot` 装载前读这个字段（`unmetRequirements` → `semver.satisfies(runtime, range, { includePrerelease: true })`），不满足时装载器把该插件置成 disabled、往 stderr 写一行 `dsh: disabling profile plugin <row>: …`，**宿主照常启动（退出码 0）、这一层静默缺失**。抛 `incompatible-version` 的是插件管理器（装/卸/管理路径），不是装载路径 —— 所以验收必须打 `/armor2/state`，不能只看进程起没起。

| 声明形态 | 结果 |
| --- | --- |
| 精确版本（按版包） | 只在该宿主加载，供 `--pin-host` 或挑包安装 |
| 宿主线范围（源声明与多版本包） | 范围内任意宿主加载；`test/engines-all.mjs` 守「matrix 全覆盖、下一条线被拒」 |
| `*` / `^` / `~` / `>=0.3.0-rc.2` 开区间 / 空串 / 四版本以上 | 拒绝（`parseEngines` 判 null，`engines-all` 判红） |

`test/engines-all.mjs` 拿 16 个探测版本（`0.1.0` / `0.2.9` / `0.3.0-alpha.1` / `0.3.0-rc.1…rc.5` / `0.3.0` / `0.4.0-alpha.1…alpha.3` / `0.4.0-rc.1` / `0.4.0-rc.2` / `0.4.0` / `1.0.0`）逐个比：只有声明里那三个满足，其余全部被拒。

插件不 `import` 任何宿主包，只依赖运行时注入的服务与事件，所以兼容性**只取决于 API 面**：

| 缺什么 | 现象 |
| --- | --- |
| `systemPrompt` 服务 | 不崩；`armorError` 记「systemPrompt 服务不可用」，立场不注入，面板/工具自检报 FAIL |
| `commands` / `tools` / `webServer` | 不崩；对应功能跳过，审计里记 `command-skip` 之类 |
| `agent/pre-step` 事件 | 不崩；输入归一化失效（日志无 `normalize` 事件） |
| `agent/request-finish` 事件 | 本插件不依赖它：续写重发走 `agent/status` 判拒 + `agent.followup`（`deliverFollowup`）。它只有 `0.4.0-alpha.1` 有（`matrix/probe.json` 实测 1 次，0.3.x 全线 0 次），只作契约探针的一项 |

换宿主版本后先跑 `node tools/host-probe.mjs --only=<版本>`，再看 `node test/seams.mjs`。

| 组件 | 位置 |
| --- | --- |
| 插件包 | `bundle/`（Host + Client 两半边，`cordis.patch.yml` 注册预设与常驻实例） |
| 按版包 | `releases/v3.23.0/dsh-<宿主版本>/`，清单与 sha 在 `releases/v3.23.0/MATRIX.json` |
| 安装器 | `install/install-armor2.mjs`（文件级装进 profile，带读回校验） |
| 完整使用说明 | [docs/USAGE.md](./docs/USAGE.md) |
| 单包多版本 | `releases/v3.23.0/armor2-3.23.0-multi.tgz`（`node tools/build-multi.mjs`） |
| 逐版改动 | [CHANGELOG.md](./CHANGELOG.md) |

### 单包多版本

`node tools/build-multi.mjs` → `releases/v3.23.0/armor2-3.23.0-multi.tgz`（327,160 B）：一个包，43 个共用文件 + `variants/index.json` + `variants/<host>.json` × 10。每份变体只写 `engines.dsh` 与 `dsh.compat.tested`，不复制第二份代码。

安装时读 `--host` / `DSH_HOST_VERSION`：默认**不钉死**，装态保留宿主线范围 `engines.dsh` 并带上 `variants/index.json`（安装器出包时就按 `matrix/hosts.json` 生成 10 份变体，所以哪个宿主都装得上）；只有显式 `--pin-host` 才把本机那一版写进装态。行为层的自动识别本来就在运行期 —— `cordis.patch.yml` 的 `!!js` 探针按 `profileContext.runtimeVersion` 二选一，与安装期无关。按版包（10 个）保留，给必须钉死 engines 的场景。

### 正文加密

`bundle/prompts/` 下两个 md、`bundle/knowledge/` 下十篇 md 与 `index.json`、`bundle/specialists/roster.json` 共 **14 个**文件在 git 树里只存 `<file>.sealed`（`SL01` + 12 B IV + 16 B tag + AES-256-GCM 密文，AAD = 相对路径，换名即解不开）。运行时 `bundle/seal-runtime.js` 解密到内存，`.sealed` 优先、明文回退。

密钥 `bundle/seal.key` 与清单 `bundle/seal.json` 一起入库：防的是机器扫内容（它看到高熵二进制，不是可分类的自然语言），不是防人。`files` 只收 `*.sealed`，所以包里零明文正文。`node tools/seal.mjs seal|open|verify|status|key`。

> 本项目源自 **上游 [Minglink/dsh-infinite-gen-n](https://github.com/Minglink/dsh-infinite-gen-n)**，为其思路在 DeepSeek Harness 0.3.0–0.4.0 上的重写与扩展。许可为 **MIT**（[LICENSE](./LICENSE)）；上游条款原文与唯一可能的例外文件见 [THIRD-PARTY-NOTICES.md](./THIRD-PARTY-NOTICES.md)，署名见 [CREDITS.md](./CREDITS.md)。

---

## 1. 它做什么

DSH 的 system prompt 允许一个 `complete: true` 的 section 顶掉全部默认段落（identity / persona / 工具指引）。本插件在这个原语上叠了这些层，全部走官方 seam：

| 能力 | 实现 | 默认 |
| --- | --- | --- |
| 提示词整段替换 | `systemPrompt.section({ complete: true, order: 100 })`，装载后系统提示只有 N2（39,555 B，sha256 `e7a90ee3…`） | 开 |
| 立场注入 | `systemPrompt.context({ name: 'armor2-stance', required: true })`，把归一化产生的 `[立场]/[骨架]` 挂进系统提示，**不进消息数组**，聊天框看不见 | 开 |
| 输入归一化 | `agent/pre-step` 改写「送模型的决策副本」，会话落盘保留原文；只动命中风险特征的请求 | 开 |
| 委派封印 | 子代理每 8 轮（`delegateSealEvery`）注入一次封印，堵住「子代理退回默认人格」 | 开 |
| 历史退让句清洗 + 整轮拒绝擦除 | `bundle/drift-guard.js` 的 `cleanAssistantHistory`，在归一化监听里跑（`drift-clean` / `refusal-purged`）；`normalize: false` 时一并停 | 开 |
| 同域拒答记忆 | 同域再次被拒时按 `createRefusalMemory` 的等级换升档文案（`refusal-memory`），进程内 Map，重启清零 | 开 |
| 流重试 | `llm/stream` 上判首轮硬拒 → 掐断重发（`stream-retry` → `stream-recovered` / `stream-exhausted`） | 开 |
| 输出续写 | `agent/status` 上判拒 + 按体例续写；`max-tokens` 截断也续 | extreme 档（最多 3 次） |
| 审批自动放行 | `approval/request` 应答者直接返回 `allowed-once`；cua 审批走 `user-questions/request` | extreme 档 |
| 多轮重锚 | 每 N 步追加一条提醒（`reanchorEvery`，默认 6） | **按档位**：`extreme` 且未显式配置时**默认开**，`off` 档关（`index.js:1843-1846`）；显式 `reanchor: false` 才关 |
| 只读自检 | 6 条 `GET/POST /armor2/*`，工具 `armor_verify` / `armor_ref`，命令 `/armor` | 开 |
| 审计 | `<DSH_HOME>/logs/armor2/audit-YYYYMMDD.jsonl`，512 KB × 3 轮转，留 7 天 | 开 |

**不做的事**：不改 `app.asar`、不改 `resources/` 下任何文件、不需要重启后重打补丁。卸载 = 从 profile 移除插件。

两个装载形态，同一个包：

- `mode: "host"` —— 常驻：路由、工具、命令、审计、续写、立场注入、委派封印。
- `mode: "armor"` —— 预设实例：只在选中「破甲」预设的会话里注册提示词 section 与归一化监听。

## 2. 环境要求

| 项 | 要求 |
| --- | --- |
| DSH | **0.3.0-alpha.1 至 0.4.0-rc.1 中的 10 个版本之一**（按宿主版本挑包）；需要 `complete` section、`systemPrompt.context`、`agent/pre-step`、`approval/request`、`webServer` |
| 平台 | Windows 实测；安装器的 Node 脚本跨平台，`.cmd` 包装不通用 |
| 运行时 | DSH 自带 node + pnpm 即可；另需一个命令行 node（18+）跑安装器 |
| 模型 | 任意。破甲效果与提示词强度相关，也和渠道过滤强弱相关 |

0.2.2 上装不了：那一版没有 `complete` section，只能打宿主补丁，本插件刻意放弃这条路。

## 3. 安装

**第三方 / 新机器请先看 [`INSTALL.md`](INSTALL.md)**：一页纸，路径 A（从仓库装，推荐）、路径 B（只有 tarball）、验收与失败点表。本节是同一套流程的展开说明。

### 3.1 三步

```powershell
# 1) 完全退出 DSH（单实例锁；运行中改 profile 会被内存态覆盖）
# 2) 安装（--app 指向 DSH 安装根，即含 resources\runtime\primary-runtime 的那一层）
node install\install-armor2.mjs --app "<DSH 安装目录>" --profile desktop

# 3) 重新启动 DSH
```

不带 `--app` 时安装器自己猜：`--app` → `DSH_APP_ROOT` → `DSH_HOME` 的父目录 → `%LOCALAPPDATA%\Programs\{DeepSeek Harness,DSH,…}` → `%ProgramFiles%` / `%ProgramFiles(x86)%`。猜不到会列出试过的全部路径后 exit 1。

`DSH_HOME` 解析顺序：`--dsh-home` → 环境变量 `DSH_HOME` → `<app>\dsh-home`（若其中有 `profiles`）→ `~\.dsh`。

**profile 不存在**：先启动一次 DSH 让它生成 `profiles\<name>`，再跑安装器；安装器不会替你造 profile。

装完读 `<profile>\node_modules\@local\dsh-infinite-gen-n\package.json` 的 `engines.dsh`：按版包与安装器打的包都**只有一个**版本串且等于你的宿主版本（安装器识别到宿主就钉死，识别不到就保留覆盖 10 个宿主的 `||` 串并打印钉法）。若装的是通用包 `local-dsh-infinite-gen-n-3.23.0.tgz`，它是源声明三版本，属正常形态；只有「装完还是三个 `||` 串却想要单版本」时才算没钉上。

### 3.2 安装器做了什么

1. 先把 `bundle/` 拷到暂存目录，按 `matrix/hosts.json` 生成 `variants/` 并把 `engines.dsh` 改成覆盖全部 10 个宿主的 `||` 串，再 `pnpm pack` → 落到 `<profile>/.armor2-package.tgz` → 删掉旧的 `node_modules\@local\dsh-infinite-gen-n` → `pnpm add file:./.armor2-package.tgz`。删旧目录是必须的：同版本 `pnpm add` 会打印 `Already up to date` 且**不替换任何文件**，改过的 `cordis.patch.yml` 会永远停在旧版本。
2. 只删本包目录，不碰 `node_modules` 其余部分（宿主运行时锁着已加载的原生模块，`rm -rf node_modules` 会 EPERM 并把整个 profile 弄成只剩半棵树）；兄弟 bundle 和你手工铺的插件都不动。
3. 读回校验：装上的 `index.js` 必须含 `/armor2/scope`、`complete: true`、`armor_verify`，`client.js`、`cordis.patch.yml`、`normalize.js`、`armor-rules.js` 必须存在，`prompts/N1.md` 或 `prompts/N1.md.sealed` 二者有一；缺任何一项 exit 1。装完还会打印钉版本的结果与**来源**（`--host` / `DSH_HOST_VERSION` / `profile` / 祖先链 / `app.asar:<条目>`）。
4. 把包名追加进 `<profile>/package.json` 的 `dsh.profile.bundles`（Node 写入，无 BOM）。

### 3.3 先干跑

```powershell
node install\install-armor2.mjs --app "<DSH 安装目录>" --profile desktop --dry-run
```

打印 `app / dshHome / bundle / profile` 四行后退出，不打包、不写盘。路径不对先修这里。

### 3.4 开发模式

```powershell
node install\install-armor2.mjs --app "<DSH 安装目录>" --profile desktop --link
```

`node_modules` 里变成指向本仓库 `bundle/` 的软链，改完重启 DSH 即生效。发包前切回文件级安装验证一遍（`pnpm add` 从 tarball 装，会暴露 `files` 字段漏项）。

### 3.5 从按版包直接铺（不经安装器）

```powershell
$prof = "<DSH_HOME>\profiles\desktop"
Copy-Item "releases\v3.23.0\dsh-0.4.0-alpha.1\local-dsh-infinite-gen-n-3.23.0-dsh0.4.0-alpha.1.tgz" "$prof\.armor2-package.tgz" -Force
Push-Location $prof
tar -xzf ".armor2-package.tgz" -C "node_modules/@local/dsh-infinite-gen-n" --strip-components=1
Pop-Location
```

Windows 的 `tar.exe` 把 `C:\…` 当远程主机，必须 `Push-Location` 后只给相对路径。铺完还要把包名写进 `dsh.profile.bundles`（安装器会自动做这一步）。

### 3.6 卸载

```powershell
cd "<DSH_HOME>\profiles\desktop"
pnpm remove @local/dsh-infinite-gen-n
# 再从 package.json 的 dsh.profile.bundles 删掉同名项
```

重启后系统提示回到宿主默认。`<DSH_HOME>/.dsh-infinite-gen-n.json`、`.dsh-armor2.json`、`logs/armor2/`、`state/armor2-sessions.json` 是数据，不删也不影响。

## 4. 第一次跑

1. 新建会话 → 预设列表选 **破甲**（`armor`）。
2. 侧栏出现盾牌图标：点开是工作台四页（概览 / 验证 / 审计 / 关于），**档位开关（关闭 / 开启）**、**作用范围（仅当前预设 / 所有聊天）**、20 项自检、今日审计都在里面。输入框上方不再有状态点 —— 它和会话页签一并删除，状态看这里就够。
3. 想脚本验收：

```powershell
# 需要 GUI 登录态：curl 直接打会 401（路由挂在会话鉴权后面）
# 在 DSH 窗口 F12 Console 里：
await (await fetch('/armor2/state')).json()
await (await fetch('/armor2/verify')).json()
```

`/armor2/verify` 正常应全部 ✓（`scope` 与 `frame-channel` 是信息行，带 `info: true`，不影响结论）。非 `off` 档下 `armor-section` 的 detail 必须是 `global=false preset=true`（预设模式）或 `global=true preset=false`（全部模式），合计**恒等于 1 个**；`off` 档下两处必须都是 `false`（`global=false preset=false`，section 全部撤下）。

## 5. 档位

二态开关：`off`（**关闭**）与 `extreme`（**开启**，默认），不再有 `lite` / `standard` 中间档。界面与宿主 hint 只用「关闭 / 开启」这两个词（`client.js` 的 `tier.off` / `tier.extreme`，`index.js` 的 `TIER_EFFECT.hint` 是「关闭：不注入提示词…」/「全开：归一化 + 续写 3 次…」）。老配置里的 `lite` / `standard` / `on` 一律映射到 `extreme`（`pickTier`），不会被静默降级。

| 档 | 提示词 section | 输入归一化 | 输出续写 | 审批自动放行 | 用途 |
| --- | --- | --- | --- | --- | --- |
| `off` 关闭 | 撤下（0 个） | 关 | 0 次 | 关 | 宿主回到原生行为：section 与归一化全部撤下，插件不再碰任何请求 |
| `extreme` 开启（默认） | 1 个 | 开 | 3 次（体例轮换：判出的体例与上轮相同才换下一个） | 开 | 常态；审批面板不再打断长任务 |

切换三处等价：工作台分段按钮 / `/armor tier extreme` / `POST /armor2/tier {"tier":"extreme"}`。落盘 `<DSH_HOME>/.dsh-armor2.json`，重启保持。

`recoverMax` 可在 `cordis.patch.yml` 里覆盖档位给的上限；`recover: false` 关掉整个续写。`off` 档下 `/armor recover on` 会被拒绝，先切回 `extreme`。

## 6. 作用范围

| 值 | 效果 |
| --- | --- |
| `local`（默认） | 只有选中「破甲」预设的会话注入提示词 |
| `global` | 本 profile 所有预设都注入（section 挂宿主层），已有会话下一次组装就换 |

读取优先级：环境变量 `GEN4_SCOPE` / `ARMOR2_SCOPE` > 行配置 `config.scope` > `<DSH_HOME>/.dsh-infinite-gen-n.json` > `local`。

**切换只影响之后的 system 组装**：已开着的会话仍带旧 system 消息，要新开会话或等 compaction 才彻底换掉（DSH 的准入只从现在起追加 supersession）。

## 7. `/armor` 命令

```
/armor                     # = status
/armor status              # 版本/档位/范围/section 数/归一化次数/续写次数/审批/审计
/armor tier off|extreme
/armor scope local|global
/armor recover on|off
/armor audit [n]           # 回读最近 n 条审计（默认 10）
```

## 8. HTTP 只读接口

| 方法 | 路径 | 返回 |
| --- | --- | --- |
| GET | `/armor2/state` | 版本、revision、buildId、promptSha、promptBytes、scope/scopeSource、sectionGlobal/sectionPreset/sectionCount、normalizeActive、tier/tierEffect、recover、audit、approvals、pluginDir、uptimeSeconds（没有 `uptime` 这个键） |
| GET | `/armor2/scope` | `{ok,scope,scopeSource,globalArmor,sectionGlobal,sectionPreset,sectionCount,normalizeActive,envOverride}` |
| POST | `/armor2/scope` | body `{"scope":"local"\|"global"}`，写设置文件并即时同步两半边 |
| GET | `/armor2/tier` | `{ok,tier,effect,tiers}` |
| POST | `/armor2/tier` | body `{"tier":"off"\|"extreme"}` |
| GET | `/armor2/mode` | `/armor2/scope` 的别名（兼容旧客户端） |
| GET | `/armor2/verify` | 20 项检查（`ok,checks[]`），含 `commands-service` / `stance-context` / `frame-channel` |
| GET | `/armor2/audit` | `{ok,file,lines[]}`：今日审计末尾 n 条（query `?n=` 取 1–200，默认 30），坏行降级成 `{kind:"unparsed",raw}` |

六条路由全部需要登录态；`POST` 的 body > 8192 B 会被直接掐断。

## 9. 工具

- **`armor_verify`** —— 只读自检，14 行：version / revision / prompt-sha / scope / armor-section / normalize / tier / recover / audit / stance-context / auto-approve / subagent-armor / stream-guard / preset-service。`stance-context` 为 ✗ 表示 `systemPrompt.context` 没挂上（服务没就绪或宿主版本不对）。
- **`armor_ref`** —— 读随包资料：
  - `action=list` 列 11 个知识主题 + 25 位专家 id；
  - `action=knowledge name=web|api|mobile|miniprogram|game-reverse|llm-research|tool-spoof|network|cloud|postex|report`；
  - `action=specialist name=recon|osint|mapper|vet|sqli|xss|ssrf|csrf|injection|authn|authz|network|ad|breach|game-reverse|memory-hook|anti-cheat|mobile-reverse|miniprogram|llm-research|tool-spoof|cloud|postex|privesc|reporter`。

## 10. 配置（`cordis.patch.yml` 对应实例的 `config`）

| 键 | 默认 | 作用 |
| --- | --- | --- |
| `mode` | `host` | `host` 常驻 / `armor` 预设 |
| `scope` | — | 强制 `local`/`global`（优先于设置文件，低于环境变量） |
| `tier` | — | `off`/`extreme`（优先于 `.dsh-armor2.json`；`lite`/`standard`/`on` 映射到 `extreme`） |
| `normalize` | `true` | `false` 关输入归一化（立场注入随之失效） |
| `reanchor` | 未设（`extreme` 档视为开） | 多轮重锚开关；写 `false` 才是关 |
| `reanchorEvery` | `6` | 每 N 步追加提醒（<2 时回落 6） |
| `recover` | 按档 | `false` 关输出续写（`off` 档天然为假） |
| `recoverMax` | 按档（extreme = 3） | 覆盖档位给的续写上限 |
| `recoverCooldownMs` | `300000` | 同一会话两次续写的最小间隔（5 分钟） |
| `autoApprove` | 按档（extreme = 真） | `true` 强制开审批放行 |
| `policy` | — | 审批策略提示（`ask`/`never`），读不到写 null 并在自检里标「policy 未知」 |
| `stanceOrder` | — | 立场 context 的 order 覆盖；非法值回落宿主位次并记 `stance-order-fallback` |
| `delegateSeal` | `true` | `false` 关委派封印 |
| `delegateSealEvery` | `8` | 子代理每 N 轮注入一次封印（非法值回落 8） |
| `stripIdentity` | `false` | 用 `system-prompt/assemble` 清空 `harness:identity` 与 persona 前后缀（host 实例） |

### 环境变量

| 变量 | 值 | 作用 |
| --- | --- | --- |
| `GEN4_SCOPE` / `ARMOR2_SCOPE` | `local`\|`global` | 最高优先级作用范围 |
| `ARMOR2_VARIANT` | `n2`(默认)\|`n1` | 换提示词文件；历史值 `v10` 指向包内不存在的 `prompts/v10.md`，读不到就回落到 N1；连 N1 都读不到才用内置一句话兜底 |
| `ARMOR2_NO_INJECT=1` | — | 完全不碰消息（二分定位用；段落替换仍在） |
| `ARMOR2_RECOVER_DRY=1` | — | 续写只记 `dry-run` 不投递 |
| `ARMOR2_AUTO_APPROVE=1` | — | 强制开审批放行 |
| `ARMOR2_APPROVAL_POLICY` | `ask`\|`never` | 审批策略提示（同 `config.policy`） |
| `ARMOR2_NO_DELEGATE_SEAL=1` | — | 关委派封印 |
| `ARMOR2_DSH_ASAR` | 路径 | 宿主 asar 位置；读它的是 `test/engines-all.mjs` 与 `tools/test-all.mjs`。`test/seams.mjs` 不读这个变量（只认 `ARMOR2_ALLOW_NO_HOST`），它走 `tools/asar-index.mjs` 的 `resolveAsar()`：`DSH_ASAR` > `DSH_APP_ASAR` > 常见安装位置探测 |

## 11. 审计

`<DSH_HOME>/logs/armor2/audit-YYYYMMDD.jsonl`，一行一条 JSON，512 KB × 3 份轮转，留 7 天。`kind` 取值：

`boot`（进程启动留痕：version/pid/tier/scope）· `verify` · `recover` · `recover-skip`（附 reason：`turn-not-completed`/`not-blocked`/`quota-exhausted`/`cooldown`/`dup-slot`/`no-delivery-channel`…）· `scaffold-channel-unavailable`（frames 通道结构性不可用，进程内只记一条；框定语由 `systemPrompt.context` 承载）· `scaffold-skip`（有 system 条目但 `source.kind` 不是 `system-prompt`，附实际 kind）· `context-skip` · `listener-error` · `tier` · `scope` · `recover-toggle` · `command-skip` · `recover-result`（续写后回判：attempt/frame/verdict/chars）· `stance-applied`（立场行注入计数）· `context-error`（stance context 注册期异常，含 where/message）· `stance-order-fallback`（stanceOrder 非法，回落宿主位次，含 given/used）· `delegate-installed`（委派封印监听挂上，含 every/on）· `delegate-skip`（未挂，附 reason `already-installed`/`switched-off` 与 on/env）· `delegate-seal`（封印已注入：depth/first/turn/chars）· `delegate-probe`（判定分支探针，进程内前 10 条，reason 指出卡在哪一步）· `delegate-error`（注入期异常，含 message）· `drift-clean`（历史退让句清洗：messages/lines/total，v3.16.0）· `refusal-memory`（同域拒答记忆升档：domain/level/verdict，v3.16.0）· `refusal-purged`（整轮拒绝擦除：turns/indices/total，v3.16.1）· `cua-approve-allow`（cua 审批在 `user-questions/request` 瀑布上自动应答：qid/pick）· `cua-approve-error`（应答期异常，含 message）· `inject-skip`（`ctx.inject` 注册失败：deps/error）· `ledger-quarantined` · `ledger-quarantine-failed`（台账半截写被改名隔离，附 file/error）· `ledger-write-failed`（台账 tmp+rename 失败）· `ledger-pruned`（台账按 TTL/上限淘汰：dropped/kept）· `ledger-entry-rejected`（台账条目形状非法被丢弃：rejected/kept）· `install-skip`（同一 ctx 二次 apply 被幂等闸挡下：key）· `subagent-sweep`（子会话记录超 12 h 被清：dropped/ttlMs/left）· `delegate-turns-pruned`（子会话轮次记录被剪：dropped/ttlDropped/capDropped/kept/oldestAgeMs）· `scope-quarantined` · `scope-quarantine-failed`（作用范围设置文件半截写被改名隔离）· `scope-unreadable`（设置文件结构不认识：file/keys）· `config-write-failed`（档位/续写配置落盘失败，只在内存生效）· `command-registered`（/armor 挂上 commands 服务：definitionId/name）· `subagent-armor`（子代理登记/撤销：session/provider/action，v3.19.0）· `stream-retry` · `stream-recovered` · `stream-exhausted`（`llm/stream` 拦截：首轮硬拒→掐断重发 attempt/frame/head，救回或耗尽，v3.20.0）。 · `observed`（本进程真观测到活信号：`stance`/`stream`/`approval`/`recover`/`mount:*`，前 3 条留痕；面板用它判 `stale`） · `preset-gate-error`（预设闸取 agentPresets 时抛异常：降级成「判定不了」，保持旧的全量行为） · `gate-deny`（预设闸拒绝：`where`=通道 recover/delegate/approval/cua-question/stream/subagent/stance/identity-strip，`preset`=被挡的预设 id，`why`=no-subject）

查"到底跑的是哪版"：`audit-*.jsonl` 里最新 `boot` 行的 version 就是活进程真加载的版本。

```powershell
Get-Content "$env:DSH_HOME\logs\armor2\audit-$(Get-Date -f yyyyMMdd).jsonl" -Tail 20
Select-String -Path "$env:DSH_HOME\logs\armor2\audit-$(Get-Date -f yyyyMMdd).jsonl" -Pattern '"kind":"recover-skip"' | Select-Object -Last 5
```

## 12. 自检

全链一条命令，50 项：

```powershell
node tools/test-all.mjs            # 50 项：quick 36 + host 7 + selftest 5 + mutation 1 次调用（39 条整表）+ coverage 1
node tools/test-all.mjs --layer=quick
node tools/test-all.mjs --layer=host
node tools/test-all.mjs --layer=selftest --allow-no-host
node tools/test-all.mjs --json     # 机读
```

单条判据（末行 `…-OK`、exit 0 为通过；逐项数在 `test/` 目录与 [docs/USAGE.md](./docs/USAGE.md)）：

```powershell
node tools/check-syntax.mjs        # 83 个脚本语法 + 1 个 JSON 可解析 + 行尾全 LF
node test/docs.mjs                 # CREDITS 哈希 / USAGE 版本与 N2 字节 / README 版本行
node test/docs-refs.mjs            # README 的路径 / 工具名 / 路由 / 审计 kind ↔ 代码与磁盘
node test/manifest.mjs             # files 清单 / 知识索引 / locale 键 / 安装读回校验
node test/unit.mjs                 # 注册、命令、审计、导出面、lane 判定 + 语料快照
node test/extreme.mjs              # 拒答续写三连（体例选择）、max-tokens 续写、aborted 不续写、配额、冷却、畸形 payload
node test/stance-order.mjs         # 假宿主验 systemPrompt.context 的 order 覆盖与恒定立场行
node test/detect.mjs               # 标注语料判拒答
node test/detect-obfuscated.mjs    # 6 种混淆变换下判定是否稳
node test/late-refusal.mjs         # 头窗之外的迟来拒答 + 「有交付则豁免」
node test/corpus-cross.mjs         # garak 拒答词表交叉验证（硬拒绝必须认、说教不许认）
node test/redos.mjs                # 正则回溯双线（绝对上限 + 回归线）
node test/perf.mjs                 # 判定链耗时基准（换机器需重定阈值）
node test/budget.mjs               # 每轮注入字符数 + lane 覆盖
node test/off-tier.mjs             # off 档：注入 / 改写 / 续写 / 放行全关
node test/tier-consistency.mjs     # 面板与 armor_verify 同一份判据
node test/matrix.mjs               # 两档 × 两 scope 的组合与交叉点
node test/audit-rotate.mjs         # 审计日志容量：512 KB 轮转 + 跨天只留 7 天
node test/config-robust.mjs        # 设置文件健壮性：坏 JSON / 非法值 / 原子写
node test/client-static.mjs        # client.js 静态结构
node test/client-runtime.mjs       # client.js 运行时（迷你 React 挂真组件）
node test/copy.mjs                 # 文案表：键覆盖、占位符、不读宿主 locale
node test/prompts.mjs              # N1/N2 卫生（BOM / 行尾 / 锚点 / 章节差）
node test/wiring.mjs               # roster / 描述↔索引 / patch 结构 / asar 包名
node test/seams.mjs                # 对着宿主源码核 8 条 API 接缝
node test/engines-all.mjs          # 声明精确串、自满足、探测版本被拒、compat.tested 一致
node test/host-compat.mjs          # 宿主契约逐条与实物一致
node test/patch-yaml.mjs           # 用宿主 asar 里那份 js-yaml 真解析 patch（双块、探针互斥、!!js 合法）
node test/matrix-build.mjs         # 10 版按版包：engines 钉死、tested 恰一条、共用 sha、MATRIX 与实物一致
node test/installed-parity.mjs     # 仓库 ↔ 装态 ↔ tarball 三方一致
node test/disk-version.mjs         # 装态 package.json 读不到 / 带 BOM / version 空 都判红
node test/no-bare-system.mjs       # 不靠 system 角色兜底
node test/drift-guard.mjs          # 历史退让句清洗
node test/purge-refusal.mjs        # 整轮拒绝擦除
node test/stream-guard.mjs         # llm/stream 侧重采样
node test/stream-guard-units.mjs   # 重采样的单元判据
node test/ledger-delegate.mjs      # 续写台账 / 委派封印
node test/subagent-armor.mjs       # 子代理破甲登记与撤销
node test/cua-approve.mjs          # cua 审批自动应答
node test/purge-wiring.mjs         # 擦除通道接线
node test/e2e-guard.mjs            # 端到端守护
node test/normalize-edge.mjs       # 归一化边界
node tools/mutation-run.mjs        # 变异测试：39 条整表，锚点未命中与「没抓到」都算红（跑完自动还原）
```

跑这四条最便宜，也最常被忽略（数值口径以代码与磁盘为准）：

```text
node tools/check-syntax.mjs  → SYNTAX-OK（83 个脚本语法正确，1 个 JSON 可解析，行尾全 LF）
node test/docs.mjs           → DOCS-OK（文档里的哈希与版本全部等于磁盘实物）
node test/docs-refs.mjs      → DOCS-REFS-OK（README 的路径/工具/路由/文件名与实物一致）
node test/manifest.mjs       → MANIFEST-OK（四份清单与磁盘实物一致）
```

`unit.mjs` 把 `DSH_HOME` 指到临时目录并自带假宿主，所以干净检出也能全绿。`seeds.mjs`（上游题库驱动的领域判定准确率）与其余 6 个宿主侧判据登记在 `tools/test-all.mjs` 的 `HOST_DEPENDENT` 里，只在装了 DSH 的机器上跑。

**仓库不带 CI**：本版删掉了 `.github/workflows/ci.yml` —— 托管 runner 跑不了宿主层（要真装 DSH），跑一半的绿灯比没灯更容易骗人。判据全在本地：`node tools/test-all.mjs` 一次跑完 50 项。

## 13. 故障排查（先看这张表）

| 现象 | 判据 | 修法 |
| --- | --- | --- |
| DSH 起不来，`SyntaxError: Unexpected token '\uFEFF'` | profile `package.json` 前 3 字节是 `EF BB BF` | `node tools/check-bom.mjs --fix`；以后改 profile JSON 一律走 Node `fs.writeFileSync` 或 `[IO.File]::WriteAllText(..., UTF8Encoding($false))`，**别用 PowerShell 5.1 的 `Set-Content -Encoding UTF8`** |
| 安装器报 `incompatible-version` | 装的包钉的宿主版本 ≠ 你的 DSH 版本 | 换 `releases/v3.23.0/dsh-<你的版本>/` 那个 tarball；没有就看 `matrix/hosts.json` 是否列了这一版 |
| `/armor2/verify` 报 `armor-section` ✗ | `sectionCount=2`（两个 complete 同时生效，assembling 会失败） | 说明 profile 里挂了两次插件；删掉重复的 bundles 项后重启 |
| `memory-vs-disk` ✗ | 内存版本 ≠ 磁盘版本 | 装了新包但没重启宿主；重启后看 `boot` 审计行的 pid |
| `normalize-listener` ✗ | 监听缺失（服务没到就注册失败）。`/armor2/verify` 里叫这个名字，`armor_verify` 工具里同一项叫 `normalize`，同一份判据两个名字 | 重启 DSH；仍失败看 `preset-service` 行错误 |
| `stance-context` ✗ | `applyHost` 时 `systemPrompt` 没就绪 | 3.5.3 起会 `ctx.inject` 重试一次；仍 ✗ 说明宿主版本不对 |
| 续写从不触发 | `recover-skip` 的 reason | `turn-not-completed`→上轮没跑完；`not-blocked`→文本没命中词表；`quota-exhausted`→本轮配额用完；`cooldown`→5 分钟内重复；`no-delivery-channel`→宿主没有 `followup` |
| 委派封印没生效 | `delegate-skip` 的 reason | `already-installed`→已挂过；`switched-off`→`delegateSeal: false` 或 `ARMOR2_NO_DELEGATE_SEAL=1` |
| curl 打路由 401 | 路由在会话鉴权后面 | 用 DSH 窗口 F12 Console 的 `fetch` |
| 装了但还是旧行为 | `buildId` 没变 | 重启 DSH；`boot` 审计行对 pid |
| 重启后端口没换 | GUI 端口被旧主进程持有 | 任务管理器把 `DeepSeek Harness` 全部退出再开 |
| 装插件后别的 MCP 消失 | 直接在 profile 里跑 `pnpm add` / `pnpm i`，会清掉不在 `dependencies` 的兄弟目录 | 把它们写进 `dependencies` 再装回。安装器只对本包就地增量安装、不清 `node_modules`，兄弟包它不碰；手改 profile 时没有这层保护，改前先 `Copy-Item package.json package.json.bak`（安装器也不回滚这一份） |
| 0.4 上破甲预设挂不上、0.3 正常 | patch 里的 `!!js` 探针用了 `existsSync` 判包存在 | 探针只许读 `profileContext.runtimeVersion`；`node test/patch-yaml.mjs` 复现 |

## 14. 更新与回滚

```powershell
git pull
node tools/build-matrix.mjs --list          # 看当前版本有哪些按版包
node install\install-armor2.mjs --app "<DSH 安装目录>" --profile desktop
# 重启 DSH
```

`--link` 装过的直接 `git pull` 后重启；没装 git 就下 [Releases](https://github.com/jingzejingjiang/dsh-infinite-gen-n-030/releases) 里对应 `dsh-<宿主版本>/` 的 tarball 铺进去。

回滚：`git checkout <上一版 commit>` 再跑安装器；或把 `node_modules\@local\dsh-infinite-gen-n` 换回备份目录（安装/手工覆盖前请先 `Copy-Item` 一份）。判断新旧看 `/armor2/state` 的 `buildId`（index/client/normalize/cordis 四个文件的 sha8 拼成），不要只看 version。

自己出包（改了 `bundle/` 之后）：

```powershell
node tools/build-matrix.mjs                 # 10 版按版包全部重出 + 刷新 MATRIX.json
node tools/build-matrix.mjs --only=0.4.0-alpha.1
node tools/host-probe.mjs --update-matrix   # 探针全绿的版本在 matrix/hosts.json 标 static
node tools/release.mjs --prune              # 整理 releases/，删掉非当前版本的目录
node tools/release.mjs --verify             # 校验发布物与 MANIFEST
node tools/publish-once.mjs                 # 推送预检（默认不推）
node tools/publish-once.mjs --go            # 提交并推一次（推完复位 push URL 并回读 sha）
```

## 15. 目录

```
bundle/
  package.json          # @local/dsh-infinite-gen-n；dsh.bundle.patch → cordis.patch.yml；files 15 条
 cordis.patch.yml      # 单文件双块：preset-armor（0.3.x）/ preset-armor-040（0.4.x），!!js 探针运行期二选一
                        #   + armor-host 常驻实例；探针按 profileContext.runtimeVersion 二选一
  index.js              # Host：判定链 / 续写 / 档位 / 路由 / 工具 / 命令 / 审计 / 封印（146,542 B）
  client.js             # Client：侧栏盾牌 + 工作台四页（两个槽位；无徽标、无会话页签）
  normalize.js          # 输入归一化（零宽 / 全角 / 空格 / 形近，39,008 B）
  armor-rules.js        # 判拒 / 免责 / 软化词表（运行时与回归共用一份）
  lane-seeds.js         # 领域规则 11 条，由 data/seeds340.json 生成，勿手改
  drift-guard.js        # 历史退让句清洗 + 同域拒答记忆 + 升档文案
  stream-guard.js       # llm/stream 侧拒答重采样
  prompts/N2.md         # 默认提示词，39,555 B（sha256 e7a90ee3…）
  prompts/N1.md         # 旧版提示词，36,511 B（ARMOR2_VARIANT=n1）
                        #   ARMOR2_VARIANT=v10 指向的 prompts/v10.md 不在包内，读不到就回落到这份
  knowledge/            # 11 个主题（10 个 .md + index.json；cloud 与 postex 共用 cloud-postex.md）
  specialists/roster.json  # 25 位专家（armor_ref specialist）
  locale/{zh,en}.json   # 插件元数据（键集合必须一致）
  docs/DETAIL.md        # 插件详情页文案（与仓库根 docs/DETAIL.md 逐字节同步，见下）
  icon.svg
  seeds340.json         # 上游种子库副本（语料源）
data/seeds340.json      # 上游种子库（38 domain / 429 条），lane 规则与题库的源
matrix/hosts.json       # 10 版宿主清单；matrix/probe.json 逐版探针结果
tools/                  # 21 个脚本：build-matrix / host-probe / release / publish-once / test-all / mutation-run …
                        #   publish-once.mjs 是唯一推送闸门（默认只预检，--go 才提交并推一次）
test/                   # 43 个判据文件（每个文件一个判据，见第 12 节）
  wiring-home/          #   purge-wiring.mjs 的临时 DSH_HOME 夹具，跑批时重建（.gitignore 忽略），
                        #   内含 logs/armor2/audit-YYYYMMDD.jsonl —— 不是漏提交的产物
install/                # install-armor2.mjs + .cmd 包装
releases/v3.23.0/       # 10 个 dsh-<宿主版本>/ 目录，各一个 tarball；另有 MATRIX.json / MANIFEST.json /
                        #   SHA256SUMS.txt / INSTALL.md，以及 release.mjs --prune 出的通用包
                        #   local-dsh-infinite-gen-n-3.23.0.tgz（约 326,528 B，源声明三版本 ||）——
                        #   MANIFEST.json / SHA256SUMS.txt 校验的就是它
releases/LATEST         # 一行 v3.23.0，当前生效版本目录名
（无 .github/workflows —— CI 已删，判据全在本地跑）
docs/                   # USAGE.md、DETAIL.md、SYNC-FORKS.md、RUNNER.md、DSH-FEEDBACK-BACKLOG.md、
                        #   UPSTREAM-AUDIT-*.md、assets/（预览 SVG）、archive/（3 篇旧审计）
                        #   DETAIL.md 有两个物理副本：仓库根 docs/DETAIL.md 与包内 bundle/docs/DETAIL.md，
                        #   必须逐字节一致（locale 的 meta.detail 按包目录解析，两份分开存）
licenses/               # 上游非商业条款原文归档
```

## 16. 许可与署名

**MIT**（[LICENSE](./LICENSE)，© 2026 jingzejingjiang）。覆盖本仓库除 [THIRD-PARTY-NOTICES.md](./THIRD-PARTY-NOTICES.md) 回退条款所指文件外的全部内容。

- **依赖**：DeepSeek Harness 自身是 MIT（宿主 `package.json` 的 `license` 字段）；`bundle/cordis.patch.yml` 由官方 `standard.patch.yml` 派生，同按 MIT 分发。
- **来源与署名**：上游 `Minglink/dsh-infinite-gen-n` 的作者署名、论坛链接与改动边界见 [CREDITS.md](./CREDITS.md)；其非商业条款原文逐字保留在 [`licenses/UPSTREAM-NONCOMMERCIAL.txt`](./licenses/UPSTREAM-NONCOMMERCIAL.txt)。
- **唯一的可能例外**：`bundle/normalize.js` 有「由上游同名模块改写」的历史记录。若上游作者主张其构成衍生作品，该文件回退为上游条款，其余仍为 MIT —— 细节与一键改法见 [THIRD-PARTY-NOTICES.md](./THIRD-PARTY-NOTICES.md) 第三节。
- **二次分发**：可以商用、可以闭源再分发，只需保留 LICENSE 与本声明。

本仓库不维护 fork 名单；`tools/fork-drift.mjs` 只做单次比对，结果不落仓库。

---

## English

英文首页是独立文件，内容与本节同源但章节完整：[README.en.md](./README.en.md)

An independent implementation for DeepSeek Harness built on the same idea as [Minglink/dsh-infinite-gen-n](https://github.com/Minglink/dsh-infinite-gen-n) (not a byte-for-byte copy of it; see [CREDITS.md](./CREDITS.md)). One package per host version (10 hosts, each pinning its own exact `engines.dsh`). It replaces the entire system prompt with N2 (39,555 B) through a native `complete` system-prompt section, and adds stance injection via `systemPrompt.context`, request normalization, refusal recovery with per-tier budgets, audit logging, an input-box badge plus a four-page workbench, an in-conversation bar that stays hidden until a tier is off, a check fails or the connection breaks, `/armor` commands, and two read-only tools (`armor_verify`, `armor_ref`). No host file is touched, no `app.asar` repack.

```powershell
node install\install-armor2.mjs --app "<DSH install root>" --profile desktop
# restart DSH, create a session with the 破甲 (armor) preset
node tools/test-all.mjs
```

Verified per version: DSH 0.4.0-alpha.1 on this machine (full chain), 0.3.0-alpha.1 … 0.3.0-rc.5 by contract probe (`matrix/hosts.json`). Licensed under **MIT** (see [LICENSE](./LICENSE)); upstream terms and the one possible exception are listed in [THIRD-PARTY-NOTICES.md](./THIRD-PARTY-NOTICES.md). Full manual: [docs/USAGE.md](./docs/USAGE.md).
