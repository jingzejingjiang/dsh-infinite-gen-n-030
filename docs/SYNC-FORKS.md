# fork 与同步

主仓库：`https://github.com/jingzejingjiang/dsh-infinite-gen-n-030`
当前版本：**v3.24.0**（tag `v3.24.0`）；许可 MIT（`LICENSE`，© 2026 jingzejingjiang）。
发布形态：**每版宿主一个包**，10 个 tarball 在 `releases/v3.24.0/dsh-<host>/` 下。

---

## 1. 一条命令跟上（纯镜像 fork）

fork 之后没改过东西（纯镜像），直接快进：

```bash
git remote add upstream https://github.com/jingzejingjiang/dsh-infinite-gen-n-030.git
git fetch upstream --tags --force
git checkout main
git merge --ff-only upstream/main
git push origin main
git push origin --tags
```

想直接拿指定版本：

```bash
git fetch upstream tag v3.24.0
git checkout -B main v3.24.0
git push --force-with-lease origin main
```

`releases/` 与 `_build/` 在 `.gitignore` 里，不进仓库 —— 所以**fork 里没有 tarball**。
要包就在自己机器上出：

```bash
node tools/build-matrix.mjs      # 10 个 tarball + releases/v3.24.0/MATRIX.json
```

---

## 2. 装到 DSH 里

**先看宿主版本，再挑包。** 装错版本时装载器会把插件置成 disabled、stderr 写一行 `dsh: disabling profile plugin …`，宿主照常启动（退出码 0）——这一层静默缺失，所以验收要打 `/armor2/state`：

```powershell
# 1 查宿主版本
(Get-Item "<DSH 安装目录>\DeepSeek Harness.exe").VersionInfo.ProductVersion

# 2 挑对应目录（示例：0.4.0-alpha.1）
#   releases\v3.24.0\dsh-0.4.0-alpha.1\local-dsh-infinite-gen-n-3.24.0-dsh0.4.0-alpha.1.tgz

# 3 解到 profile（Windows tar 不认 C:\ 开头路径 → 必须相对路径）
$prof = '<profile>'
Copy-Item "releases\v3.24.0\dsh-0.4.0-alpha.1\local-dsh-infinite-gen-n-3.24.0-dsh0.4.0-alpha.1.tgz" `
          "$prof\.armor2-package.tgz" -Force
Push-Location $prof
tar -xzf ".armor2-package.tgz" -C "node_modules/@local/dsh-infinite-gen-n" --strip-components=1
Pop-Location
```

或者用安装器（自己 `npm pack`，适合同步后立刻验证本地改动）：

```powershell
node install\install-armor2.mjs --app "<DSH 安装目录>" --profile desktop --dry-run
node install\install-armor2.mjs --app "<DSH 安装目录>" --profile desktop
```

装完硬刷新页面（Ctrl+Shift+R），侧栏盾牌 → 工作台「概览」应显示
`3.24.0` / `rev 20261230-genn2-089-unified-package` / 开关处于「开启」。

---

## 3. 版本约定：宿主线范围 + 每版宿主一个按版包

`matrix/hosts.json` 是宿主清单（源），`build-matrix.mjs` 按它出包：

```json
{ "host": "0.4.0-alpha.1", "cordis": "~4.2.2-alpha.3", "line": "040",
  "patch": "cordis.patch.yml", "verified": "run" }
```

包内的 `engines.dsh` 与 `dsh.compat.tested` 被改写成**恰好这一个**版本：

```json
"engines": { "dsh": "0.4.0-alpha.1" },
"dsh": { "compat": { "policy": "host-line", "tested": ["0.3.0-alpha.1", "…", "0.4.0-rc.1"] } }
```

| 你的宿主 | 结果 |
| --- | --- |
| 与包里 `engines.dsh` 相同 | 加载 |
| 其它任何版本 | 装载器 disable + stderr 一行（宿主照起，退出码 0） |

仓库里 `bundle/package.json` 那份 `engines.dsh` 是**源声明**
（`">=0.3.0-alpha.1 <0.5.0"`），只用于仓库内自检与本地安装；
包内永远只有一个版本。`*` / `^` / `~` / 开区间一律禁止，`test/engines-all.mjs` 的
`parseEngines` 会拒。

---

## 4. 宿主换版本时要做什么

1. 把新版本加进 `matrix/hosts.json`（`host` / `cordis` / `line` / `patch` / `verified`）。
   不确定 cordis 版本就查该宿主发布包的 `dependencies`。
2. `node tools/host-probe.mjs --only=<新宿主版本>` 看契约标识是否齐全；
   全绿后 `--update-matrix` 把它标成 `static`。
3. `node test/seams.mjs`、`node test/host-compat.mjs` 复跑（接缝和契约面是否还一致）。
4. `node tools/build-matrix.mjs` 重出全部包（或 `node tools/release.mjs --prune`）。
5. `node tools/test-all.mjs`（47 项），再 `node test/installed-parity.mjs`。
6. `node tools/publish-once.mjs` 预检，`--go` 推一次。
7. `git tag -f -m "vX.Y.Z" vX.Y.Z`，删旧 tag（见 §5）。

`agent/request-finish` 只在 `0.4.0-alpha.1` 存在，0.3.x 全线没有 —— 任何「把续写重发改走
request-finish」的改法都会掉 6 个版本，不做，除非决定放弃 0.3.x 全线。

---

## 5. 远端只留一个 tag

```powershell
git push origin ":refs/tags/v<旧版本>"
git tag -d v<旧版本>
git -c tag.gpgSign=false tag -f -m "v3.24.0" v3.24.0
git push origin v3.24.0
```

`releases/` 里同样只留当前版本目录，`node tools/release.mjs --prune` 每次都会删掉旧的。

要装旧版本就从 commit 历史取，不要指望 tag：

```bash
git log --oneline --all | head -30      # 找目标 commit
git show <commit>:bundle/package.json   # 看那一版的 version 与 engines
git show <commit>:matrix/hosts.json     # 看那一版支持哪些宿主
```

装旧版时要手改装态里的 `engines.dsh`，或直接用 `install-armor2.mjs` 本地重打一份 ——
仓库里现存的源码永远是当前版本。

---

## 6. 谁的 fork 真改过东西（一条命令）

```powershell
node tools/fork-drift.mjs                # 人类可读表
node tools/fork-drift.mjs --json         # 机器可读
node tools/fork-drift.mjs --self-test    # 判据自检（坏样本必须被判成「有改动」）
```

三项判定，任一成立就算「有本地改动」：`compare(main...fork:main).ahead_by > 0`、
fork 存在 `main` 之外的分支、fork 提交里出现非上游作者的 commit。

无 token 时 GitHub 限 60 次/小时：一次完整扫描 ≈ fork 数 × 3，够用。
令牌走环境变量 `GITHUB_TOKEN`（只读 `public_repo` 即可），不落盘。
默认基线仓 `jingzejingjiang/dsh-infinite-gen-n-030`，可用 `ARMOR2_FORK_BASE` 覆盖。

**结论怎么用**：只挑「有改动」的 fork 逐条读 diff，纯镜像 fork 一律不看。
fork 数量本身不是指标。

---

## 7. 许可

本仓库 MIT。上游的非商业条款原文归档在 `licenses/UPSTREAM-NONCOMMERCIAL.txt`，
代码与上游的边界（哪些文件是我们重写的、哪些是上游的）见 `THIRD-PARTY-NOTICES.md`，
逐文件 sha 见 `CREDITS.md`。

fork 之后要保持 MIT 声明与 `THIRD-PARTY-NOTICES.md` 原样；把上游文件改成商业授权、
或删掉归档的条款原文，都不是「同步」。
