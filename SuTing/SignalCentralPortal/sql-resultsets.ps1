function Convert-SqlResultCell($value) {
    if ($value -is [DBNull]) { return $null }
    if ($value -is [byte[]]) { return [Convert]::ToBase64String($value) }
    if ($value -is [DateTime] -or $value -is [DateTimeOffset]) { return $value.ToString('o', [Globalization.CultureInfo]::InvariantCulture) }
    if ($value -is [IFormattable]) { return $value.ToString($null, [Globalization.CultureInfo]::InvariantCulture) }
    return [string]$value
}

function Read-SqlResultSets($reader) {
    $resultSets = New-Object System.Collections.ArrayList
    do {
        if ($reader.FieldCount -gt 0) {
            $columns = New-Object System.Collections.ArrayList
            $rows = New-Object System.Collections.ArrayList
            for ($i = 0; $i -lt $reader.FieldCount; $i++) {
                [void]$columns.Add($reader.GetName($i))
            }
            while ($reader.Read()) {
                $cells = New-Object System.Collections.ArrayList
                for ($i = 0; $i -lt $reader.FieldCount; $i++) {
                    [void]$cells.Add((Convert-SqlResultCell ($reader.GetValue($i))))
                }
                [void]$rows.Add($cells.ToArray())
            }
            [void]$resultSets.Add([ordered]@{ columns = $columns.ToArray(); rows = $rows.ToArray() })
        }
    } while ($reader.NextResult())
    return ,$resultSets.ToArray()
}
