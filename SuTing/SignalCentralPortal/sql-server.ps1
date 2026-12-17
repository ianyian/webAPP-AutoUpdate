$ErrorActionPreference = 'Stop'
$connection = $null
$command = $null
$reader = $null
. (Join-Path $PSScriptRoot 'sql-resultsets.ps1')

try {
    [Console]::InputEncoding = [System.Text.Encoding]::UTF8
    [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
    $configuration = [Console]::In.ReadToEnd() | ConvertFrom-Json
    if ($configuration.operation -notin @('test', 'monitoring-query', 'flow', 'drilldown')) {
        throw 'Unsupported SQL Server operation.'
    }
    $builder = New-Object System.Data.SqlClient.SqlConnectionStringBuilder
    $builder['Data Source'] = $configuration.server
    $builder['Initial Catalog'] = $configuration.database
    if ($configuration.authentication -eq 'SQL account') {
        $builder['Integrated Security'] = $false
        $builder['User ID'] = $configuration.username
        $builder['Password'] = $configuration.password
    } else {
        $builder['Integrated Security'] = $true
    }
    $builder['Encrypt'] = $true
    $builder['TrustServerCertificate'] = $true
    $builder['Connect Timeout'] = $configuration.timeout
    $builder['Pooling'] = $false

    $connection = New-Object System.Data.SqlClient.SqlConnection $builder.ConnectionString
    $connection.Open()
    $command = $connection.CreateCommand()
    $command.CommandTimeout = $configuration.timeout
    if ($configuration.operation -eq 'monitoring-query') {
        $command.CommandType = [System.Data.CommandType]::Text
        $command.CommandText = $configuration.query
        $reader = $command.ExecuteReader()
        $resultSets = Read-SqlResultSets $reader
        [ordered]@{ resultSets = $resultSets } | ConvertTo-Json -Depth 6 -Compress
    } elseif ($configuration.operation -in @('flow', 'drilldown')) {
        if ($configuration.operation -eq 'flow') {
            $command.CommandText = $configuration.query
            $null = $command.Parameters.Add('@sn', [System.Data.SqlDbType]::NVarChar, -1)
            $command.Parameters['@sn'].Value = $configuration.serialNumber
            $includeRows = $configuration.includeRows
        } else {
            if ($configuration.table -isnot [string] -or $configuration.table.Length -eq 0 -or $configuration.table.Length -gt 128) {
                throw 'Invalid drill-down table name.'
            }
            $quotedTable = '[' + $configuration.table.Replace(']', ']]') + ']'
            $command.CommandText = "SELECT * FROM $quotedTable WHERE id = @id"
            $null = $command.Parameters.Add('@id', [System.Data.SqlDbType]::NVarChar, -1)
            $command.Parameters['@id'].Value = $configuration.value
            $includeRows = $true
        }
        $reader = $command.ExecuteReader()
        $hasRecords = $false
        $firstValue = $null
        $resultSets = New-Object System.Collections.ArrayList
        do {
            if ($reader.FieldCount -gt 0) {
                $columns = New-Object System.Collections.ArrayList
                $rows = New-Object System.Collections.ArrayList
                if ($includeRows) {
                    for ($i = 0; $i -lt $reader.FieldCount; $i++) {
                        [void]$columns.Add($reader.GetName($i))
                    }
                }
                while ($reader.Read()) {
                    if (-not $hasRecords) {
                        $hasRecords = $true
                        if (-not $reader.IsDBNull(0)) { $firstValue = [string]$reader.GetValue(0) }
                    }
                    if (-not $includeRows) { break }
                    $cells = New-Object System.Collections.ArrayList
                    for ($i = 0; $i -lt $reader.FieldCount; $i++) {
                        [void]$cells.Add((Convert-SqlResultCell ($reader.GetValue($i))))
                    }
                    [void]$rows.Add($cells.ToArray())
                }
                if ($includeRows) {
                    [void]$resultSets.Add([ordered]@{ columns = $columns.ToArray(); rows = $rows.ToArray() })
                } elseif ($hasRecords) { break }
            }
        } while ($reader.NextResult())
        [ordered]@{ hasRecords = $hasRecords; firstValue = $firstValue; resultSets = $resultSets.ToArray() } | ConvertTo-Json -Depth 6 -Compress
    } else {
        $command.CommandText = 'SELECT 1'
        if ($command.ExecuteScalar() -ne 1) {
            throw 'SQL Server did not return the expected connection test result.'
        }
    }
} catch {
    [Console]::Error.WriteLine($_.Exception.Message)
    exit 1
} finally {
    if ($null -ne $reader) { $reader.Dispose() }
    if ($null -ne $command) { $command.Dispose() }
    if ($null -ne $connection) { $connection.Dispose() }
}
