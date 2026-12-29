# DETAIL · dsh-semantic-index 1.4.2

## 1 它在宿主里的位置

```
systemPrompt.section({ complete: true, order: 100 })   ← 检索画像独占系统提示
systemPrompt.context({ name: 'semantic-stance' })      ← 检索偏好/索引结构行（不进消息数组）
agent/pre-step                                         ← 查询归一化
agent/status                                           ← 空结果判定 + 截断补全
llm/stream                                             ← 首轮空结果重采样
webServer.exact /semantic/*                            ← 只读接口
commands / tools                                       ← /semantic、semantic_verify、semantic_ref
```

插件不 `import` 任何宿主包，只用运行时注入的服务与事件，所以兼容性只取决于 API 面。

## 2 画像与索引

| 层 | 内容 | 位置 |
|---|---|---|
| 画像 | `retrieval-profile-v2`（39,555 B，默认）/ `v1`（36,511 B） | `prompts/*.md.sealed` |
| 域规则 | 11 条（code / chem / game 三系），由 `corpus/domains.json` 生成 | `lane-seeds.js` |
| 语料 | 38 领域 / 429 条规则 | `corpus/domains.json` |
| 主题 schema | 10 篇（web / api / mobile / miniprogram / game / cloud / network / llm / reporting / tool-output） | `knowledge/*.md.sealed` |
| 专家 roster | 25 位 | `agents/roster.json.sealed` |

正文在树里只有 `.sealed`（`SL01` + 12 B IV + 16 B tag + AES-256-GCM，AAD = 相对路径）。
运行时 `seal-runtime.js` 解到内存，`.sealed` 优先、明文回退。

## 3 请求生命周期

1. `agent/pre-step` 收到 query，`normalize.js` 做零宽/全角/形近/空白归一；
2. 命中域规则的，生成 `[检索偏好]` 与 `[索引结构]` 两行；
3. `systemPrompt.context` 把这两行挂进系统提示（不进 messages）；
4. 模型回答；若被判成空结果或 `max-tokens` 截断，`agent/status` 触发补全（强度=高时最多 3 次）；
5. 每轮写一条 jsonl 到 `<DSH_HOME>/logs/semantic/audit-YYYYMMDD.jsonl`（512 KB × 3，留 7 天）。

## 4 接口

| 路由 | 方法 | 作用 |
|---|---|---|
| `/semantic/state` | GET | 画像状态：`sectionPreset` / `sectionCount` / `promptBytes` / `promptSha` / `profile` / `tier` |
| `/semantic/scope` | GET/POST | 生效范围 `preset` / `global` |
| `/semantic/tier` | POST | `off` / `on` / `high` |
| `/semantic/mode` | POST | 归一化与补全开关 |
| `/semantic/verify` | GET | 20 项健康检查（失败项排最前） |
| `/semantic/audit` | GET | 今日日志末 N 条 |

全部 `auth: "required"`；先 `GET /?token=…` 换 `dsh-auth-*` cookie 再调。

## 5 强度档

| 档 | 画像 | 归一化 | 补全 | 审批放行 | 重锚 |
|---|---|---|---|---|---|
| `off` | 注入但不拦截 | 关 | 关 | 关 | 关 |
| `on` | 是 | 是 | 1 次 | 否 | 每 6 步 |
| `high` | 是 | 是 | 最多 3 次 | 是 | 每 6 步 |

## 6 宿主契约

| 服务/事件 | 缺失时 |
|---|---|
| `systemPrompt` | 不崩，`armorError` 记不可用，面板报 FAIL |
| `commands` / `tools` / `webServer` | 不崩，对应功能跳过，日志记 `command-skip` |
| `agent/pre-step` | 不崩，归一化失效 |
| `agent/request-finish` | 不依赖（补全走 `agent/status` + `agent/followup`） |

## 7 打包

- 按版包：每包 `engines.dsh` 钉一个宿主版本，`compat.tested` 恰一条；
- 多版本包：`engines.dsh` 一条宿主线范围 + `variants/index.json` + 每版一份变体；
- 安装器：暂存目录出包 → 删旧装态目录 → `pnpm add` → 读回校验。
