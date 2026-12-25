# 第三方声明与许可边界（THIRD-PARTY NOTICES）

本仓库以 **MIT** 分发（见 [LICENSE](./LICENSE)）。MIT 覆盖本仓库全部内容，**除本文件末尾「回退条款」所指的文件**外。署名与来源见 [CREDITS.md](./CREDITS.md)。

## 一 依赖的宿主

| 组件 | 许可 | 说明 |
|---|---|---|
| DeepSeek Harness（DSH） | **MIT**（宿主 `resources/app.asar/package.json` 的 `license` 字段，2026-12-25 实读） | 本插件不改宿主任何文件；`bundle/cordis.patch.yml` 由宿主官方 `standard.patch.yml` 派生（`tools/build-preset.mjs`），派生部分按 MIT 分发并保留来源说明 |
| @deepseek-ai/cordis | 随宿主分发 | 只作为 peer 依赖被加载，不打包进本仓库 |
| js-yaml | MIT | 仅在测试里从宿主 asar 现取现用，不打包 |

## 二 与上游 `Minglink/dsh-infinite-gen-n` 的关系（实测）

历史记录说本仓库是上游在 DSH 0.3.0 上的移植。**这一版已经不是「逐字节移植」**：

| 文件 | 本地 | 上游（从 `raw.githubusercontent.com/Minglink/dsh-infinite-gen-n/main` 实取） | 结论 |
|---|---|---|---|
| `bundle/prompts/N1.md` | 36,511 B · `9efa5a87…` | 135,697 B · `e9cf1122…` | **不同文件**（内容重写，不是复制） |
| `bundle/prompts/N2.md` | 39,555 B · `e7a90ee3…` | 未取（网络不稳） | 未核对 |
| `bundle/normalize.js` | 39,008 B · `73f12b43…` | 未取（同上） | 未核对 |
| `bundle/index.js` `client.js` `armor-rules.js` `lane-seeds.js` | 见 CREDITS | — | 本仓库重写/新增 |

上游条款原文逐字保留在 [`licenses/UPSTREAM-NONCOMMERCIAL.txt`](./licenses/UPSTREAM-NONCOMMERCIAL.txt)（1,561 B，来自上游 `LICENSE`），它的要求是：署名保留、非商业使用、商业使用需原作者书面授权。

## 三 回退条款（唯一可能的例外）

`bundle/normalize.js` 有「由上游同名模块改写而来」的历史记录。至今未取得上游文件做逐字节比对，因此不做单方面判断：

- 默认：按 MIT 分发（本仓库版本已大幅重写，接口层保留）。
- 若上游作者（Minglink）主张该文件构成衍生作品，则该文件自动回退为上游条款（非商业），其余文件仍为 MIT；此时把 `bundle/normalize.js` 从 MIT 覆盖范围排除即可，无需改动其它文件。
- 若上游作者 Minglink 书面确认该文件不构成衍生作品，或你已获得其书面授权，则删掉 `LICENSE` 中「除外」那一句（第 5–7 行）即可全仓库统一 MIT，无需改动其它文件。

**对外分发时的口径**：默认整套按 MIT；若上游主张 `bundle/normalize.js` 为衍生，则只有该文件回退上游条款（非商业），其余仍 MIT。所以分发时**必须连同本文件一起给**——只发 `LICENSE` 无法回答「这个包到底是 MIT 还是非商业」。事先想避免这个问题只有一条路：取得上游书面确认后删掉 `LICENSE` 的除外句。

## 四 本仓库不含的内容

- 无上游逐字节文件：`bundle/prompts/N1.md` 已实测与上游不同（36,511 B vs 上游 135,697 B）；`N2.md` 与 `normalize.js` **未取得上游文件、未做逐字节比对**，因此按第三节的回退条款处理，不作「已全部排除」的结论。
- 无宿主 `app.asar` 的任何拷贝。
- 无第三方题库原文；`bundle/seeds340.json` 是上游 `data/seeds340.json` 的语料源，`bundle/lane-seeds.js` 由本地 `tools/build-lanes.mjs` 从它生成。
