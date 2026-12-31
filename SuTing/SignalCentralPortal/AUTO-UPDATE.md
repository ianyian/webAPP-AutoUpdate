# Signal Central 自动更新

Signal Central 由仓库根目录的 `launcher\launcher.js` 启动和更新，与 webapp 示例应用使用同一套机制：
每个版本解压到独立目录，切换时重启 Node 进程，新版本起不来会自动回滚。

- 页面右上角显示当前版本号（例如 `v1.0.2`；用 `npm run dev` / `npm start` 启动时显示 `dev build`）。
- **Admin → Application update**：点 **Refresh list** 读取发布包目录，列出所有 `signalcentral-x.y.z.zip`；
  点 **Update to vX** 或某一行的 **Install / Roll back**，自动复制、解压、重启，完成后页面自动刷新。
- 配置文件（SQL 连接、路径、信号等）保存在配置项 `dataDir` 指定的目录（没写时是 `<runtimeDir>\data`），**所有版本共用**，升级不会丢失。发布包里不含配置文件，安装新版本不会覆盖设置。
- **Admin → Application update → Restart application**：改了 configuration.json 或监控文件夹以后，点这个按钮重启应用（只重启 Node 应用进程，launcher / Windows 服务不动，不需要服务器管理员）。完成后页面自动刷新。
- **Admin → Files**：网页里查看和修改文件，不用登录服务器。
  - **Data**：数据目录（`configuration.json`、`protected-files.json`、`backups\`），升级永远不会覆盖。点任何文件名或 **Edit** 都能打开修改（configuration.json 也一样）。
  - **Application**：当前运行版本的目录 `<runtimeDir>\releases\<版本>`。这里的文件会被下一个发布包替换，**除非勾选 Keep on update**：勾选的文件/文件夹记在 `data\protected-files.json`，launcher 切换版本时把它们从旧版本复制到新版本。
  - **Launcher settings**：只显示 launcher 自己的配置文件（服务器上是 `C:\SignalCentral\config.signalcentral.json`：端口、发布包目录、数据目录等）。launcher 只在启动时读这个文件，所以保存后要点 **Restart service**：launcher 停掉应用后退出，Windows 服务（NSSM）几秒后自动重新启动它。改端口的话 IIS 站点的反向代理也要一起改。旧的 launcher 不会把文件位置告诉应用，这时按 `<runtimeDir>\..\config.signalcentral.json` 找；Restart service 需要新的 launcher.js。
  - 保存前自动备份旧内容到 `data\backups\`（每个文件保留最近 10 份）；`.json` 文件格式不对时不会保存；别人同时改过文件时会提示重新打开。只能打开 2 MB 以内的文本文件。
  - 保存后点提示里的 **Restart application** 让改动生效。
  - 注意：Restart 和 Keep on update 需要新的 `launcher\launcher.js`。服务器上旧的 launcher 也能用 Restart（应用自己退出，launcher 2 秒后重新启动），但 Keep on update 只有换了新 launcher 才生效：把仓库里的 `launcher\launcher.js` 复制到 `C:\SignalCentral\launcher\`，重启一次 SignalCentral 服务（或重新运行 Install-SignalCentral.ps1）。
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

## 第二步：部署到 IIS 服务器（一键安装脚本）

发布包放在另一台机器的共享目录（例如 `\\BUILD-PC\releases`），IIS 服务器只需要能读取它。

在 IIS 服务器上把仓库复制或 `git clone` 到任意位置，**以管理员身份**打开 Windows PowerShell，执行：

```powershell
cd C:\project\github\webAPP-AutoUpdate
Set-ExecutionPolicy -Scope Process Bypass -Force
.\tools\Install-SignalCentral.ps1
```

脚本会逐项询问设置，方括号里是默认值，**直接按 Enter 就用默认值**：

| 参数 | 问题 | 默认值 |
|---|---|---|
| `-ReleaseShare` | 打包机的发布包共享目录（UNC） | 可不填：再次运行时沿用已有配置；第一次安装不填就建本地文件夹 `<InstallDir>\releases`，把 `signalcentral-x.y.z.zip` 手动复制进去即可（服务每 30 秒检查一次） |
| `-ServiceAccount` | 服务运行账号 | `LocalSystem`（填 `DOMAIN\用户名` 时会弹出密码框，密码不会出现在命令行里） |
| `-InstallDir` | 安装目录 | `C:\SignalCentral` |
| `-ServiceName` | Windows 服务名 | `SignalCentral` |
| `-Port` | Node 内部端口 | `3002` |
| `-SiteName` | IIS 站点名（也是应用程序池名） | `SignalCentral` |
| `-SitePort` | IIS 站点端口（80 一般被 Default Web Site 占用） | `8099`，被占用时自动往后找空闲端口 |
| `-HostName` | IIS 主机名绑定 | 空（任何主机名） |

也可以直接在命令行给出，给出的就不再询问，例如：

```powershell
.\tools\Install-SignalCentral.ps1 -ReleaseShare \\BUILD-PC\releases -ServiceAccount CORP\svc-signalcentral
```

确认设置后，脚本**会显示要在打包机上授权哪个账号**：

- 用 `LocalSystem`（默认）时，访问其他服务器用的是**这台电脑的计算机账号**，例如 `CORP\IISSERVER01$`。
- 用 `CORP\svc-signalcentral` 时，就是这个账号。

在打包机上，把共享目录的**共享权限**和**文件夹安全（NTFS）权限**都给这个账号「读取」。
脚本会**用服务账号本身**实际读一次共享目录，读不到会明确提示要授权给谁；授权后重新运行脚本即可。

脚本自动完成以下步骤（已经做过的会跳过，可以重复运行）：

1. 检查 Node.js 18+（没有就提示去 nodejs.org 下载安装）
2. 安装 IIS 角色、IIS 管理控制台、IIS 脚本工具、**Windows Authentication**、**HTTP Tracing** 和 **ASP.NET 4.x**；下载并安装 **URL Rewrite** 和 **ARR**；打开 ARR 的 *Enable proxy*，并允许 URL Rewrite 设置 `HTTP_X_IIS_USER`
3. 复制 `launcher\`、`iis-signalcentral\` 到安装目录，生成 `config.signalcentral.json`
4. 下载 NSSM（放在 `<安装目录>\tools\nssm.exe`）
5. 用服务账号测试能否读取共享目录
6. 把 launcher 装成**开机自动启动**的 Windows 服务（日志：`<安装目录>\logs\service.log`）
7. 新建或更新 IIS 应用程序池（.NET CLR v4.0，集成管道）和站点（启用 Windows Authentication、关闭 Anonymous Authentication，反向代理到 `localhost:3002`），开放 IIS 站点防火墙端口；`App_Code\ForwardIdentityModule.cs` 在身份验证之后把登录用户（`DOMAIN\用户名`）写入 `X-IIS-User` 转发给 Node（URL Rewrite 在身份验证之前运行，单独无法取得用户）；若身份转发未通过，脚本会自动抓取一次 `/api/access` 的 IIS trace 并输出文件路径
8. 检查 `http://localhost:3002/api/version` 和经过 IIS 的 `/api/version`，显示当前版本号

完成后打开 `http://<服务器名>/` → Admin → Application update，确认能看到共享目录里的发布包。
更改 IIS 身份转发规则后，必须重新运行 `Install-SignalCentral.ps1`（以管理员身份）；仅安装应用发布包不会更新 IIS 站点的 `web.config`。

**服务器不能上网 / 公司代理拦截下载时**：在能上网的电脑下载以下文件，放进同一个文件夹（例如 `D:\installers`），
运行时加 `-OfflineDir D:\installers`：

- URL Rewrite：`rewrite_amd64_en-US.msi`（https://www.iis.net/downloads/microsoft/url-rewrite ）
- ARR：`requestRouter_amd64.msi`（https://www.iis.net/downloads/microsoft/application-request-routing ）
- NSSM：`nssm-2.24-101-g897c7ad.zip`（https://nssm.cc/download ）或解压出来的 `nssm.exe`
- 可选 Node.js：`node-v22.x.x-x64.msi`（服务器没装 Node 时自动安装）

**其他选项**：`-SkipIis`（只装服务，不动 IIS）、`-StopDefaultSite`（80 端口被 Default Web Site 占用时把它停掉）、
`-AcceptDefaults`（不询问，全部用命令行参数和默认值，适合自动化）、`-DataDir`（另外指定数据目录）。

**清理旧安装（只需一次）**：如果以前装的时候站点名填了 `Default Web Site`（旧版脚本会把它的目录、应用程序池、绑定改掉），
先运行 `.\tools\Reset-SignalCentral.ps1`：备份 IIS 配置和设置文件夹，删除旧服务，把 Default Web Site 恢复到
`%SystemDrive%\inetpub\wwwroot` + `DefaultAppPool`（下面的应用不动），然后再运行安装脚本。新版安装脚本会拒绝使用 `Default Web Site`。

**卸载**：`.\tools\Install-SignalCentral.ps1 -Uninstall` 会询问要删除的 Windows 服务名和 IIS 站点名
（同时删除与站点同名的应用程序池），显示目标并要求确认。输入安装时使用的名称；默认均为 `SignalCentral`。
也可以直接指定名称，例如：

```powershell
.\tools\Install-SignalCentral.ps1 -Uninstall -ServiceName SignalCentralTest -SiteName SignalCentralTest
```

使用 `-AcceptDefaults` 可跳过询问和确认（适合自动化，未指定的名称使用 `SignalCentral`）；
使用 `-SkipIis` 仅删除服务，不询问或修改 IIS。安装目录和数据文件保留，需要时手动删除。

**注意**：服务账号装好后**不要更换**：Signal Central 用 Windows DPAPI 加密保存的密码只有同一个账号能解密。
服务账号还需要能访问 SQL Server 和被监控的网络路径。

<details>
<summary>手动部署步骤（脚本做的就是这些，仅供参考）</summary>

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
3. **装成 Windows 服务**（[NSSM](https://nssm.cc/)）：
   ```powershell
   nssm install SignalCentral "C:\Program Files\nodejs\node.exe" "D:\SignalCentral\launcher\launcher.js" "D:\SignalCentral\config.signalcentral.json"
   nssm set SignalCentral AppDirectory D:\SignalCentral
   nssm set SignalCentral ObjectName DOMAIN\svc-signalcentral <密码>
   nssm start SignalCentral
   ```
4. **IIS**：安装 URL Rewrite 和 ARR，在 ARR 的 Server Proxy Settings 勾选 *Enable proxy*；
   新建站点，物理路径指向 `D:\SignalCentral\iis-signalcentral\`（请求会转发到 `localhost:3002`）。

</details>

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
