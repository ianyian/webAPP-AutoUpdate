# Signal Central

For an illustrated guide to using and configuring the portal, see the [User Manual](USER-MANUAL.md).

The API and the React page run in **one Node.js process on one port (3002)**. One command starts everything:

| Command | Use | Open |
|---|---|---|
| `npm run dev` | Development. Page changes hot-reload; the server restarts by itself when server files change. | http://localhost:3002 |
| `npm start` | Production-like run on a server without the launcher: builds the page, then serves page + API. | http://localhost:3002 |
| `npm run release -- -Version 1.0.4 -Notes "..."` | Build an auto-update package (`signalcentral-1.0.4.zip`), see AUTO-UPDATE.md. | |

Run `npm install` once first. Set `PORT` to use another port. Under the launcher (auto-update, IIS) the
launcher starts `server.mjs` itself; see [AUTO-UPDATE.md](AUTO-UPDATE.md).

- **Admin** in the menu opens `#/admin` in the same tab. A visited Monitoring page stays loaded behind it and keeps refreshing; its status is shown at the top of Administration. One section shows at a time: Signals and connections, Flow checks, Network file paths, Who can open Admin, Application update, Files, Export and import, Configuration settings history, and Connected user.
- **Monitoring** is the workspace landing page. **Flow checking** and **Folders** are in the menu.
**Portal Admin access:** **Who can open Admin** maintains a list of allowed
Active Directory users. Leave the list empty to allow everyone; when entries are
present, only matching users can open the Administration page or use protected
Admin APIs, including every connection test and **Run Query**. Prefer `DOMAIN\\Username` entries. `Username` entries also match the
same username from any domain but are less specific.

The installer configures the IIS site with **Windows Authentication** enabled
and **Anonymous Authentication** disabled. It installs the Windows Authentication
and ASP.NET 4.x IIS features when needed and runs the site's application pool on
.NET CLR v4.0 (Integrated pipeline). URL Rewrite runs before IIS authentication,
so it cannot forward the user by itself; instead
`iis-signalcentral/App_Code/ForwardIdentityModule.cs` runs after Windows
Authentication and sets `X-IIS-User` to the authenticated `DOMAIN\Username`
(replacing any value sent by the browser) before ARR proxies the request to Node.
The API trusts only `X-IIS-User`. Re-run `Install-SignalCentral.ps1` after
updating it; installing an app release alone does not update the IIS site
configuration.

Admin access depends on IIS authentication and is not a SQL impersonation setting.
The launcher binds Node to `127.0.0.1` by default so remote clients must pass
through IIS; set `HOST=0.0.0.0` only when intentionally exposing Node directly.
The foot of the menu shows the browser identity forwarded by IIS and the running version.
Administration separately shows the API process account.

**Admin → Connected user** lists identities with a browser heartbeat in the last two minutes.
Each open tab sends a heartbeat every 30 seconds; multiple tabs with the same Windows identity
share a row, and visitors whose IIS identity is unavailable share an **Identity unavailable**
row. The list refreshes every 30 seconds and has a manual **Refresh** button. It is an estimate,
not a live connection count: sleeping tabs or network interruptions can temporarily disappear,
and closing a tab does not immediately remove its user. Entries are held only in the API process's
memory and are lost on restart; separate API instances do not share their lists. The list API is
restricted by the Portal Admin allowlist. Correct identity forwarding through IIS is required.

**Admin → Configuration settings history** records changes saved through the portal's
configuration forms and Portal Admin accounts, and edits to `configuration.json`,
`config.signalcentral.json` and `web.config` through **Admin → Files**. It shows the
one row per save, newest first; select a row for its settings and previous and new values.
Search filters the history by user, time, source, setting or value. Passwords,
protected credentials, SQL query text and unclassified values are redacted; `web.config`
values are redacted. Changes outside Signal Central and staged imports that have not been
saved are not recorded. Missing IIS identities are shown as **Identity unavailable**.
The history is stored in `configuration-history.json` beside the portal configuration,
survives restarts and is restricted by the Portal Admin allowlist. Entries expire after
30 days and are purged during reads, writes and an hourly background cleanup while the
API is running. If history cannot be written, the save still succeeds with an explicit
warning. This local file is not a tamper-proof audit log and is not coordinated across
multiple API processes.

**Flow checks** holds the queries used by Flow checking. Choose a flow type to see its checks listed in running order; drag a check (or use the Up and Down keys on its handle) to reorder it, and select it to edit it. The list shows which checks are off or have missing details. Each flow check uses a named SQL Server connection. SQL Server signals use their own named connections and timeouts in **Signals and connections → Connections**. Existing configurations and imports containing the former server and database fields remain compatible; those fields are discarded when saved or exported.

For a named SQL Server connection using Windows authentication, leave the username and password blank to use the API service account, or enter Windows credentials to impersonate that account for SQL operations. Impersonation uses an interactive Windows logon, so the account must be permitted to log on to the API host and must have access to the SQL Server and database. The password is protected with Windows DPAPI under the API service account. Remote browser users are not automatically impersonated.
Administration displays the operating-system account running the API process. For remote visitors this is the host or service account, not the browser user's identity, and it does not indicate an authenticated Administrator role.

## SQL Server certificate trust

Connections currently use `Encrypt=true` and `TrustServerCertificate=true`. Traffic is encrypted, but the SQL Server certificate's authority, hostname, and validity are not verified. No CA certificate installation is required. This weakens protection against server impersonation; use only on trusted internal/development networks. Administration displays a warning about this behavior.

For production, restore `TrustServerCertificate=false` in `sql-server.ps1` and configure certificate trust:

1. Ask your DBA or IT team for the approved root and any intermediate CA certificates that issued the SQL Server certificate. Verify their fingerprints with that team before importing them.
2. On the computer running the API, open `certlm.msc` with administrator privileges. Import the root CA into **Trusted Root Certification Authorities > Certificates** and intermediate CAs into **Intermediate Certification Authorities > Certificates**. Do not import an arbitrary SQL Server leaf certificate as a trusted root.
3. Have the DBA confirm SQL Server presents a valid, unexpired server certificate and the required intermediate chain. If it uses a self-signed certificate, replace it with an organization-approved CA-issued certificate.
4. Enter the server hostname matching the certificate's DNS names in the relevant flow check or named SQL connection; use its fully qualified domain name if necessary.
5. Test named SQL connections in **Signals and connections → Connections**. If authentication fails, confirm the connection account has access to the selected database.

Certificate installation is an API-host configuration step, not a browser setting. No certificates are imported by the application.

## Saving configuration

**Save configuration** persists Portal Admin allowlist entries, timeout, flow checks, monitoring settings, and network paths to `data\configuration.json` on the API computer. Portal Admin entries are saved independently if another settings section prevents the full configuration save; the page reports which parts were saved and the reason the remaining settings failed. Other settings are written atomically, and write failures are reported without replacing existing settings.

Existing invalid connection credentials can block a full configuration save. For example, a Windows-authenticated SQL connection with a username but no saved password must either have its password re-entered or have its username cleared to use the API service account. Portal Admin access entries can still be saved independently.

Administration loads saved settings when opened or refreshed. Edits are listed in a bar at the bottom with **Discard** (reloads the saved configuration) and **Save configuration**; the bar only appears when something changed. Editors for a signal or connection stage their changes with **Apply**. Leaving Administration with unsaved changes asks first. If the saved configuration cannot be loaded, saving is not offered, so it cannot be overwritten.

**Export settings** downloads a versioned JSON backup of all current on-screen
configuration, including staged edits, SQL/SFTP/FTP connections, file impersonations, signals, network
paths, and flow checks. The configuration must pass the same validation as Save.
Passwords and SFTP key passphrases are included only as Windows DPAPI ciphertext;
restore requires the same Windows account and machine. Keep backups private.
Private key files themselves are not included.

For a different machine, install a release with portable import support on both
machines. On the source, click **Export for another machine**, then transfer the
JSON file to the destination and use **Import settings**. Portable exports omit
SQL, Windows and file impersonation passwords, FTP and SFTP passwords and key passphrases. In **Monitoring
Settings → Connections**, re-enter each credential identified after import (only
connections added because they do not exist on the destination) before
clicking **Save configuration**. Passwords are protected using the destination
service account when saved. A regular backup containing DPAPI credentials cannot
be converted on the destination; create a portable export on the source instead.

Review server names, databases, network and local paths, private key files, and
service-account permissions for the destination machine. Key files are not included
in either export, and Windows service-account authentication uses the destination
service identity when no impersonation credentials are configured. Both export
types can contain sensitive configuration, so transfer and store them securely.

**Import settings** selects an exported JSON file and, after confirmation and
validation, replaces the on-screen settings. It does not save them. This
machine's saved **SQL Server connections, SFTP servers, FTP servers, file impersonations and
Portal Admin list are kept** with their saved passwords; the file's versions of
them are ignored. Imported flow checks and signals are linked
to the local connection with the same ID, or otherwise the same name
(case-insensitive). An imported connection with no local match is added as a new
connection; enter its password if the import message lists it. Unsaved on-screen
connection edits are replaced by the saved ones.
Review the imported settings and click **Save configuration** to persist, or
**Cancel** to restore the saved configuration. Invalid files or credentials that
cannot be decrypted are rejected without changing settings.

Each network path has **Display Name**, **Network Path**, **Monitoring**, and **SignalType**. The three text fields allow up to 200 characters. Monitoring is a checkbox: only enabled paths appear in Folder monitoring. SignalType is retained as configuration metadata; folder monitoring does not depend on it. Existing paths without these fields default to Monitoring enabled and SignalType `SFCCOM`; saving persists those defaults. New paths use the same defaults.

Settings survive API restarts. The API account must have write access to the configuration folder. Set `SIGNAL_CONFIG_PATH` to an absolute file path to use another location. Runtime configuration is excluded from version control. Save does not implicitly test connections.

## Signals and connections

In **Connections**, add a **File-based Impersonation** with a name, Windows user
(for example `DOMAIN\user` or `user@domain`), password and description. Enter a
shared folder in the editor and click **Test** to verify Windows logon and folder
listing; the test path is not saved. Save the editor and then **Save configuration**.
The password is protected with Windows DPAPI for the API service account.

In a file-based signal, enable **Use file-based impersonation** and select that
entry to access all its paths as that Windows identity, including scanning,
format checks, searching and opening files. Leave it unchecked to retain the
API service account's existing behavior. The account must be allowed interactive
logon on the API host and have share and filesystem permissions. Test every
configured path separately when permissions differ. A referenced impersonation
cannot be deleted until its signals stop using it. File impersonation applies
only to file-based signals, not folder monitoring or flow checks.
Impersonated access starts a Windows helper for each directory listing and file
read; checks that parse or search many files can therefore take significantly
longer than checks using the service account.

**Signals and connections** lets administrators add, edit, enable, and delete
file-based signal definitions. Each definition includes a unique signal code,
tile settings, file pattern and format, paths and their roles, and monitoring
rules. The code and file name pattern are required. Tile group options are ERP,
Customer, and Internal; directions are Inbound and Outbound; formats are XML,
JSON, CSV, HTML, and TXT.

Each signal and connection table has its own search box (matching names, codes,
descriptions, servers, and paths; all words must match). Tables with more than
10 rows are paged, with 10, 25, or 50 rows per page. Signal tables can also be
filtered by group, direction, and enabled state, and keep the Signal and Edit
columns in view when scrolled sideways.

Record node/path and key field settings are no longer shown in the editor;
previously saved values are preserved.

Auto-refresh and expected frequency accept whole minutes from 0 to 60; maximum
WIP time and overdue time accept whole minutes from 0 to 1440. Failure rules
can specify an Error path, a file staying in WIP too long, a parse error, or
any of those conditions.

Saving or deleting a signal in its editor stages the change. Use the main
**Save configuration** button to persist it, or **Cancel** to reload saved
settings. The **SQL Server signals** tab manages definitions containing a signal
code, tile settings, a named SQL Server connection, SQL query, and
monitoring timing rules. Previously saved key columns remain visible in the list
and are preserved, but are no longer editable. The connection is referenced by its
stable ID, so renaming it preserves the association. Remove or reassign all
signals using a connection before deleting it. Existing stored procedure
settings are converted to `EXEC` queries on read and persisted on the next save.
The SQL signal editor's **Save** and **Run Query** check direct SQL statements for writes to
physical tables; writes to table variables and temporary tables are allowed.
Existing queries remain usable until edited, but the editor requires a query
to pass this check before saving it. The check cannot inspect stored procedures
or dynamic SQL, and is not a security boundary: use SQL Server permissions to
restrict physical-table writes.
**Run Query** (beside **Generate Sample Script**) immediately executes the
editor's current, unsaved query against the selected connection (including
unsaved connection edits) and shows every result table in a popup, together with
the tile status that the first table would produce or a warning if it lacks a
valid `Status`/`ErrorMessage` row. Placeholders use the editor's timing values
and the last 24 hours for `{LastUTCTimeStamp}`. The query really runs, so any
side effects happen. It requires Portal Admin access.
**Generate Sample Script** fills the SQL Query with a self-contained, read-only
SQL Server example showing the placeholders, required status result, and a
second result table. It confirms before replacing a non-empty query. The example
uses synthetic data; adapt its SQL and monitoring rules before using it for a
real signal. Save in the editor, then **Save configuration**, to persist it.

The **Connections** tab manages named SQL Server connections, SFTP and FTP
servers. Adding connections supports internal HTTP deployments where the browser's
`crypto.randomUUID()` API is unavailable, using `crypto.getRandomValues()` instead.
SQL authentication supports the API service account or a SQL account;
SFTP supports password or private-key-file authentication. Passwords and key
passphrases are encrypted with Windows DPAPI for the API service account in the
server-side configuration file and are never returned to the browser. Keep the
API service identity unchanged so saved credentials remain decryptable. The
SFTP **Test** action checks host
reachability only; it does not authenticate or verify the SSH host key.

The **SFTP signals** tab manages signals with the same settings, paths, roles and
monitoring rules as file-based signals. Instead of the file-based impersonation
checkbox, each SFTP signal selects one of the SFTP servers from the **Connections**
tab, and all of its paths are read from that server (for example `/outbound/wip`).
The server is referenced by its stable ID, so renaming it keeps the association; an
SFTP server used by an SFTP signal cannot be deleted. Each check opens one SSH session
(at most four at once), authenticates with the saved password or private key file
and passphrase, and closes it afterwards. SFTP reports no creation time, so arrival
and WIP times use each file's modified time. The SSH host key is accepted without
pinning.

The **FTP configurations** section and **FTP signals** tab work like SFTP, using
password authentication and port 21 by default. Standard FTP sends credentials and
file contents unencrypted; use it only on a trusted network and prefer SFTP when
available. FTPS is not supported. The Test action checks host reachability only.
Each check opens one FTP session (at most four at once) and closes it afterwards.
FTP arrival and WIP times use server modification times, obtained using MLSD or
MDTM; a server without either cannot provide reliable timestamps and its paths
are reported as unreadable. The API host must be able to reach passive data ports.

The Display tab remains a placeholder.

## Monitoring dashboard

**Monitoring** opens by default and is also available in the workspace sidebar. Enabled
file-based, SFTP, FTP and SQL Server signals appear grouped and ordered by their saved settings. FTP and SFTP
tiles are marked with their protocol and show the server name; opening one browses and searches its files
like a file-based signal. Tiles
load when the page opens, refresh individually, or refresh automatically at
their configured interval; zero disables automatic refresh. Refresh all also
reloads the saved signal configuration. The time selector filters the WIP file
count by file creation time and supplies the SQL query's `{LastUTCTimeStamp}`
placeholder; it does not change file health rules or the file list.

The Node process keeps an on-demand, in-memory result cache shared by browsers for SQL,
FTP, SFTP and file-based signals. A page load or automatic refresh uses a result for the
same signal and time window until its tile auto-refresh interval expires; the next request
then runs a new check. With auto-refresh set to zero, each page load checks the source.
Cached responses carry the time left in `X-Cache-Expires-In-Ms`, and the browser refreshes
the tile when that time is up rather than after another full interval.
Manual tile refresh and Refresh all request fresh checks and update the cache. Concurrent
requests for the same check share it, including manual refreshes while a check is running.
Results include the original check time. Failed checks are not replaced with old successful
results. Saving configuration clears the cache; restarting Node also clears it. Cache entries
are bounded and may be evicted early, causing another source check. File viewing and content
search, Flow Checking and network folder monitoring are not covered by this cache.
No signal checks run on a schedule when browsers are not requesting them.

**Admin → Cache usage** (Portal Admins only) shows, per signal and time window: API
requests, requests served from the cache, requests that shared a running check, source
checks (with manual refreshes), errors, the current cache entry and the content file.
Choose Today, the last 7 days or the last 30 days. Only requests that reach a signal check
are counted.

**Total API requests** counts requests across the selected period.
**Current cache API requests** counts the requests answered by the current cache entry. It restarts
with each new source check (including a manual refresh), shows 0 once the entry expires, and
shows **Caching disabled** for signals whose auto-refresh is 0. Its small line chart follows
the chosen period (by hour for Today, otherwise by day); select it for requests over time,
usage by hour and usage by weekday, in server local time. The detail dialog includes summary
cards, cache status and timestamps, labelled axes and request counts on hovering over chart points.
Requests counted before hourly
history was introduced appear in daily figures only. The page refreshes every 30 seconds
while open; viewing it never runs a source check.

Counts are kept for 30 days in `cache-usage.json` in the data folder, written
once a minute, so up to a minute of counts can be lost when the Node app stops.
**Save cache contents to the data folder** is off by default. When on, each completed
source check writes `cache-content\<type>-<code>-<hash>-<hours>h.json` in the background,
replacing the previous file for that signal and window. It holds the check times, the
inputs (SQL query as run, or paths, pattern and window start) and the returned result, and
never connection credentials. Treat these files as sensitive. Files older than 30 days are
removed. Admin → Files can open them up to 2 MB each.

Red, amber and grey tiles are Failed, Overdue and Unknown. OK tiles are white with a green
lamp, so problems stand out; every status also has its own symbol. The saved tile colour is
kept in the configuration but no longer shown.

To save space, tiles do not show the signal description. Hold the mouse pointer over a tile to
see it, with the full problem message and last check time. Find signal still searches descriptions.

A SQL message made only of name and number pairs, such as `NACK: 1 Completed: 54`, is shown as
rows on the tile. When a message ends with an age in hours (`... since 621 hours ago`), the age
is shown in large type as days. Other messages are shown as written. When all SQL signals of a
group use one server and database, the group heading names it instead of every tile.

### Monitoring layouts and pages

**Problems first** (default), **By category** and **Compact tiles**. The choice is remembered in
this browser. Lists that do not fit are split into pages that turn by themselves, with a progress
bar: problems stay longer than OK signals. On a wide window a page always fits without scrolling
and holds at most the number of signals chosen in Settings (30), fewer when the text would become
too small. Pages pause while someone points at a signal, types, or has a signal open.

The monitoring page reserves vertical scrollbar space so tile columns stay stable near the
viewport boundary, including at enlarged browser zoom.

When a signal becomes a problem while the page is open, the pages jump to it, here and in TV mode.
It comes first and is labelled **New** for 5 minutes. Problems that already existed when the page
was opened are not labelled, nor is a known failure that was only briefly unreachable. A jump
waits while the pages are paused.

### TV mode

**TV mode** hides the menu and fills the screen. It stays on after a reload, so a TV returns to it
by itself. Move the mouse for the controls; Esc leaves. The arrow keys turn pages. Designs:

- **Auto-flip pages** (default): problems on the left, OK signals on the right, each on its own timer.
- **Problems first**: large problem cards on top, OK signals below.
- **Ticker**: problems page by page, OK signals running along the bottom.
- **By category**: every signal; one category at a time when they do not all fit.

The design, the seconds per page, the most signals per page and the ticker speed are chosen under
**Settings** and stored per browser, so each TV keeps its own.

### Theme

Light, dark or "Follow Windows" is chosen under **Settings** and applies to every page. It is
stored per browser. The current look, light and dark, is in `src/design.css`, which is loaded last;
change colours there. `src/theme-dark.css` is generated from the older rules in `src/styles.css`;
after changing colours in `styles.css`, run `npm run theme:dark` and commit both files.

Each enabled SQL Server tile uses its configured SQL query and saved connection when
a source check is required, as described above. Every exact occurrence of
`{ExpectedFrequencyInMin}` and `{OverdueWhenNothingInMin}` is replaced with the
corresponding configured whole-minute value (including zero) before execution.
For example, `SET @ExpectedFrequencyInMin = {ExpectedFrequencyInMin};` uses
the configured expected frequency. Replacement applies throughout the query,
including comments and string literals. Queries are SQL Server batches, not
scripts using `GO`.
`{LastUTCTimeStamp}` is replaced with an ISO 8601 UTC timestamp at the start of
the selected monitoring time window, recalculated for each execution. Put it
inside SQL single quotes, for example `WHERE CreateDT >= '{LastUTCTimeStamp}'`.
Selecting Last 6 hours uses the current API time minus six hours; Last hour
uses one hour. Requests without a time window default to Last 24 hours.
The first row of the first result table must contain `Status` (one of `OK`,
`Failed`, `Overdue`, or `Unknown`) and `ErrorMessage` (which may be NULL).
The returned status and message are displayed on the tile. Missing columns,
an empty table, invalid status values, and execution failures produce an
Unknown tile with an error. File and SQL signal codes may be the same.
SQL queries must be safe to run during checks: they can have side effects and run
with the connection account's permissions. The query determines how the time
window and other supplied settings affect its results and status.
Click a SQL tile to view all result tables from its latest refresh, including
empty tables and NULL values. Each result set heading includes its total record
count. Opening the dialog does not rerun the query;
an automatic refresh updates the displayed results while it is open. Query
results are sent to the browser on each refresh, so configure queries to return
only data appropriate for monitoring users.

Matching uses `*` and `?` in the configured filename pattern, case-insensitively.
Only regular files are included; symbolic links are not traversed. Configured
subfolders are searched when enabled. The API account needs access to all
configured paths and files.

The newest matching file creation time across all configured paths is used as
the last arrival. This is a snapshot, not an arrival history: moved or removed
files can change the result, and creation times depend on the filesystem. Failed
status and its failure messages follow the selected **Failed when** rule: a
matching file in an Error path, a file older than the maximum WIP time, a parse
error, or any of these. Expected frequency is stored but does not independently
change the status; the separate overdue interval controls Overdue status.
WIP and overdue messages include their configured thresholds in minutes.
JSON, XML, CSV and HTML are checked for syntax; TXT
has no syntax validation. HTML is checked as a complete HTML document. Zero
disables each timing rule. If no file arrived within the overdue interval, the
tile is Overdue unless a failure or an unavailable check takes precedence.
Inaccessible paths and read errors are reported as Unknown unless a failure
has already been established. A WIP / Active path is required for a reliable
count and WIP age check.

Click a tile to see the configured paths and matching files, search filenames
and contents, and open a separate file preview. Closing the preview returns to
the file list and preserves the search. Content search and format validation read
whole files and can be resource-intensive on large files or large folders.
File contents are interpreted as UTF-8. File listings are not filtered by the
dashboard's time selector.

## Flow Checking configuration

Each Admin card starts collapsed and has a chevron button to expand or collapse its contents.
Cards start expanded; collapsing them preserves edits and does not affect Save.

Administration's **Flow Checking** card groups checks into **flow types**, each
with a name and description. Use **Add flow type**, then **Add flow check** inside
that type. Each flow type has a chevron to collapse or expand its settings and
checks independently without discarding edits. Adding a check expands its flow
type. Existing ungrouped checks belong to **unit flow type** (description:
**Unit flow checks**). Save configuration applies type and check edits; export
and import include the grouping. Remove a type's checks before removing the type.
In the Flow Checking workspace, choose a **Flow type** before searching: only
enabled checks in that type execute. Changing the type clears previous results.

Each flow type supports multiple entries with Add and
Remove controls. Each entry stores **Flow Checking Name**, **Server Name**, and
**DB Name** (required, up to 200 characters each), plus a required multiline
**SQL Query** with no field-level length limit. Queries are saved as Unicode
strings and are never executed by this configuration feature. The complete
configuration request is limited to 10 MiB.

Each flow check has an **Enable** checkbox. New and existing entries are enabled
by default. Disabled entries remain saved but are omitted from workspace searches
and their result boxes; enable them again and save to include them. If none are
enabled, the search reports that there are no enabled flow checks.

Below SQL Query, **check file exists in path** is unchecked by default. Checking
it shows a required network path textbox (up to 200 characters); unchecking it
hides the textbox and the path is not saved. When enabled, workspace Flow
Checking reads the first column of the first returned record as a file name and
looks for that file directly inside the configured path (no subfolders). Found
is green, not found (or no records returned) is white, and an empty/invalid file
name or inaccessible path is red with the error message. File access uses the
API service account unless **use file-based impersonation to access the path**
is ticked. That checkbox appears with the network path; ticking it shows a
**File-based impersonation** list taken from **Signals and connections → Connections →
File-based Impersonation**, and the file check then runs as the selected Windows
account. Save requires an existing impersonation to be selected, and an
impersonation used by a flow check cannot be deleted. The selection is saved only
while **check file exists in path** is ticked.

**Save configuration** persists flow checks with the other settings; **Discard**
restores saved entries. Existing configurations start with no flow checks.

Drag a flow check's `::` handle onto another entry to change its sequence.
Alternatively, focus the handle and use the Up/Down arrow keys. Save to persist
the new order; Discard restores it. Workspace result boxes follow this saved
sequence.

Select **Flow Checking** in the workspace sidebar and enter a Unit / Package
**Serial Number**, then click **Search** (or press Enter). Each configured check
runs on its own server/database using the API Windows account and the saved
connection timeout (30 seconds if absent). Boxes are green when any result set
returns a record, white when none do, and red with an error message on failure.
Up to five checks run concurrently per search; results remain in configured
order and one failure does not stop the others. Queries must not rely on
execution order or each other's side effects.
Boxes show `Records found in` or `No records found in` followed by the first
identifiable table in a SQL `FROM` clause for SQL-only checks. The displayed name
may be a CTE or temporary table as written in the query; when a table cannot be
identified, the message says `the SQL query`. For file checks, boxes show the
full file path, including the filename returned by SQL. If the SQL query returns
no records, no filename is available, so the white box shows the configured folder.
For SQL-only checks, select a green box to view the returned columns and rows
in a dialog, including multiple result sets. NULL values are shown as `NULL`;
binary values are base64 encoded. The results are from the original search,
not a second execution. For file checks, a green box instead shows
`Records found in` followed by the matched file path and cannot open a SQL grid.
In the SQL results, double-click a non-NULL value in a column ending in `ID`
(other than `ID` itself) to open the corresponding record in a second dialog.
Keyboard users can focus that value and press Enter. `SignalXMLID` maps to
`fbitSignalXML`. For other columns, the lookup tries `ff`, `lu`, `fbit`, then
`fs` prefixes whenever the preceding query fails; for `PartID` these are
`ffPart`, `luPart`, `fbitPart`, and `fsPart`. A successful query with no matching
rows does not trigger a fallback. If all attempts fail, the errors are displayed.
The related table is queried on the same server and database as the flow check, using a parameterized
ID and the API account. Only values from the original result can be queried;
the link expires after 30 minutes or when the configuration changes. Repeat
the search if it expires. The same drill-down is available in each related
record popup, and closing a popup returns to its parent. Missing records and
database errors are displayed.
Result cards start in a connected, alternating three-card and two-card flow,
following the saved sequence from left to right and then back to the left.
Drag a card's `::`
handle to move it freely, or focus the handle and use arrow keys. Connectors
follow the cards; moving cards does not change the Admin sequence. Positions
reset on a new search or when leaving the view.

Write queries using an **unquoted `@sn` parameter**, for example
`SELECT * FROM Units WHERE SerialNumber = @sn`. The serial number is bound as a
Unicode SQL parameter, never substituted into query text. Saving in Admin still
does not execute queries.

Each flow check has a **Run Query** button below SQL Query. It opens a popup
where you enter a Serial Number and run the current query, including unsaved
changes, against the selected connection. Every result table is shown; for a
check with **check file exists in path**, the popup also shows the file name the
query returned (the file itself is not looked for). It requires Portal Admin
access.

**Run Query** and **Save configuration** reject queries that insert, update,
delete, merge or truncate physical tables, as for SQL Server signals; table
variables and temporary tables are allowed. Saved queries are only rechecked
once edited. The check cannot inspect stored procedures or dynamic SQL and is not
a security boundary. Use trusted read-only queries and grant the API account
only the required SELECT permissions; configured SQL executes with that account's
permissions. SQL-only query results are sent to the browser running the search;
avoid returning sensitive columns that users should not see. The SQL operation
has a 64 MiB output limit; exceeding it reports an error for that check.

Each flow check has a **Generate Sample SQL Query** button above SQL Query. It
fills the query with a commented T-SQL example (example `ff…` table names to
replace) that explains the `@sn` parameter, card status, how result sets and
values are displayed, drill-down column naming, and things to take note of. The
sample follows the **check file exists in path** setting: with it ticked, the
sample returns a single file name in the first column. Replacing a non-empty
query asks for confirmation first; the sample is kept only after **Save
configuration**.

## Folder monitoring

Each path also has a non-negative integer **Threshold**, defaulting to **100** for existing and new paths. The Files cell turns red only when its count is strictly greater than that path's threshold. Folder monitoring lists counts in descending order, with inaccessible folders last.

The **Folder monitoring** workspace page lists each saved network path with Monitoring enabled, the number of regular files directly in that folder, and the earliest file creation time. Subfolders and symbolic links are not counted. Times are displayed in the browser's local time zone. Empty folders show **No files**; inaccessible folders or file metadata errors are reported without presenting a partial count.

Monitoring runs when the page opens, when the browser tab regains focus, on **Refresh**, and 60 seconds after each completed check. It uses the API process account's access to the configured paths, not the browser user's credentials. The API computer must be able to reach each share and its account must have permission to list files and read their metadata.

Run `node --test src\navigation.test.mjs server.test.mjs` for navigation and connection regression tests and `npm run build` for the production build.

Run `npm run test:e2e` for a real Chrome test that saves settings through Administration, verifies the configuration file, reloads the page, restarts the API, and reopens Admin in a new tab. This test uses an isolated temporary configuration file and does not change your saved settings. Google Chrome must be installed.
