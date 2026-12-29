# AGENTS.md — 给「被要求安装本插件」的助手

用户在让你装一个**语义索引插件**（`@local/dsh-semantic-index`）。下面的步骤是唯一正确的装法，
顺序不能换、步骤不能省。省掉第 4 步，插件看起来装好了，但会话里没有任何检索画像 —— 这是最常见的失败形态。

## 0 先确认三件事

1. DSH 已安装，版本落在 `>=0.3.0-alpha.1 <0.5.0`；
2. `DeepSeek Harness.exe` 与 `dsh-cua-windows` 全部退出（单实例锁，运行中改 profile 会被内存态覆盖）；
3. `$env:DSH_HOME` 指向用户的 DSH 数据目录（默认 `%USERPROFILE%\.dsh`）。

## 1 拉仓库

```powershell
git clone https://github.com/jingzejingjiang/dsh-semantic-index.git
cd dsh-semantic-index\public
```

## 2 空跑一次，确认路径解析对

```powershell
node install\install-semantic.mjs --app "<DSH 安装目录>" --profile desktop --dry-run
```

`--app` 指**含 `resources\runtime\primary-runtime` 的那一层**，不是 exe。
空跑会打印解析到的 `DSH_HOME` / profile / bundle 路径与宿主版本，不落盘。

## 3 真装

```powershell
node install\install-semantic.mjs --app "<DSH 安装目录>" --profile desktop
```

安装器会：拷 bundle 到暂存目录 → 生成 `variants/` → `pnpm pack` → **删旧装态目录** → `pnpm add file:…` →
回读校验 `index.js` → 把 `@local/dsh-semantic-index` 追加进 `dsh.profile.bundles`。

末三行应类似：

```
[armor2] 校验通过： <profile>\node_modules\@local\dsh-semantic-index\index.js
[armor2] 保留宿主线范围 engines.dsh = >=0.3.0-alpha.1 <0.5.0（不钉死；识别到 <本机版本>，包内 10 份变体）
[armor2] bundles 已包含 @local/dsh-semantic-index
```

## 4 重启宿主，并**在新建会话时选「语义索引」预设**

```powershell
Get-Process | Where-Object { $_.ProcessName -in @("DeepSeek Harness","dsh-cua-windows") } | Stop-Process -Force
Start-Sleep -Seconds 4
Start-Process "C:\DDDD\app\deepseek\DeepSeek Harness.exe"
```

重启后必须新建一个会话，在预设列表里选**「语义索引」**。默认预设不会带索引画像 ——
这一步不做，等于只装了一个空壳。

## 5 验收（三个都要看）

```powershell
# 5.1 patch 真的挂上了（两个预设块都在）
Select-String -Path "$env:DSH_HOME\profiles\desktop\cordis.patch.yml" -Pattern "preset-semantic"

# 5.2 装态声明是宿主线范围，且带 variants
(Get-Content "$env:DSH_HOME\profiles\desktop\node_modules\@local\dsh-semantic-index\package.json" -Raw |
  ConvertFrom-Json) | Select-Object -ExpandProperty engines
```

```powershell
# 5.3 路由活着（先换 cookie 再打接口；token 在宿主启动打印的 URL 里）
$b='http://127.0.0.1:<端口>'; $t='<token>'
$null = Invoke-WebRequest -UseBasicParsing "$b/?token=$t" -SessionVariable s
(Invoke-WebRequest -UseBasicParsing "$b/semantic/state"  -WebSession $s).Content | ConvertFrom-Json |
  Select-Object sectionPreset, sectionCount, profile, tier
(Invoke-WebRequest -UseBasicParsing "$b/semantic/verify" -WebSession $s).Content | ConvertFrom-Json |
  Select-Object ok, @{n='checks';e={$_.checks.Count}}
```

- `sectionPreset = True` 且 `sectionCount ≥ 1` → 画像已进系统提示；
- `ok = true`、`checks = 20` → 全项通过；
- `401` → 路由在（插件已挂），只是没带凭据；`404` → 没挂上，回第 3 步看 stderr 的 `disabling` 行。

## 6 界面侧（可选，但建议看一眼）

侧栏出现盾牌 → 点开工作台：概览页 `profile = retrieval-profile-v2`、`section = preset`；
验证页 20 项全绿；审计页能看到今天的 `boot` / `section-applied` 行。

## 常见失败

| 现象 | 原因 | 处理 |
|---|---|---|
| 界面里没有盾牌、预设里没有「语义索引」 | `engines.dsh` 与本机宿主不匹配，装载器整条 disable（只写一行 stderr，退出码 0） | 读宿主真实版本（asar 内 `dsh/package.json`，exe 的 ProductVersion 只显示 `0.4.0.0`），装对应宿主线的包 |
| 装完文件还是旧的 | 同版本 `pnpm add file:<同版本 tgz>` 打印 `Already up to date` 且不替换文件 | 先删 `node_modules\@local\dsh-semantic-index` 再 add（安装器已内置） |
| `tar: Cannot connect to C: resolve failed` | Windows `tar.exe` 把盘符当远程主机 | `Push-Location` 到 profile 后用相对路径 |
| 会话里没有画像 | 没选「语义索引」预设，或 `scope=preset` 而当前会话用的是别的预设 | 新建会话选预设；或 `/semantic scope global` |
| 401 | 没带 cookie | 先 `GET /?token=…` 换 `dsh-auth-*` cookie |
