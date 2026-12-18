# webAPP-AutoUpdate（自动更新 POC）

React 前端 + Node.js 后端，部署在 Windows IIS 上。打包机把发布包放进共享目录，
管理页列出所有发布包，**点一下就能更新**（或回滚），页面顶部大字显示当前版本号，升级是否成功一眼可见。

## 怎么做到不手动部署、不被文件锁卡住

```
C:\AutoUpdateApp\                  <- 本仓库
  launcher\launcher.js             常驻进程（不随发布包更新）
  config.json                      共享目录路径、端口等
  runtime\releases\1.0.1\          每个版本解压到独立目录
  runtime\releases\1.0.2\          <- 当前运行
  runtime\current.json             记录当前版本
IIS 站点  ──反向代理──>  localhost:3001 (launcher 启动的 Node 应用)
```

1. 管理页点「更新」→ 应用通知 launcher。
2. launcher 从共享目录复制 `webapp-x.y.z.zip` 到本地，解压到**新目录** `runtime\releases\x.y.z\`。
   正在运行的文件从不被覆盖，所以没有 Windows 文件锁问题。
3. launcher 停掉旧 Node 进程、启动新版本，检查 `/api/version` 返回新版本号。
4. 新版本起不来（30 秒内）→ **自动回滚**到上一个版本。
5. 旧版本保留最近 5 个，在管理页可一键回滚。

切换时服务会中断约 1 秒，IIS 会显示 `iis/updating.html`「正在更新」页面并自动刷新。

## 发布包格式

`webapp-<版本>.zip`，内容：

```
version.json      {"version":"1.0.3","builtAt":"...","notes":"..."}
server\index.js   Node 后端（只用内置模块，不需要 node_modules）
client\           React 构建产物
```

仓库里 `sample-releases\` 已经放了 3 个假发布包（1.0.0 / 1.0.1 / 1.0.2）可直接测试。

## 快速运行 POC（一台 Windows 电脑即可，需要 Node.js 18+）

```powershell
git clone https://github.com/ianyian/webAPP-AutoUpdate C:\AutoUpdateApp
cd C:\AutoUpdateApp
node launcher\launcher.js
```

浏览器打开 http://localhost:3001/admin

- 第一次运行会自动安装共享目录里最新的版本（默认是 `sample-releases\`，即 1.0.2）。
- 点「回滚到此版本」切到 1.0.0，顶部版本号和颜色会变化。
- 生成一个新包，刷新管理页，再点「一键更新到最新」：

```powershell
.\tools\New-Release.ps1 -Version 1.0.3 -Notes "我的第一个新版本"
```

（若提示脚本被禁止执行：`Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`）

## 在打包机上生成发布包

```powershell
.\tools\New-Release.ps1 -Version 1.0.4 -Notes "修复xxx" -OutDir \\BUILD-PC\releases
```

脚本会：构建 React → 组装 server + client + version.json → 压缩成 `webapp-1.0.4.zip` 放到共享目录。
（Linux/macOS 用 `tools/make-release.sh 1.0.4 "说明"`，逻辑相同。）

### npm SSL error（公司网络）

如果 `npm ci` 报 `UNABLE_TO_GET_ISSUER_CERT_LOCALLY`，说明公司代理替换了 HTTPS 证书。推荐让 npm 信任公司根证书（向 IT 要 `.pem` / `.cer` 文件）：

```powershell
npm config set cafile C:\certs\company-root-ca.pem
npm config delete strict-ssl   # 如果之前设置过 strict-ssl false，改回默认
```

临时办法是 `npm config set strict-ssl false`，但这会关闭证书校验，用完建议改回。

如果安装中途失败过，脚本下次会自动重新安装依赖，不需要手动删除 `app\client\node_modules`。

## 部署到 IIS 服务器

1. 复制 `config.example.json` 为 `config.json`，把 `releaseShare` 改成共享目录，例如 `"\\\\BUILD-PC\\releases"`。
   运行 launcher 的账号要能读这个共享目录。
2. 把 launcher 装成 Windows 服务，开机自启、挂了自动拉起（推荐 [NSSM](https://nssm.cc/)）：
   ```powershell
   nssm install WebAppLauncher "C:\Program Files\nodejs\node.exe" "C:\AutoUpdateApp\launcher\launcher.js"
   nssm set WebAppLauncher AppDirectory C:\AutoUpdateApp
   nssm start WebAppLauncher
   ```
3. IIS 安装 **URL Rewrite** 和 **Application Request Routing (ARR)**，在 ARR 的 Server Proxy Settings 勾选 *Enable proxy*。
4. 新建 IIS 站点，物理路径指向 `C:\AutoUpdateApp\iis\`（里面的 `web.config` 会把请求转发到 `localhost:3001`）。

## 配置 `config.json`

| 字段 | 说明 | 默认 |
|---|---|---|
| `packagePrefix` | 发布包文件名前缀（`<前缀>-x.y.z.zip`） | `webapp` |
| `dataDir` | 共用数据目录（配置文件等），所有版本共用，升级不覆盖。相对路径以仓库根目录为准 | `<runtimeDir>\data` |
| `runtimeDir` | 版本目录、状态文件和共用数据（`data\`）的位置 | `./runtime` |
| `releaseShare` | 发布包所在目录（可以是 UNC 共享路径）。设为空字符串时 launcher 不会报错退出，而是等待配置/发布包 | `./sample-releases` |
| `port` | Node 应用端口（IIS 转发到这里） | `3001` |
| `keepVersions` | 本地保留几个版本用于回滚 | `5` |
| `healthTimeoutSeconds` | 新版本多少秒内没起来就回滚 | `30` |

## 一台服务器跑多个应用（Signal Central）

launcher 可以带一个配置文件参数，每个应用一个 launcher 进程：

```powershell
node launcher\launcher.js config.signalcentral.example.json
```

Signal Central 的接入方式、本地测试和 IIS 部署步骤（一键安装脚本 `tools\Install-SignalCentral.ps1`）见 [SuTing/SignalCentralPortal/AUTO-UPDATE.md](SuTing/SignalCentralPortal/AUTO-UPDATE.md)。

## 注意（POC 未做的部分）

- 管理页**没有登录认证**，正式使用前要加上。
- 发布包没有签名/校验，正式使用可以加 SHA256 校验。
- 如果后端将来需要 npm 依赖，需要在打包时把 `node_modules` 一起打进 zip（打包机执行 `npm ci --omit=dev`）。
- launcher 本身更新需要手动替换并重启服务（它很少变）。
