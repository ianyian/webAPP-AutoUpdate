# Signal Central User Manual

This manual explains how to use Signal Central and how Portal Administrators configure it. Screenshots show the application with **fictional example data and simulated responses**; server names, accounts, statuses, paths, and results are not real.

## Contents

- [Getting started](#getting-started)
- [Monitoring dashboard](#monitoring-dashboard)
- [Flow checking](#flow-checking)
- [Folder monitoring](#folder-monitoring)
- [TV display and personal settings](#tv-display-and-personal-settings)
- [Administrator: before you configure](#administrator-before-you-configure)
- [Administrator: connections](#administrator-connections)
- [Administrator: monitoring signals](#administrator-monitoring-signals)
- [Administrator: flow checks](#administrator-flow-checks)
- [Administrator: folder monitoring paths](#administrator-folder-monitoring-paths)
- [Administrator: access control](#administrator-access-control)
- [Administrator: application update and files](#administrator-application-update-and-files)
- [Administrator: export and import](#administrator-export-and-import)
- [Administrator: configuration settings history](#administrator-configuration-settings-history)
- [Administrator: connected users](#administrator-connected-users)
- [Troubleshooting](#troubleshooting)

## Getting started

1. Open the Signal Central URL provided by your administrator and sign in if prompted.
2. The **Monitoring** page opens by default. Use the left menu to open **Flow checking**, **Folders**, or **Settings**.
3. If you have Portal Admin access, **Admin** is also available. The bottom of the menu shows the identity forwarded by IIS as **Connected as**.

The admin page separately shows the **API process account**. That is the account running the server, not necessarily the signed-in user. Ask your administrator if your identity is unavailable or the Admin option is missing.

## Monitoring dashboard

The dashboard combines enabled SQL Server, file-based, SFTP, and FTP signals. Each tile shows the latest result received by this browser, a status, and a last-check time. File-based tiles can show a WIP count and last file arrival; SQL tiles display the status and message returned by their query.

![Example monitoring dashboard with signal statuses and controls](manual-images/01-monitoring.png)

### Find and refresh signals

1. Use **Find signal** to search by code or description.
2. Select a status button to show only that status, or choose **All signals**.
3. Choose a time window and a layout such as **Problems first**, **By category**, or **Compact tiles**.
4. Select the refresh icon on a tile to recheck that signal, or **Refresh all** to reload signal settings and recheck all displayed signals.
5. To inspect a signal, select its tile. SQL signals open query results; file-based, SFTP, and FTP signals open a list of matching files.
6. To read a signal's description, hold the mouse pointer over its tile. The tooltip also shows the full problem message and last check time.

| Status | Meaning |
|---|---|
| **OK** | The check reported normal operation. |
| **Failed** | A configured failure condition or SQL query reported a failure. |
| **Overdue** | An arrival or other condition is overdue according to the signal's rules or query. |
| **Unknown** | The check could not determine a status, for example because a path or database is unavailable. Read the displayed reason. |
| **Not loaded** | No result has been received yet. |

The selected time window filters the WIP file count and supplies the SQL query's time-window placeholder. It does **not** filter the file list or change file health rules.

### SQL results

Select a SQL tile to see the result tables returned by its latest check. The first table supplies the tile status and message. Use **Refresh** in the dialog to run the check again.

![Example SQL monitoring result tables](manual-images/02-sql-results.png)

### Browse signal files

1. Select a file-based, SFTP, or FTP tile.
2. Browse the configured paths and matching files. The list reports path errors when a folder cannot be read.
3. Enter text in **Search files and contents** to search matching filenames and file contents.
4. Select a filename to open its content. Close the preview to return to the list.

![Example signal file list and search](manual-images/03-files.png)

![Example file content preview](manual-images/04-file-preview.png)

Content search and format checks read whole files and can be resource-intensive on large files or folders.

### When checks run

The current solution is **browser-driven**, not a background monitoring service. An open Monitoring page requests enabled signals on load and schedules each automatic refresh according to its configured **Tile auto-refresh** value. A value of `0` disables automatic refresh, but manual refresh remains available. A visited Monitoring page continues refreshing while the user is in Admin in the same tab.

With no browser or other client requesting checks, Signal Central does not periodically check the configured databases or file sources. An open browser tab can also be delayed or suspended by the browser or device.

The server shares completed SQL, FTP, SFTP and file-signal results between browsers in an in-memory cache, separately for each signal and time window. A page load or automatic refresh uses the cached result until the configured **Tile auto-refresh** interval expires; the next request checks the source again. A tile that receives an already cached result refreshes when that result expires, not after another full interval. If the interval is `0`, each page load checks the source. A manual tile refresh or **Refresh all** requests a fresh check and updates the shared result; simultaneous checks for the same signal and window share one operation. Results show the actual check time. If a check fails, the old successful result is not returned as current. Saving configuration or restarting the Node app clears the cache, and entries can be evicted early if the cache is full. File content searches and previews, Flow Checking and network folder monitoring still access their sources separately.

## Flow checking

Flow checking searches for a unit or package serial number across the configured checks for one flow type. It can show whether records or a matching file were found at each stage.

![Example flow checking search and result cards](manual-images/05-flow-checking.png)

1. Select **Flow checking** in the left menu.
2. Select a **Flow type**.
3. Enter a **Serial Number** and select **Search**.
4. Review the cards in the configured order:
   - Green: records or the expected file were found.
   - White: no records or file were found.
   - Red: the check failed; read the error.
5. Select a green SQL result card to see its returned tables. Where available, double-click an ID value or focus it and press Enter to view a related record.
6. Drag a card by its handle, or use the arrow keys on its focused handle, to rearrange the display. This does not change the administrator's saved order.

Changing the flow type or starting a new search clears the previous result. Searches execute the configured queries; they do not depend on other checks completing first.

## Folder monitoring

The **Folders** page lists saved network paths that have monitoring enabled. It shows the number of regular files directly in each folder and the oldest file's creation time. Subfolders and symbolic links are not counted.

![Example folder monitoring counts and thresholds](manual-images/06-folder-monitoring.png)

1. Select **Folders**.
2. Review file counts and the oldest file time. A count is red when it is **greater than**, not equal to, the configured file limit.
3. Select **Refresh** to check again. The page also checks on opening, when its browser tab regains focus, and 60 seconds after a completed check while the page remains active.
4. An unavailable folder displays an error instead of a partial count. Contact an administrator if it remains unavailable.

Folder checks use the API process account, not the browser user's credentials.

## TV display and personal settings

![TV design and theme settings](manual-images/07-settings.png)

1. Select **Settings**.
2. Choose a TV design: **Auto-flip pages**, **Problems first**, **Ticker**, or **By category**.
3. Set the page durations, maximum signals per page, and ticker speed.
4. Choose a theme: light, dark, or follow the operating system.
5. Select **Open TV mode**, or select **TV mode** on Monitoring. Move the mouse to reveal controls; press **Esc** to leave.

These settings are stored in the current browser, so each TV or PC can have its own display. Monitoring layouts are also remembered per browser.

## Administrator: before you configure

1. Sign in with an account allowed to use **Admin** and select **Admin**.
2. Use **Signals and connections**, **Flow checks**, **Network file paths**, and **Who can open Admin** under Configuration. System options include **Application update**, **Files**, **Export and import**, **Configuration settings history**, and **Connected user**.
3. In an editor, **Apply** stages the change. To make staged configuration live, select **Save configuration** in the unsaved-changes bar. Select **Discard** to reload saved settings.
4. Review the success or error message. Saving does not automatically test connections. Portal Admin entries may save separately if another configuration section fails validation; read the result carefully.

**Important:** Files edited under Admin → Files save independently, not through the configuration save bar. Back up settings before significant changes.

## Administrator: connections

Open **Admin → Signals and connections → Connections**. Create a connection before creating a signal or flow check that uses it. Existing connections can be edited or tested from their rows.

![Connections overview](manual-images/08-connections.png)

### SQL Server connection

![Add SQL Server connection dialog](manual-images/09-sql-connection.png)

1. Under **SQL Server connections**, select **+ Add connection**.
2. Enter a connection **Name**, **Server**, **Database**, and timeout.
3. Choose the authentication method:
   - **Windows (service account)**: leave username and password blank to use the API service account, or enter Windows credentials to impersonate that account.
   - **SQL account**: enter the SQL login and password.
4. Select **Test** and resolve any connection error. Select **Apply**, then **Save configuration**.
5. Ensure the chosen account has the required database permissions. Windows impersonation requires the account to be allowed interactive logon on the API host.

The current SQL configuration encrypts traffic but uses `TrustServerCertificate=true`, so server certificate identity is not verified. See [SQL Server certificate trust](README.md#sql-server-certificate-trust) before production use.

### File-based impersonation

![Add file-based impersonation dialog](manual-images/10-file-impersonation.png)

1. Under **File-based Impersonation**, select **+ Add impersonation**.
2. Enter a name, Windows user, password, and optional description.
3. Enter a test path and select **Test** to verify logon and folder listing. The test path is not saved; test each path separately when permissions differ.
4. Select **Apply**, then **Save configuration**.
5. Select this account in a file-based signal or an eligible flow file check. Otherwise those checks use the API service account.

The account needs interactive logon permission on the API host and the required share and filesystem permissions. Folder monitoring always uses the API process account.

### SFTP server

![Add SFTP server dialog](manual-images/11-sftp-connection.png)

1. Under **SFTP servers**, select **+ Add SFTP server**.
2. Enter the name, host, port, and user. Choose password or private-key-file authentication and supply the required credential or key path.
3. Select **Test**, then **Apply** and **Save configuration**.
4. Create an SFTP signal and select this server.

**Test checks host reachability only**; it does not verify SSH authentication. The current implementation does not pin the SSH host key. The API account must be able to read a configured private-key file.

### FTP server

![Add FTP server dialog](manual-images/12-ftp-connection.png)

1. Under **FTP configurations**, select **+ Add FTP server**.
2. Enter the name, host, port, user, and password.
3. Select **Test**, then **Apply** and **Save configuration**.
4. Create an FTP signal and select this server. Ensure the API host can reach the server's passive data ports.

**Test checks host reachability only**, not FTP authentication. FTP transmits credentials and files unencrypted; use it only on a trusted network and prefer SFTP. FTPS is not supported.

Passwords and SFTP key passphrases are protected using Windows DPAPI for the API service account. Changing the service account or moving a regular backup to another machine can make saved credentials unreadable.

## Administrator: monitoring signals

Open **Admin → Signals and connections**. Choose the signal-type tab and use its **Add** button. Changes made in a dialog are staged with **Apply**; select **Save configuration** afterward. To edit or delete a signal, use its row's **Edit** button; use its **Enabled** switch to include or exclude it from monitoring.

### SQL Server signal

![Add SQL Server signal dialog](manual-images/13-sql-signal.png)

1. Select **SQL Server signals → + Add SQL Server Signal**.
2. Enter a unique **Signal code**, description, tile group, direction, and order.
3. Select the saved **SQL Server connection**.
4. Enter a SQL query or select **Generate Sample Script** and adapt the example. The first row of the first result table must contain:
   - `Status`: `OK`, `Failed`, `Overdue`, or `Unknown`.
   - `ErrorMessage`: a message or `NULL`.
5. Scroll down in the dialog and set **Tile auto-refresh**, **Expected frequency**, and **Overdue when nothing within**. The query decides how to use the timing values.
6. Optionally select **Run Query** to execute the current query immediately and inspect its returned tables.
7. Select **Apply**, then **Save configuration**. Return to Monitoring and verify the tile.

The query can use `{ExpectedFrequencyInMin}`, `{OverdueWhenNothingInMin}`, and `'{LastUTCTimeStamp}'`. The last placeholder represents the beginning of the selected time window in UTC. Use read-only queries and restrict database permissions: queries execute when a source check is needed, and **Run Query executes immediately**. The editor blocks some direct writes to physical tables, but cannot inspect stored procedures or dynamic SQL and is not a security boundary. Do not return data that monitoring users should not see.

### File-based signal

![Add file-based signal dialog](manual-images/14-file-signal.png)

1. Select **File-based signals → + Add file Signal**.
2. Enter the signal code and description, choose a group and direction, and set tile order.
3. Enter a **File name pattern**, such as `*.xml`, and choose the file format. Patterns support `*` and `?`.
4. Optionally enable **Use file-based impersonation for all paths** and select a configured account. Otherwise the API service account is used.
5. Select **+ Add path** and enter each folder, its role (**WIP / Active**, **Processed**, **Archive**, or **Error**), and whether to include subfolders. Configure a WIP / Active path for a reliable WIP count.
6. Scroll down and set the auto-refresh interval, expected frequency, maximum WIP time, overdue interval, and **Failed when** rule.
7. Select **Apply**, then **Save configuration**. Check the tile and its file list on Monitoring.

For file signals, **Expected frequency** alone does not set failure or overdue status; the separate overdue setting controls overdue status. A zero timing value disables that timing rule or automatic refresh. File creation time is used for local/shared file arrival and WIP age.

### SFTP signal

![Add SFTP signal dialog](manual-images/15-sftp-signal.png)

1. Configure the SFTP server first under **Connections**.
2. Select **SFTP signals → + Add SFTP Signal**.
3. Enter the general settings, select the SFTP server, and enter a filename pattern and format.
4. Add paths on that server, such as `/incoming`, with their roles and subfolder options.
5. Set monitoring rules, select **Apply**, and then **Save configuration**.
6. Verify the tile and browse its matching files. SFTP uses server-reported modification times for arrival and WIP age.

### FTP signal

![Add FTP signal dialog](manual-images/16-ftp-signal.png)

1. Configure the FTP server first under **Connections**.
2. Select **FTP signals → + Add FTP Signal**.
3. Enter the general settings, select the FTP server, and enter the filename pattern and format.
4. Add paths on that server and configure their roles, subfolder options, and monitoring rules.
5. Select **Apply**, then **Save configuration**, and verify the tile. FTP uses server-reported modification times; servers that cannot provide reliable timestamps can report paths as unreadable.

## Administrator: flow checks

![Flow checks administration](manual-images/17-admin-flow.png)

1. Configure a SQL Server connection under **Signals and connections → Connections**.
2. Open **Admin → Flow checks**. Select an existing flow type or select **+ Add flow type**, and enter its name and description.
3. Select **+ Add flow check**. Enter the **Flow Checking Name** and select a SQL Server connection.
4. Enter a SQL query using an unquoted `@sn` parameter, for example `WHERE SerialNumber = @sn`. **Generate Sample SQL Query** inserts an example that you can adapt.
5. Leave **Enable** checked to include the check in searches. To check for a file returned by SQL, scroll down, select **check file exists in path**, and enter the network path. Optionally select a file-based impersonation.
6. Optionally select **Run Query**, enter a sample serial number, and inspect its returned tables. This executes the query; for file checks, it shows the returned filename but does not check the file itself.
7. Add other checks as needed. Drag their handles or use the Up/Down arrow keys to set their saved order.
8. Select **Save configuration**, then test a serial number in **Flow checking**.

Use trusted read-only queries and least-privilege SQL permissions. Direct writes to physical tables are checked, but stored procedures and dynamic SQL are not inspected. Remove a flow type's checks before deleting the type.

## Administrator: folder monitoring paths

![Network file paths administration](manual-images/18-admin-paths.png)

1. Open **Admin → Network file paths** and select **+ Add path**.
2. Enter a **Display name** and **Network path**.
3. Check **Show on Folders page**, enter a signal type for reference, and set the non-negative **File limit**.
4. Select **Save configuration**, then open **Folders** to verify the count. The count turns red only above the limit.
5. Ensure the API service account can list the folder and read file metadata. This feature does not use a signal's file impersonation setting.

## Administrator: access control

![Portal Admin allowlist](manual-images/19-admin-access.png)

1. Open **Admin → Who can open Admin**.
2. Enter an Active Directory account as `DOMAIN\Username` and select **+ Add user**. Add the administrators who need access, including yourself if appropriate.
3. Select **Save configuration**. Check the reported result and verify an intended administrator can still access Admin.
4. To revoke access, select **Remove** next to the user and save again.

An **empty allowlist permits everyone who can reach the application** to use Admin. A username without a domain can match that username in any domain, so prefer `DOMAIN\Username`. This list controls portal administration; it does not grant SQL or file permissions. IIS authentication and identity forwarding must be configured correctly.

## Administrator: application update and files

### Application update

![Application update and release list](manual-images/20-admin-update.png)

1. Open **Admin → Application update**.
2. Review the running version, latest version, and available release packages. Select **Refresh list** if needed.
3. Select **Update**, **Install**, or **Roll back** for the intended version and confirm. These actions require a launcher-managed deployment.
4. Wait for the application to restart and verify the running version and monitoring afterward. Users and TVs are disconnected briefly.
5. Use **Restart application** when required by a configuration or file change.

For installation, release packaging, launcher settings, and rollback details, see [AUTO-UPDATE.md](AUTO-UPDATE.md).

### Server files

![Administration file browser](manual-images/21-admin-files.png)

1. Open **Admin → Files** and select the appropriate folder tab, such as **Data** or **Application**.
2. Browse to an allowed text file and select **Edit** or the filename.
3. Make the intended change and select **Save** in the file editor. The file is saved immediately and the previous version is backed up.
4. Follow the on-screen prompt if an application or service restart is needed. Changes to launcher settings require **Restart service**; changing the Node port also requires the IIS proxy configuration to be updated.
5. For eligible application files, use **Keep on update** when they must survive a release update. Data files are retained across updates.

Edit server files only when authorized and after taking an appropriate backup; incorrect changes can affect all users.

## Administrator: export and import

![Export and import settings](manual-images/22-admin-transfer.png)

### Back up for the same machine

1. Open **Admin → Export and import** and select **Export settings**.
2. Store the downloaded JSON securely. It can include encrypted credentials and can contain sensitive configuration.
3. A regular backup's encrypted credentials require the same Windows account and machine to decrypt.

### Move settings to another machine

1. On the source, select **Export without passwords** under **Export for another machine**.
2. Transfer the file securely. On the destination, select **Import settings**, choose the file, and confirm.
3. Review the import message and on-screen configuration. The destination's saved connections and Portal Admin list are retained; imported signals and checks are matched to local connections by ID or name where possible.
4. Under **Signals and connections → Connections**, enter any credentials identified as missing. Private key files themselves are not included; transfer and secure them separately.
5. Review paths, server names, permissions, and service identity on the destination. Select **Save configuration** to apply, or **Discard** to restore saved settings.

Import replaces the settings on screen but does not itself save them. Both export types can contain sensitive configuration.

## Administrator: cache usage

1. Open **Admin → Cache usage**. Choose **Today**, **Last 7 days** or **Last 30 days**, and select **Refresh** to update the figures.
2. Each row is one signal and time window. **From cache** and **Shared waits** are requests that did not start a new source check; **Source checks** are actual SQL, FTP, SFTP or folder checks.
   **Total API requests** counts requests across the selected period. **Current cache API requests** is the number of requests answered by the current cached result; it starts again when the cache expires or the signal is checked again. Select its line chart for a detail dialog with summary cards, cache status, creation and expiry times, and charts by time, hour and weekday (server time). Hover over a chart point for its request count.
3. To validate results, turn on **Save cache contents to the data folder**. Then, on the monitoring page, refresh the signal.
4. Open **Admin → Files**, then the data folder's `cache-content` folder. The file shows the time window, check times, the inputs used (such as the SQL query as run) and the result. Compare it with the source soon afterwards, because source data can change.
5. Turn the setting off when you finish. Saved files can contain query results and file names.

Counts are kept for 30 days and survive restarts, although up to the last minute can be lost.

## Administrator: configuration settings history

1. Open **Admin → Configuration settings history**, below **Export and import**.
2. Each row represents one save, with the newest first. Select a row or **View details** to see its settings and their old and new values. Use the search box to filter by user, time, source, setting or value, and select **Refresh** to reload.
3. History covers portal configuration and Admin account saves, plus `configuration.json`, `config.signalcentral.json` and `web.config` saved through **Admin → Files**. Importing settings is recorded when you save them, not when you stage the import.

Passwords, encrypted credentials, SQL query text and unclassified values are redacted; values in `web.config` are redacted. The Windows user is supplied by IIS; if it is unavailable the history says **Identity unavailable**. Changes made outside Signal Central are not recorded. History is kept beside the portal configuration and expires after 30 days; cleanup also runs hourly while the API is running. If a change saves but history cannot be recorded, a warning is displayed. The file is not a tamper-proof audit log and separate API processes are not coordinated.

## Administrator: connected users

1. Open **Admin → Connected user**, below **Export and import**.
2. Review the Windows identities and their last-seen times. Select **Refresh** for an immediate update; the list also refreshes every 30 seconds while open.
3. Each browser tab sends a heartbeat every 30 seconds. A user remains on the list for two minutes after the latest heartbeat. Multiple tabs using the same Windows identity share one row; visitors whose identity is unavailable share an **Identity unavailable** row.

The list is an estimate: sleeping tabs or network interruptions can make open browsers disappear, and a closed tab's user remains until the two-minute timeout unless another tab sends a heartbeat. Identities come from IIS, not browser-supplied names. The list is kept in the current API process's memory, resets on restart, and is not shared across separate API instances.

## Troubleshooting

| Symptom | What to check |
|---|---|
| **Connected as: Identity unavailable** | Check IIS Windows Authentication and identity forwarding with the IIS administrator. The browser identity and API process account are different. |
| Admin is missing or access is denied | Ask a Portal Admin to check **Who can open Admin** and verify your IIS-forwarded identity. |
| A signal is Unknown | Open the tile and read the reason. Check the relevant connection, credentials, query result shape, path, and server-side permissions. |
| SFTP or FTP Test passes but monitoring fails | Test verifies reachability only. Check authentication, path permissions, and—for FTP—passive data ports and timestamps. |
| SQL signal shows Unknown | Confirm the query returns a first row with valid `Status` and `ErrorMessage` columns, and that the connection account has permissions. |
| Folder is unavailable | Check that the API service account can reach the share and read file metadata. |
| Changes disappear | Editor **Apply** only stages changes; select **Save configuration** and verify its result. Files in Admin → Files have their own Save button. |
| Status did not update while nobody was viewing | Monitoring is browser-driven; no independent background polling is provided by the current solution. |

For detailed configuration behavior and operational requirements, see [README.md](README.md).
