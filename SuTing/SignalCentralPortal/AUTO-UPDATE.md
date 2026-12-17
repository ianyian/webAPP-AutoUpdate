# Signal Central 自动更新

Signal Central 由仓库根目录的 `launcher\launcher.js` 启动和更新，与 webapp 示例应用使用同一套机制：
每个版本解压到独立目录，切换时重启 Node 进程，新版本起不来会自动回滚。

- 页面右上角显示当前版本号（例如 `v1.0.2`；用 `npm run dev` / `npm start` 启动时显示 `dev build`）。
- **Admin → Application update**：点 **Refresh list** 读取发布包目录，列出所有 `signalcentral-x.y.z.zip`；
  点 **Update to vX** 或某一行的 **Install / Roll back**，自动复制、解压、重启，完成后页面自动刷新。
- 配置文件（SQL 连接、路径、信号等）保存在配置项 `dataDir` 指定的目录（没写时是 `<runtimeDir>\data`），**所有版本共用**，升级不会丢失。发布包里不含配置文件，安装新版本不会覆盖设置。
- 本地测试用的 `config.signalcentral.example.json` 把 `dataDir` 设成 `SuTing\SignalCentralPortal\data`，所以 `npm run dev` 和 launcher 用的是**同一份设置**。

---

## 在 VS Code 里运行

API 和前端页面是**同一个 Node 进程、同一个端口 3002**，一个命令就全部启动，不需要再分别启动 vite 和后端。

用 VS Code 打开仓库根目录 `webAPP-AutoUpdate`，有两种方式：

| 方式 | 怎么启动 | 用途 |
|---|---|---|
| **开发模式** | 按 `F5`，选 **Signal Central (dev, one command)**；或终端执行 `cd SuTing\SignalCentralPortal`、`npm install`（第一次）、`npm run dev` | 改代码时用：前端热更新，改后端文件自动重启。打开 http://localhost:3002 ，版本显示 `dev build`，不能执行更新 |
| **自动更新模式** | 按 `F5`，选 **Signal Central (launcher, auto-update)**；或终端执行 `node launcher\launcher.js config.signalcentral.example.json` | 测试升级/回滚，和 IIS 上的运行方式一样。打开 http://localhost:3002 |

两种方式都用 3002 端口，不要同时运行。

## 第一步：本地跑通（一台 Windows 电脑，需要 Node.js 18+）

```powershell
cd C:\project\github\webAPP-AutoUpdate
git pull
node launcher\launcher.js config.signalcentral.example.json
```

1. 第一次运行会自动安装 `sample-releases\` 里最新的假发布包（1.0.2）。
2. 浏览器打开 http://localhost:3002 ，右上角显示 `v1.0.2`。
3. 点 **Admin** → **Application update**，选 v1.0.0 点 **Roll back**，几秒后页面刷新，右上角变成 `v1.0.0`。
4. 生成一个新版本（另开一个 PowerShell 窗口）：
   ```powershell
   .\tools\New-SignalCentralRelease.ps1 -Version 1.0.3 -Notes "my first Signal Central release"
   ```
   回到 Admin 点 **Refresh list**，出现 v1.0.3，点 **Update to v1.0.3**。

停止：在运行 launcher 的窗口按 `Ctrl+C`。

> 发布包目录在配置文件 `releaseShare` 里设置。本地测试默认是仓库里的 `sample-releases\`，
> 也可以改成任意本地文件夹，例如 `"C:\\temp\\releases"`。

## 第二步：部署到 IIS 服务器

发布包放在另一台机器的共享目录（例如 `\\BUILD-PC\releases`），IIS 服务器只需要能读取它。

1. **复制代码**到服务器，例如 `D:\SignalCentral\`（只需要 `launcher\`、`iis-signalcentral\` 和配置文件；应用本身由 launcher 从发布包安装）。
2. **配置**：复制 `config.signalcentral.example.json` 为 `config.signalcentral.json`，修改：
   ```json
   {
     "packagePrefix": "signalcentral",
     "releaseShare": "\\\\BUILD-PC\\releases",
     "runtimeDir": "D:\\SignalCentral\\runtime",
     "port": 3002,
     "keepVersions": 5,
     "healthTimeoutSeconds": 60
   }
   ```
3. **装成 Windows 服务**（推荐 [NSSM](https://nssm.cc/)）：
   ```powershell
   nssm install SignalCentral "C:\Program Files\nodejs\node.exe" "D:\SignalCentral\launcher\launcher.js" "D:\SignalCentral\config.signalcentral.json"
   nssm set SignalCentral AppDirectory D:\SignalCentral
   nssm set SignalCentral ObjectName DOMAIN\svc-signalcentral <密码>
   nssm start SignalCentral
   ```
   服务账号需要：读取发布包共享目录、访问 SQL Server 和监控的网络路径。
   **之后不要更换这个账号**：Signal Central 用 Windows DPAPI 加密保存的密码只有同一个账号能解密。
4. **IIS**：安装 URL Rewrite 和 ARR，在 ARR 的 Server Proxy Settings 勾选 *Enable proxy*；
   新建站点，物理路径指向 `D:\SignalCentral\iis-signalcentral\`（请求会转发到 `localhost:3002`）。
5. 打开站点 → Admin → Application update，确认能看到共享目录里的发布包。

### 从现有部署迁移配置

如果之前用 `npm start` 运行过，配置在 `SuTing\SignalCentralPortal\data\configuration.json`。
把它复制到 `<runtimeDir>\data\configuration.json` 后重启服务即可。

## 打包（在打包机上）

一个命令（两种写法任选）：

```powershell
# 在仓库根目录
.\tools\New-SignalCentralRelease.ps1 -Version 1.0.4 -Notes "fix xxx" -OutDir \\BUILD-PC\releases
# 或在 SuTing\SignalCentralPortal 目录
npm run release -- -Version 1.0.4 -Notes "fix xxx" -OutDir \\BUILD-PC\releases
```

脚本会先构建前端，再把前端和后端打进同一个 zip；服务器上 launcher 只启动 `server.mjs` 一个进程，它同时提供页面和 API。

包里包含：后端 `.mjs` / `.ps1`、构建好的前端 `dist\`、只含运行依赖的 `node_modules\`（约 1.5 MB），
以及 `version.json`（`"entry": "server.mjs"` 告诉 launcher 启动哪个文件）。

## 注意

- 经 IIS 反向代理后，所有请求在 Node 看来都来自本机，所以 `local-access.mjs` 的「仅本机可用 Admin」限制不再有效
  （目前 `TEMPORARY_ALLOW_REMOTE_ADMIN = true`，本来就对所有人开放）。正式使用前需要给 Admin 加登录认证。
- `npm run dev` / `npm start` 不是由 launcher 启动的：Admin 里能看到 `sample-releases\` 的发布包列表，但按钮显示 **Update needs launcher**，不能安装。要测试升级/回滚，请用 launcher 方式启动。
- 不用 launcher、直接在服务器上跑也可以：`npm install` 后 `npm start`（先构建前端，再启动），同样是一个进程。没有自动更新。
- 本地测试用的发布包是在 Linux 上生成的，只含纯 JavaScript 依赖，可以直接在 Windows 上运行。
