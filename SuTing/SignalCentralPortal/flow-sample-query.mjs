// Commented T-SQL samples for the Admin > Flow Checking "Generate Sample SQL Query" button.
// The notes describe how server.mjs / sql-server.ps1 run flow checks; keep them in sync.

const commonParameter = `   PARAMETER (the only one available)
   - @sn  nvarchar(max)  The Serial Number entered on the Flow Checking page
                         (leading/trailing spaces removed).
       Use it directly as a value:   WHERE sn.Value = @sn
       Do not DECLARE @sn, do not wrap it in quotes and do not build dynamic SQL
       with it. {Placeholders} such as {ExpectedFrequencyInMin} belong to SQL
       Server signals and are NOT replaced in flow checks.`;

const header = `/* ============================================================================
   SIGNAL CENTRAL - FLOW CHECK SAMPLE QUERY   (T-SQL / Microsoft SQL Server)
   The tables and columns below are EXAMPLES. Replace them with your own.
   ============================================================================

   HOW IT RUNS
   - Runs when a user selects this flow type and searches a Serial Number in
     Workspace > Flow Checking. Enabled checks of the flow type run in the order
     listed here; the result cards are linked by arrows in that order.
   - Runs on the SQL Server connection selected above, using that connection's
     database, account and timeout. Use "Run Query" to try it before saving.

${commonParameter}
`;

const tableSample = `${header}
   CARD STATUS ON THE FLOW CHECKING PAGE
   - Green "Records found in <table>"    : any SELECT returned at least one row.
   - White "No records found in <table>" : every SELECT returned zero rows.
       <table> is the first table after FROM in this query (comments ignored).
   - Red   "Check failed"                : SQL error or timeout; message shown.

   HOW THE RESULT IS DISPLAYED (click a green card)
   - Every SELECT that returns columns becomes its own table, in order
     ("Result set 1", "Result set 2", ...). Statements that return no columns
     (DECLARE, SET, INSERT INTO #temp, ...) are not displayed.
   - Column headers are the column names or aliases. Always alias computed
     columns; a column without a name is shown as "Column N".
   - Values are shown as text exactly as SQL Server returns them:
       datetime   -> ISO 8601, e.g. 2026-12-19T08:35:32.5370000
       numbers    -> no thousand separators, e.g. 1234.50
       bit        -> True / False      NULL -> NULL      binary -> Base64
     Format in the SELECT for a friendlier display, for example
       CONVERT(varchar(19), h.EnterTime, 120) AS EnterTime -> 2026-12-19 08:35:32
   - All rows are sent to the browser; limit them with TOP (n) and ORDER BY.

   DRILL-DOWN (double-click a cell in the result table)
   - A column whose name ends with "id" (any case, longer than 2 characters,
     e.g. UnitID, StationID) is clickable. The portal runs
         SELECT * FROM <table> WHERE id = <cell value>
     on the first table that works among ff<Name>, lu<Name>, fbit<Name>,
     fs<Name>  (UnitID -> ffUnit, luUnit, fbitUnit, fsUnit).
     SignalXmlId opens fbitSignalXml. Related records can be drilled further.
   - Name a column "...ID" only when it holds that table's id. Rename other
     columns ending in "id" (e.g. AS HistoryKey, AS IsValid) to avoid broken
     drill-downs.

   TAKE NOTE
   - Use read-only SELECT statements. Run Query and Save reject direct writes to
     physical tables (table variables and temp tables are allowed).
   - Keep it fast: filter on indexed columns and finish within the connection
     timeout. Add WITH (NOLOCK) only if reading uncommitted data is acceptable.
   - Up to five checks run at the same time. Do not rely on other checks'
     order, temp tables or side effects.
   - Every returned column is sent to the user's browser; do not return
     sensitive data. Output above 64 MiB fails the check.
   ============================================================================ */
SET NOCOUNT ON;

-- Result set 1: the serial number record
SELECT TOP (10)
    sn.Value  AS SerialNumber,
    sn.UnitID AS UnitID                       -- ends with "ID": double-click opens ffUnit
FROM dbo.ffSerialNumber AS sn                 -- first FROM table: named on the result card
WHERE sn.Value = @sn;

-- Result set 2: latest history of the unit (shown as a second table)
SELECT TOP (100)
    h.ID                                   AS HistoryKey,  -- renamed: no drill-down
    h.StationID                            AS StationID,   -- double-click opens ffStation
    CONVERT(varchar(19), h.EnterTime, 120) AS EnterTime    -- yyyy-mm-dd hh:mi:ss
FROM dbo.ffHistory AS h
JOIN dbo.ffSerialNumber AS sn ON sn.UnitID = h.UnitID
WHERE sn.Value = @sn
ORDER BY h.EnterTime DESC;
`;

const fileSample = `${header}
   MODE: "check file exists in path" is ticked for this flow check
   - Only the FIRST COLUMN of the FIRST ROW is used. It must be a plain file
     name such as ABC123.xml: no folder and no \\ / : characters.
   - The portal looks for that file directly inside the Network path below
     (subfolders are not searched) using the API service account.
   - No result table is displayed for this check.

   CARD STATUS ON THE FLOW CHECKING PAGE
   - Green "Records found in \\\\server\\share\\ABC123.xml" : the file exists.
   - White "No records found in ..." : the query returned no row (shows the
     Network path) or the file is not there (shows the full file path).
   - Red   "Check failed" : SQL error, empty/NULL file name, a file name that
     contains a path, or the Network path cannot be accessed.

   TAKE NOTE
   - Return one row; use TOP (1) with ORDER BY when several files are possible.
   - Use read-only SELECT statements and finish within the connection timeout.
   ============================================================================ */
SET NOCOUNT ON;

SELECT TOP (1)
    CONCAT(sn.Value, '.xml') AS FileName      -- first column = file name to look for
FROM dbo.ffSerialNumber AS sn
WHERE sn.Value = @sn;
`;

export function sampleFlowQuery({ checkFileExists = false } = {}) {
  return checkFileExists ? fileSample : tableSample;
}
