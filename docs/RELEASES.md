# 发布记录（RELEASES）

这里记「推了什么、哪个 tag 指哪个 commit、Release 上挂了哪些资产」。
每次推送在表里加一行；`docs/ADAPT-LOG.md` 记的是**宿主适配**，这里记的是**发布动作**，两份不要混。

---

## 1 tag 规则：双轨

一条 commit 上挂两个 tag，都指同一个 commit：

| tag | 含义 | 谁用 |
|---|---|---|
| `v<插件版本>`（如 `v3.23.0`） | 插件自己的版本号（`bundle/package.json` 的 `version`） | 装包的人按这个挑版本 |
| `v<官方最新宿主版本>`（如 `v0.4.1-alpha.1`） | **对齐官方最新版**：官方发布到哪个宿主版本，我们就打到哪个 | 想知道「这份包对得上哪一版宿主」的人、CI 与 release 脚本 |

规则：

1. **我们的「最新版」= 官方最新宿主版本**。官方发 `0.4.1-alpha.1`，我们就打 `v0.4.1-alpha.1`
   （同一个 commit 上）；官方发下一个版本，新 commit 上打那个 tag，插件版本号该升就升。
2. 两条 tag 都是 annotated tag，指向同一 commit —— 不允许分叉（否则「v3.23.0 装的哪份」说不清）。
3. 旧 tag 保留（历史可查），不删。要确认「某个 tag 对应哪份资产」，看下面第 2 节。
4. 推进 tag 用 `git tag -f`，推用 `git push --force`（tag 只会向前移，不回头改历史 commit 内容）。

```powershell
cd '<仓库根>'
git -c tag.gpgSign=false tag -f -a v3.23.0        -m "3.23.0 · 通用包 + multi 包"
git -c tag.gpgSign=false tag -f -a v0.4.1-alpha.1 -m "对齐 DSH 0.4.1-alpha.1"
# 推送 tag（一次性 token URL，见 tools/publish-once.mjs 的第 4 段做法）
git push --force <once-url> refs/tags/v3.23.0 refs/tags/v0.4.1-alpha.1
git ls-remote --tags origin "v3.23.0" "v0.4.1-alpha.1"
```

---

## 2 记录

| 日期 | commit | tag | Release 资产 | 这次改了什么 |
|---|---|---|---|---|
| 2026-12-29 | `42f4f96bc7f3` | `v3.23.0` | 13 个：10 个按版包 + `armor2-3.23.0-multi.tgz` + `dsh-semantic-index-1.4.2.tgz` + `MATRIX.json` | 预设作用域闸 + O 站取优 6 条（`REVISION 20261229-genn2-088-preset-scope`） |
| 2026-12-30 | `d4045e3b3278` | `v3.23.0` | 4 个：`local-dsh-infinite-gen-n-3.23.0.tgz`(327,126 B) + `armor2-3.23.0-multi.tgz`(327,829 B) + `dsh-semantic-index-1.4.2.tgz`(331,715 B) + `MATRIX.json`(7,013 B) | 退役每版锁版包（删 12 个 `dsh-<host>/`）；`build-matrix` 只写 `MATRIX.json`；`matrix-build` 14 条含「零残留」；新增 `docs/ADAPT-LOG.md`；修 0.4.1-alpha.1 预设漏 `tool-cua` 行 |
| 2026-12-30 | 见下一条 | `v3.23.0` + `v0.4.1-alpha.1` | 同上 4 个（`MATRIX.json` 随源码同步重出） | 简介与仓外描述按「官方最新宿主 = 0.4.1-alpha.1」重写；tag 改双轨；建本文件 |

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
git -c tag.gpgSign=false tag -f -a v3.23.0        -m "…"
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
