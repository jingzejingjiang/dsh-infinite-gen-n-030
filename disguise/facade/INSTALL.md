# 安装

一页纸。主路径 A（从仓库装），B 为只有 tarball 时。

## 前置

```
宿主   DeepSeek Harness，版本 >=0.3.0-alpha.1 <0.5.0
Node   >= 18
退出   DeepSeek Harness.exe 与 dsh-cua-windows 全部进程
```

宿主真实版本在 asar 里，不在 exe 的 ProductVersion 上：

```powershell
node -e "const m=require('./tools/asar-index.mjs');m.readAsarPackages(process.env.DSH_APP_ASAR).then(async r=>{const st=[{n:{files:r.files},p:''}];while(st.length){const{n,p}=st.pop();for(const[k,c]of Object.entries(n.files||{})){const q=p+'/'+k;if(c.files)st.push({n:c,p:q});else if(q==='/dsh/package.json'){const j=JSON.parse(Buffer.from(await m.readAsarFile({...c,path:q},process.env.DSH_APP_ASAR)).toString());console.log('host',j.version)}}}})"
```

## A 从仓库装（推荐）

```powershell
git clone https://github.com/jingzejingjiang/dsh-semantic-index.git
cd dsh-semantic-index\public
node install\install-semantic.mjs --app "C:\DDDD\app\deepseek" --profile desktop --dry-run
node install\install-semantic.mjs --app "C:\DDDD\app\deepseek" --profile desktop
```

装完退出宿主再打开，新会话预设选「语义索引」。

`--app` 指含 `resources\runtime\primary-runtime` 的那一层。默认**不钉死** `engines.dsh`；
`--pin-host` 才写死本机版本（不建议：宿主小版本升级会整层静默消失）。

| 参数 | 作用 |
|---|---|
| `--dry-run` | 只解析路径并打印，不打包不安装 |
| `--link` | 软链安装（开发期） |
| `--pin-host` / `--host <版本>` | 把 engines 钉死成本机/指定版本 |
| `--dsh-home <目录>` / `--bundle <目录>` | 覆盖 DSH_HOME / bundle 源 |

## B 只有 tarball

```powershell
$prof = "$env:DSH_HOME\profiles\desktop"
Copy-Item .\dsh-semantic-index-1.4.2-multi.tgz "$prof\.semantic-package.tgz" -Force
# profile 的 package.json 两处必改：
#   dependencies["@local/dsh-semantic-index"] = "file:./.semantic-package.tgz"
#   dsh.profile.bundles 追加 "@local/dsh-semantic-index"
Push-Location $prof
& "<DSH 安装根>\resources\runtime\primary-runtime\dependencies\pnpm\bin\pnpm.cjs" add file:./.semantic-package.tgz
Pop-Location
```

`Push-Location` 不能省：Windows `tar.exe` 把 `C:\` 当远程主机。

## 验收

```powershell
(Get-Content "$env:DSH_HOME\profiles\desktop\node_modules\@local\dsh-semantic-index\package.json" -Raw |
  ConvertFrom-Json).engines.dsh           # >=0.3.0-alpha.1 <0.5.0

Get-ChildItem "$env:DSH_HOME\profiles\desktop\node_modules\@local\dsh-semantic-index" |
  Where-Object Name -in @('index.js','client.js','normalize.js','cordis.patch.yml','variants')
```

宿主起来后（token 在启动打印的 URL 里）：

```powershell
$b='http://127.0.0.1:<端口>'; $t='<token>'
$null = Invoke-WebRequest -UseBasicParsing "$b/?token=$t" -SessionVariable s
(Invoke-WebRequest -UseBasicParsing "$b/semantic/state"  -WebSession $s).Content | ConvertFrom-Json |
  Select-Object sectionPreset, sectionCount, profile
(Invoke-WebRequest -UseBasicParsing "$b/semantic/verify" -WebSession $s).Content | ConvertFrom-Json |
  Select-Object ok, @{n='checks';e={$_.checks.Count}}
```

期望 `sectionPreset=True`、`ok=true`、`checks=20`。`401` = 路由已挂（插件在跑），`404` = 没挂上。

## 失败点

| 现象 | 原因 | 绕法 |
|---|---|---|
| 盾牌/预设都没有 | engines 与宿主不匹配，装载器整条 disable，只在 stderr 写一行 | 按 asar 里的真实版本装对应包 |
| 重装后文件是旧的 | 同版本 `pnpm add` 不覆盖文件 | 先删 `node_modules\@local\dsh-semantic-index` |
| `tar: Cannot connect to C:` | 盘符被当远程主机 | `Push-Location` + 相对路径 |
| `option '--profile' … is invalid` | `--profile` 是 CLI 顶层选项 | `dsh --profile <name> …` |
| 会话里没有画像 | 没选「语义索引」预设 | 新建会话选预设，或 `/semantic scope global` |
