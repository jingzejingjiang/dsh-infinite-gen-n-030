# DSH 反哺待办（8 条）

v3.15.2 里改掉了 7 处「必须改」，这份是剩下的「建议改」。`dsh/` 目录现只保留 `tools/asar-tree.mjs`；早期 FEEDBACK-A/B/C 已移除，这里只做汇总排序，方便下次开工。

排序依据：**会不会静默出错** > **会不会浪费带宽/时间** > **代码整洁**。

---

## 1 自检看不见第三方 `complete` section

**现象**：`/armor2/verify` 与 `armor_verify` 会报 PASS，但宿主实际会抛错、整个 assembly 失败。

**依据**：`sectionCheck`（`bundle/index.js:1285`）数的是本插件自己两个布尔，判据「0/1」正好镜像宿主的抛错条件；但宿主的判据是**整个 assembly 里生效的 complete section 数量**（`SP:661-662`），看不见别人的。`dsh-persona` 就有 `complete` 开关（`PE:28-33`）。

**改法**：在 `system-prompt/assemble` waterfall 里做一次诊断 —— 数 `assembly.sections` 里 `complete === true` 的个数，>1 时写 `audit("complete-collision", {count, names})`，并在 verify 里显示。

**风险**：低。只读，不改装配结果。

---

## 2 `followup` 的第二参数被丢掉

**现象**：`deliverFollowup(message, opts)` 传的 temperature / top_p 等参数空转，续写行为不受影响。

**依据**：宿主签名是 `followup(message)`，第二参没有消费方（`AL:605-607`）。

**改法**：要真生效只能走 `agent/request`，且只碰非路由字段 —— 会改 `request/header`、触发 `reason: "change"`，带缓存代价。**建议保持现状，只在这份文档里记着**，别为了 temperature 去动 request。

**风险**：改反而是风险。

---

## 3 `registerIdentityStrip` 在 complete 模式下空转

**现象**：`stripIdentity: true` 时，如果 complete section 在场，清 persona 前后缀的 waterfall 被顶掉，实际没清。

**依据**：`SP:685` 是 assemble waterfall 的位置，`SP:690` 用 `presentation.sections = [completeSection]` 全量替换 —— 之后跑的逻辑看不到被顶掉的 section。

**改法**：在 complete section 的文本构造阶段就处理（我们已经在 `applyHost` / `applyArmor` 里拼 prompt，可以在那里剪），而不是靠后置 waterfall。

**风险**：低。但要改 text 构造函数。

---

## 4 `normalizeDecision` 的 system 分支结构性不可达

**现象**：那段处理 `system` 条目的代码永远不会进。

**依据**：`normalizeDecision` 的分支条件在当前的 `decision.messages` 形状下不成立。

**改法**：要么删掉，要么补一条 `rewrites === 0` 的判据让它可达。先加一条 audit 计数验证到底进不进，再决定删还是修。

**风险**：低（死代码）。

---

## 5 两个 loader 行共享模块级 state，缺 dual-instance 自检

**现象**：`scopeSubscribers` / `recoverLedger` 是模块级 `Map`。如果 loader 按 realm 隔离（每个 realm 一份模块实例），host 与 armor 会各有一本账，「同进程只发一次」的前提不成立。

**依据**：`cordis` 的 `isolate` / `LocalRealm` 会把 service 换成独立 symbol（`loader:911-988`），但**模块实例**是否也隔离取决于 loader 实现，未实测。

**改法**：启动时写一条 `audit("dual-instance", {moduleId, ledgerSize})`，同进程出现两条不同 moduleId 就说明隔离了。

**风险**：低。只加诊断。

---

## 6 `applyScope` 先撤后注册，中间有窗口

**现象**：切 global ↔ local 时，先撤旧 section 再注册新的，中间存在「零 section」的瞬间。这个窗口里如果有请求进来，系统提示是空的。

**改法**：改成先注册新的、再撤旧的（同名同 scope 的重复注册是合法的，`SP:610` 后注册覆盖前一份）。

**风险**：低。但要注意别让两份同时生效超过一帧。

---

## 7 `armor-core` 不进 entries

**现象**：`cordis.patch.yml` 里 `armor-core` 是 `preset-armor` 的 `plugins` 子项，`mount` 只递归 `group`（`dsh-app-boot:546`），所以它不进 Loader 的 entries —— 任何按 `id` 找它的补丁都命中不到。

**依据**：`prepareProfilePatches` 会把整份组合压成单个 `{insert}` 再交给根 Include（`:3638-3643`），但 `mount` 的递归只对 group。

**改法**：**不改代码，写进文档**。`cordis.patch.yml` 顶注已经说明「`preset-armor` 的 plugins 与宿主 standard.patch.yml 逐行一致」，再加一句「`armor-core` 在根 entries 里找不到，别想着按 id 打补丁」。

**风险**：零（纯文档）。

---

## 8 `main` slot 用 `key:` 而非 `id:`

**现象**：`bundle/client.js:963` 的 `main` slot 用 `key:`，另外三个用 `id:`。

**依据**：06 篇只核到 `conversation.view` / `conversation.input.dock` / `sidebar.panellist.actions` 三个 slot 名，`main` 与裸 `sidebar.panellist` 未在宿主源码里找到出处 —— 可能 `main` 这个 slot 走的是另一套约定（`key` 而非 `id`）。

**改法**：先查宿主 `slots.register` 对 `key` 与 `id` 的处理差异，确认是不是两套接口；不是笔误就补注释说明，是笔误就改 `id:`。

**风险**：低。但改错了面板会消失。

---

## 怎么用这份清单

下次开工先看 §1（唯一会静默出错的）、§5（唯一会让「只发一次」失效的）。§2 明确建议不动。§7 只需补一句文档。

改完任何一条，跑：

```powershell
node tools/test-all.mjs --layer=quick      # 35 项
node tools/test-all.mjs --layer=host       # 7 项，要装态一致
node test/installed-parity.mjs             # 仓库 = 安装态 = tarball
```
