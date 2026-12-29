# 发布记录（RELEASES）

这里记「推了什么、哪个 tag 指哪个 commit、Release 上挂了哪些资产」。
每次推送在表里加一行；`docs/ADAPT-LOG.md` 记的是**宿主适配**，这里记的是**发布动作**，两份不要混。

---

## 1 tag 规则：单轨（插件版本号）

只打一条 tag：`v<插件版本>`（如 `v3.24.0`）。**版本号自成序列，不追官方宿主版本号。**

- 官方宿主发到哪一版，只影响 `matrix/hosts.json` 与 `bundle/package.json` 的 `dsh.compat.tested`，
  不影响我们的版本号；我们的 `engines.dsh` 是宿主线范围，宿主升小版本也不用重装。
- 一条 commit 一条 tag，annotated，指向 commit 本身（不是 tag 套 tag）。
- 旧 tag 保留（历史可查），不删；tag 只向前移，用 `git tag -f`。

```powershell
cd '<仓库根>'
git -c tag.gpgSign=false tag -f -a v3.24.0 -m "3.24.0 · 通用包 + multi 包 · 12 版宿主矩阵"
git push <once-url> refs/tags/v3.24.0
git ls-remote --tags origin "v3.24.0"
```

**历史**：3.23.0 期间短暂试过双 tag（插件版本 + 官方宿主版本，打过一个 `v0.4.1-alpha.1`）。
3.24.0 起取消 —— 两条 tag 指同一 commit 只会让「装哪一版」和「对得上哪版宿主」混成一件事，
而这件事本来由 `matrix/hosts.json` 与 `engines.dsh` 回答。远端那条 `v0.4.1-alpha.1` 已删。

---

## 2 记录

| 日期 | commit | tag | Release 资产 | 这次改了什么 |
|---|---|---|---|---|
| 2026-12-29 | `42f4f96bc7f3` | `v3.24.0` | 13 个：10 个按版包 + `armor2-3.24.0-multi.tgz` + `dsh-semantic-index-1.4.2.tgz` + `MATRIX.json` | 预设作用域闸 + O 站取优 6 条（`REVISION 20261230-genn2-089-unified-package`） |
| 2026-12-30 | `d4045e3b3278` | `v3.24.0` | 4 个：`local-dsh-infinite-gen-n-3.24.0.tgz`(327,143 B) + `armor2-3.24.0-multi.tgz`(327,843 B) + `dsh-semantic-index-1.4.2.tgz`(331,740 B) + `MATRIX.json`(7,013 B) | 退役每版锁版包（删 12 个 `dsh-<host>/`）；`build-matrix` 只写 `MATRIX.json`；`matrix-build` 14 条含「零残留」；新增 `docs/ADAPT-LOG.md`；修 0.4.1-alpha.1 预设漏 `tool-cua` 行 |
| 2026-12-30 | `2f207782678c` | `v3.24.0` + `v0.4.1-alpha.1`（后者已删） | 同上 4 个（`MATRIX.json` 随源码同步重出） | 简介与仓外描述按「官方最新宿主 = 0.4.1-alpha.1」重写；tag 改双轨；建本文件 |
| 2026-12-30 | 本次 commit | `v3.24.0`（单轨） | 4 个，体积随源码重出 | 版本号自迭代到 3.24.0（`REVISION 20261230-genn2-089-unified-package`）；取消 tag 双轨、删远端 `v0.4.1-alpha.1`；简介与上游对照更新 |

---

## 3 每次推送的动作清单

```powershell
cd '<仓库根>'

# 1 判据（本地一条命令）
$env:DSH_HOME = '<DSH_HOME>'; $env:DSH_APP_ASAR = '<DSH 安装目录>\resources\app.asar'
node tools/test-all.mjs                     # 53 项，必须 0 失败

# 2 预检 → 推一次（配额一天一次，预检不许跳）
node tools/publish-once.mjs
node tools/publish-once.mjs --go --message "…"

# 3 tag 双轨移到位并推送
git -c tag.gpgSign=false tag -f -a v3.24.0        -m "…"
git -c tag.gpgSign=false tag -f -a v0.4.1-alpha.1 -m "…"

# 4 Release 资产：删旧的、传新的（体积变了必须换，否则 hash 对不上）
#    做法见 _tmp/rel-refresh.mjs 的 API 流程：DELETE /releases/assets/{id} → POST uploads.github.com

# 5 仓外描述同步（本文件第 4 节的口径）
```

## 4 仓外描述的口径（GitHub About / Release 正文）

改版本对齐时，这三处必须一起改，否则「简介」与实物不一致：

| 位置 | 写法 |
|---|---|
| GitHub About `description` | 插件版本 + 对齐的官方最新宿主版本 + 交付形态（通用包 + multi 包）+ 判据数量 |
| GitHub About `homepage` | 指向 `INSTALL.md` |
| Release 正文 | 结构改动节 + 资产表 + 升级路径（含「旧按版包会被 disable，怎么重铺」） |
