# 安装

一页纸安装指南。**主路径 A（从仓库装，推荐）**，B 为只有 tarball 时的替路，C 为插件管理器路线。

- 插件版本 `3.23.0`，宿主要求 `engines.dsh = ">=0.3.0-alpha.1 <0.5.0"`（范围，不钉死；`0.5.0` 起 cordis 契约面按 minor 分线，需重新适配）。
- 装的是 profile 插件：写进 `$DSH_HOME/profiles/<name>/node_modules/@local/dsh-infinite-gen-n`，并把 `@local/dsh-infinite-gen-n` 追加进该 profile `package.json` 的 `dsh.profile.bundles`。
- 只改 profile，不改宿主：宿主 `resources/app.asar` 零补丁。

## 0. 前置

```
宿主     DeepSeek Harness 已安装，版本落在 >=0.3.0-alpha.1 <0.5.0
Node     >= 18（仅安装器与仓库工具需要）
必须退出 DeepSeek Harness 与 dsh-cua-windows 全部进程（单实例锁；运行中改 profile 会被内存态覆盖）
```

确认宿主实际版本（**exe 的 `ProductVersion` 不可靠**，只显示 `0.4.0.0`；真版本在 asar 里）：

```powershell
# 用仓库自带工具读 asar 内的宿主包声明
$env:DSH_APP_ASAR = "C:\DDDD\app\deepseek\resources\app.asar"
@'
import { readAsarPackages, readAsarFile } from "./tools/asar-index.mjs";
const asar = process.env.DSH_APP_ASAR;
const root = await readAsarPackages(asar);
const stack = [{ node: { files: root.files }, prefix: "" }];
while (stack.length) {
  const { node, prefix } = stack.pop();
  for (const [name, child] of Object.entries(node.files || {})) {
    const q = prefix + "/" + name;
    if (child.files) stack.push({ node: child, prefix: q });
    else if (q === "/dsh/package.json") {
      const j = JSON.parse(Buffer.from(await readAsarFile({ ...child, path: q }, asar)).toString("utf8"));
      console.log("宿主版本", j.version);
    }
  }
}
'@ | Set-Content _ver.mjs -Encoding utf8; node _ver.mjs; Remove-Item _ver.mjs
```

`matrix/hosts.json` 里的 12 版就是已验证过的宿主线：`0.3.0-alpha.1` … `0.4.1-alpha.1`（`0.4.0-rc.2` 与 `0.4.1-alpha.1` 是 2026-12-29 新增，两版都在 npm 宿主上真跑过 `/armor2/state` 200 与 `verify` 20/20）。

宿主版本落在范围外时：装载器把整条 bundle 置 `disabled`，只在 stderr 写一行 `dsh: disabling profile plugin …`，宿主照常启动、退出码 0、侧边栏与「破甲」预设一起消失。此时换对应宿主线的包，或按 `matrix/hosts.json` 重出。

## 1. 路径 A：从仓库装（推荐）

```powershell
git clone https://github.com/jingzejingjiang/dsh-infinite-gen-n-030.git
cd dsh-infinite-gen-n-030\public

# 1) 先空跑，只解析路径，不打包不落盘
node install\install-armor2.mjs --app "C:\DDDD\app\deepseek" --profile desktop --dry-run

# 2) 真装
node install\install-armor2.mjs --app "C:\DDDD\app\deepseek" --profile desktop

# 3) 重启 DeepSeek Harness（托盘退出再打开，或任务管理器结束后重开）
```

`--app` 指 **DSH 安装根**，即含 `resources\runtime\primary-runtime` 的那一层，不是 exe 路径。`--profile` 默认 `desktop`（桌面宿主用的就是这个 profile 名）。

安装器做的事（顺序固定）：

1. 从 `matrix/hosts.json` 读 12 个宿主版本，把 `bundle/` 拷到临时目录，生成 `variants/<host>.json` × 12 与 `variants/index.json`；
2. 保留源声明的宿主线范围 `engines.dsh`（不钉死），`pnpm pack` 出包；
3. **先删** `<profile>\node_modules\@local\dsh-infinite-gen-n`（同版本 `pnpm add` 不会覆盖文件），再 `add file:<tgz>`；
4. 回读校验 `index.js`、把 `@local/dsh-infinite-gen-n` 追加进 `dsh.profile.bundles`。

预期末四行：

```
[armor2] packed -> <profile>\.armor2-package.tgz
[armor2] 删掉旧装态目录（同版本 pnpm 不会覆盖文件）
[armor2] 校验通过： <profile>\node_modules\@local\dsh-infinite-gen-n\index.js
[armor2] 保留宿主线范围 engines.dsh = >=0.3.0-alpha.1 <0.5.0（不钉死；识别到 <本机宿主版本>，包内 10 份变体）。
[armor2] bundles 已包含 @local/dsh-infinite-gen-n
[armor2] 完成。重启 DSH，新建会话时预设选「破甲」。
```

可选参数：

| 参数 | 作用 |
|---|---|
| `--dry-run` | 只解析 DSH 根、`DSH_HOME`、profile、bundle 路径并打印，不打包不安装 |
| `--link` | 软链安装，仓库改动即时生效（开发期用，不发版） |
| `--pin-host` | 把 `engines.dsh` 钉死成本机宿主版本（不建议：宿主小版本升级后会整层静默消失） |
| `--host <版本>` | 指定要钉的宿主版本（配合 `--pin-host`） |
| `--dsh-home <目录>` | 覆盖 `DSH_HOME` |
| `--bundle <目录>` | 换一份 bundle 源（默认本仓库 `bundle/`） |

## 2. 路径 B：只有 tarball

拿到 `armor2-3.23.0-multi.tgz`（单包多版本，含 10 份变体）或 `local-dsh-infinite-gen-n-3.23.0.tgz`（通用包）时：

```powershell
$prof = "$env:DSH_HOME\profiles\desktop"
Copy-Item .\armor2-3.23.0-multi.tgz "$prof\.armor2-package.tgz" -Force

# profile 的 package.json 两处必改（缺一处就是「装上了但不加载」）：
#   dependencies["@local/dsh-infinite-gen-n"] = "file:./.armor2-package.tgz"
#   dsh.profile.bundles 追加 "@local/dsh-infinite-gen-n"

Push-Location $prof
& "<DSH 安装根>\resources\runtime\primary-runtime\dependencies\pnpm\bin\pnpm.cjs" add file:./.armor2-package.tgz
Pop-Location
```

`Push-Location` 不能省：Windows 的 `tar.exe` 把 `C:\` 当远程主机名，报 `tar: Cannot connect to C: resolve failed`，必须只给相对路径。

每版锁版包（`releases/v3.23.0/dsh-<host>/`）自 3.23.0 起退役：宿主升版不再需要重装，装通用包或 multi 包即可。`releases/` 不进 git，clone 后需 `node tools/build-multi.mjs` 与 `node tools/release.mjs --prune` 出包，或从发行页取。

## 3. 路径 C：插件管理器（填 Git 地址即可）

插件市场「添加插件」可以直接填仓库地址 —— 4.x 的 `plugin_manager` 只接受**包根** `package.json` 里声明了 `dsh.bundle` 的包，仓库根现在是这样一个包：

```
https://github.com/jingzejingjiang/dsh-infinite-gen-n-030
```

- 根 `package.json`：`name` = `@local/dsh-infinite-gen-n`（必须等于 `cordis.patch.yml` 里各 row 的 `name`）、`version` = `3.23.0`、`dsh.bundle.patch` = `./bundle/cordis.patch.yml`、`files` = `["bundle","docs/DETAIL.md"]`（locale 的 `meta.detail` 相对包根解析，指向根 `docs/DETAIL.md`）。
- 参与安装的只有 `bundle/`（43 个文件）与详情页文档，仓库根的 `tools/ test/ matrix/ install/` 不进包：实测装出来是 `package.json` + `bundle/` + `docs/DETAIL.md` + `README.md`/`README.en.md`/`LICENSE`。
- `bundle/package.json` 没改，仍是通用包与多版本包自己的 manifest；两份 manifest 的 `name`/`version` 必须同值。
- git 直装拿到的是**源声明** `engines.dsh = >=0.3.0-alpha.1 <0.5.0`，包内没有 `variants/`（变体只在安装器与多版本包里合并），运行期不读 `variants/`。
- 同一包名已经用安装器装过时，市场会回 `already-installed`：要先卸载再装，别指望它覆盖。
- 本地路径也能填：`<仓库根>\bundle`（那份 manifest 自带 `dsh.bundle`），或 `releases\...\*.tgz`。两者都只认磁盘上真实存在的路径，不接受 URL。

装完仍然按第 4 节验收；`/armor2/verify` 20 项全绿才算挂上。

## 4. 验收

```powershell
# 1) 装态声明（范围，不是单版本）
(Get-Content "$env:DSH_HOME\profiles\desktop\node_modules\@local\dsh-infinite-gen-n\package.json" -Raw |
  ConvertFrom-Json) | Select-Object -ExpandProperty engines
# 期望：@{ dsh = '>=0.3.0-alpha.1 <0.5.0'; ... }

# 2) 装态文件齐全
Get-ChildItem "$env:DSH_HOME\profiles\desktop\node_modules\@local\dsh-infinite-gen-n" |
  Where-Object Name -in @('index.js','client.js','normalize.js','cordis.patch.yml','variants')

# 3) 仓库与装态一致（在仓库根跑）
node test\installed-parity.mjs
# 期望：PARITY-OK（5 文件 sha + 版本 + REVISION + tarball + 导出全部一致）
```

重启宿主后探路由（`65289` 换成宿主实际端口）：

```powershell
# token 在宿主启动时打印的 URL 里；先用它换 cookie，再打接口
$b = 'http://127.0.0.1:65289'; $t = '<token>'
$null = Invoke-WebRequest -UseBasicParsing "$b/?token=$t" -SessionVariable s
(Invoke-WebRequest -UseBasicParsing "$b/armor2/state" -WebSession $s).Content | ConvertFrom-Json |
  Select-Object sectionPreset, sectionCount, tier
(Invoke-WebRequest -UseBasicParsing "$b/armor2/verify" -WebSession $s).Content | ConvertFrom-Json |
  Select-Object ok, @{n='checks';e={$_.checks.Count}}
```

- `401` = 路由已挂（bundle 已加载，只是没带凭据）；`404` = 没挂上，去看宿主 stderr 的 `disabling` / `skipping` 行。
- 期望：`sectionPreset = True`，`ok = true`，`checks = 20`。

界面侧：侧边栏出盾牌图标；新会话预设列表里有「破甲」。

## 5. 失败点与绕法

| 现象 | 原因 | 绕法 |
|---|---|---|
| 进程起得来，侧边栏/预设里没有 | `engines.dsh` 与本机宿主不匹配，装载器整条 disable | 读宿主实际版本（asar 内 `dsh/package.json`，不是 exe 版本号）；换对应版本包或改范围后重装、重启 |
| 改了文件重装，装态还是旧内容 | 同版本 `pnpm add file:<tgz>` 打印 `Already up to date` 且不替换任何文件，`--force` 也无效 | 先删 `<profile>\node_modules\@local\dsh-infinite-gen-n` 再 add（安装器已内置） |
| `tar: Cannot connect to C: resolve failed` | `tar.exe` 把盘符当远程主机 | `Push-Location` 到 profile 后用相对路径 |
| `option '--profile <name>' argument … is invalid. select a profile only once` | `--profile` 是 CLI 顶层选项 | 写 `dsh --profile <name> …`，不要 `dsh web --profile <name>` |
| `error: too many arguments … got 1: web` | 从 web 模板生成的 profile 已经内置 web app | 只写 `dsh --profile <name> --no-open --port <port>` |
| `profile "desktop" is managed exclusively by the Electron application` | `desktop` 是桌面专属 profile 名 | CLI 用另建 profile（如 `--profile armor041`） |
| `prompts/N1.md` 看不到明文 | 树里只存 `.sealed`（`seal.key` 解封） | 正常行为；判据接受 `.md` 或 `.md.sealed` 任一 |
| 装完必须重启才有反应 | 兼容判定发生在引导阶段，deny 掉的 bundle 不产生条目，无法热启用 | 重启宿主 |

## 6. 卸载与回滚

```powershell
# 卸载：删装态目录 + 从 dsh.profile.bundles 摘掉条目 + 重启宿主
$p = "$env:DSH_HOME\profiles\desktop"
Remove-Item -Recurse -Force "$p\node_modules\@local\dsh-infinite-gen-n"
# package.json 里删掉 dependencies["@local/dsh-infinite-gen-n"] 与 bundles 中的同名项
```

回滚到旧版：装回上一次的 tarball（同样先删装态目录再 add），或 `git checkout <旧 commit>` 后重跑路径 A。

## 7. 从源码自建（发版者）

```powershell
node tools/check-syntax.mjs        # 语法
node tools/sync-hashes.mjs         # 文档哈希对齐磁盘
node tools/build-matrix.mjs        # 重写宿主矩阵 -> releases/v3.23.0/MATRIX.json
node tools/build-multi.mjs         # 单包多版本 -> releases/v3.23.0/armor2-3.23.0-multi.tgz
node tools/release.mjs --prune     # 通用包 -> local-dsh-infinite-gen-n-3.23.0.tgz
node tools/test-all.mjs            # 全链 53 项
```

包内 `variants/index.json` 与 `engines.dsh` 必须覆盖 `matrix/hosts.json` 的全部 12 版；`test/matrix-build.mjs` 守这一条（多版本包按范围覆盖判，并守「按版锁版包零残留」）。
