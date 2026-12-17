export const sqlSignalSample = `-- Sample SQL Server signal. This batch uses only built-in functions and
-- example values; replace the example data with your own read-only queries.
-- Do not use GO: the application executes this as a single SQL batch.
--
-- The application substitutes these placeholders before every refresh.
-- The timestamp is the UTC start of the selected Monitoring time window.
DECLARE @ExpectedFrequencyInMin int = {ExpectedFrequencyInMin};
DECLARE @OverdueWhenNothingInMin int = {OverdueWhenNothingInMin};
DECLARE @LastUTCTimeStamp datetimeoffset = '{LastUTCTimeStamp}';
DECLARE @NowUTC datetime2 = SYSUTCDATETIME();
DECLARE @LastEventUTC datetime2 = DATEADD(minute, -30, @NowUTC);

-- Result set 1: the first row MUST contain exactly one Status column and
-- one ErrorMessage column. Status must be OK, Failed, Overdue, or Unknown.
-- ErrorMessage can be NULL; its value is shown on the monitoring tile.
-- In this example zero disables the overdue check. Define your own failure
-- and timing rules; the application does not calculate them for SQL signals.
SELECT
    CASE
        WHEN @OverdueWhenNothingInMin > 0
         AND @LastEventUTC < DATEADD(minute, -@OverdueWhenNothingInMin, @NowUTC)
        THEN 'Overdue'
        ELSE 'OK'
    END AS Status,
    CASE
        WHEN @OverdueWhenNothingInMin > 0
         AND @LastEventUTC < DATEADD(minute, -@OverdueWhenNothingInMin, @NowUTC)
        THEN 'The example event is overdue.'
        ELSE NULL
    END AS ErrorMessage;

-- Result set 2: any columns and rows can be returned as details.
-- Clicking the tile shows each result set, in order, as a separate table
-- with its record count. Result set 1 is displayed too, including NULLs.
-- Additional SELECT statements create additional result sets.
-- The example event is included only when it is within the selected window.
SELECT
    'Example event' AS EventName,
    @LastEventUTC AS EventTimeUTC,
    @ExpectedFrequencyInMin AS ExpectedFrequencyInMin,
    @OverdueWhenNothingInMin AS OverdueWhenNothingInMin
WHERE @LastEventUTC >= CAST(@LastUTCTimeStamp AS datetime2);
`;
