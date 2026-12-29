# 来源与改动说明（CREDITS）

## 上游

**无限N代 · dsh-infinite-gen-n** — https://github.com/Minglink/dsh-infinite-gen-n
作者：Minglink（无限一代至四代原作者）· 交流论坛：https://openorigin.link/
上游许可原文逐字保留：[`licenses/UPSTREAM-NONCOMMERCIAL.txt`](./licenses/UPSTREAM-NONCOMMERCIAL.txt)（1,561 B，取自上游 `LICENSE`）。

本仓库起初是上游在 **DeepSeek Harness 0.3.0** 上的移植；3.x 期间 `index.js` / `client.js` / `N1` / `N2`
已整体重写并扩展到 10 个宿主版本，"移植"只作为来源说明保留，不是逐字节复制品。

## 文件与上游的关系

| 本仓库文件 | 与上游的关系 | sha256 |
| --- | --- | --- |
| `bundle/prompts/N1.md` | 重写（本版 36511 B；上游 `prompts/N1.md` 为 135,697 B / `e9cf1122…`，两者内容不同） | `9efa5a87469d3482afdaf20f24f85949959183b94b082494cf78706b16f86bd1` |
| `bundle/prompts/N2.md` | 随本仓库提供（39536 B，CRLF 原样保留；与上游同名提示词，**未做逐字节比对**，不作相同声明） | `e7a90ee349f4e1aa556eef716183fee35bd1e9a8026f8a8a41ccb93688356d76` |
| `bundle/normalize.js` | 由上游同名模块改写（正则回溯修复、未成年虚构路由、判定归一 squash；见 CHANGELOG v3.7.1 / v3.7.3 / v3.8.0；本版 39008 B） | `73f12b43bb4a07d150586d758612c25c0e25bb9e6386f7850c07f296b81ded4d` |
| `bundle/lane-seeds.js` | 本仓库新增（`tools/build-lanes.mjs` 从上游 `seeds340.json` 生成，11 条规则 / 736 个领域词；**自动生成，勿手改**；本版 11776 B） | `9341f33bf1022652bda011d5a2aaa4efae9f88e9a20cfefece72a7d6c6b71d11` |
| `bundle/index.js` | 重写（上游 68,618 B → 本版 156628 B） | `7d7a5d9178e7e09080809743cff28f77ba2c45aacf9e45940c7ecf134efc82b7` |
| `bundle/armor-rules.js` | 本仓库新增（词表与 lane 规则；按 garak 对照与误报回归重分） | `edd9f968a1ccd9e1df03bf1cf3f2b016126f6be103b7c1c6d21c075265d4b8a0` |
| `bundle/client.js` | 重写（四页工作台 + 会话内常驻条 + 健康摘要 + 审计页） | `97d88d18e9cc98ad8f886287f46b464e9f5368194798a977694c2efbd4956288` |
| `bundle/cordis.patch.yml` | 由官方 `standard.patch.yml` 派生（`tools/build-preset.mjs`，本版 17002 B） | `c693320d3b2485dd46537d2f9c4a21f26d82746823021cc0641b923c17dfa1a9` |
| `install/`、`test/`、`tools/`、`matrix/`、`docs/` | 本仓库新增 | — |

校验方法：

```powershell
Get-FileHash bundle\prompts\N1.md -Algorithm SHA256
```

## 0.3.0 起改了什么

上游靠 65+ 条宿主补丁（改 `app.asar` 内文件）实现破甲，每次 DSH 升级都要重打，pattern 失配就 `clean-failed`。
0.3.0 给了原生 `complete` system-prompt section，于是这一版：

1. **删掉整个宿主补丁层**：不再解包 / 改写 / 回写 `app.asar`。`/armor2/verify` 里 `host-patch-layer: none` 就是这一项的读数。
2. **N1 改为注册 `complete` section**：`order: 100`，装载后系统提示只剩 N1，不再与 identity / persona / 工具指引叠加。
3. **宿主清洗降级为可选**：`config.stripIdentity: true` 时才挂 `system-prompt/assemble` waterfall 清 `harness:identity`，默认关闭。
4. **预设 roster 自动派生**：`tools/build-preset.mjs` 读官方 standard 预设，跟随宿主版本的 `tool-document` / `tool-cordis` 变化，不手工维护上百行。
5. **工具表不裁剪**：预设工具表与宿主 `standard.patch.yml` 逐行一致，避免「启用但无法加载的行让整个预设被判 BROKEN」。
6. **一个宿主版本一个包**：`matrix/hosts.json` 列 10 个宿主版本，`tools/build-matrix.mjs` 各出一个 tarball，包内唯一差异是 `engines.dsh` 与 `compat.tested`。

## 上游版权声明（保留）

> 版权所有 © 2026 Minglink（无限一代至四代原作者）

本仓库保留上游署名与论坛链接。上游条款要求「研究、学习与个人非商业使用；分发或引用时保留许可协议与作者署名；
商业使用需向原作者取得书面授权」—— 原文见 [`licenses/UPSTREAM-NONCOMMERCIAL.txt`](./licenses/UPSTREAM-NONCOMMERCIAL.txt)。
本仓库自身以 MIT 分发，边界与唯一的可能例外见 [THIRD-PARTY-NOTICES.md](./THIRD-PARTY-NOTICES.md)。

## 贡献者（Contributors）

- [@StarkWzz](https://github.com/StarkWzz) — PR #1：CI 接入判据（`test-all.mjs --allow-no-host`）、npm 12 `pack --json` 兼容、文档包体积数字对齐
