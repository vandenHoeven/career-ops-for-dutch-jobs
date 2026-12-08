param(
    [string]$Repository = 'vandenHoeven/career-ops-for-dutch-jobs',
    [string]$OutputPath = (Join-Path $PSScriptRoot '../data/github-traffic.csv'),
    [string]$GitHubCli = 'gh'
)

$ErrorActionPreference = 'Stop'
$OutputPath = [System.IO.Path]::GetFullPath($OutputPath)
$history = @{}

if (Test-Path -LiteralPath $OutputPath) {
    Import-Csv -LiteralPath $OutputPath | ForEach-Object {
        $history["$($_.Date)/$($_.Metric)"] = $_
    }
}

foreach ($metric in 'clones', 'views') {
    $query = ".$metric" + '[] | [.timestamp[0:10], .count, .uniques] | @tsv'
    $rows = & $GitHubCli api "repos/$Repository/traffic/$metric" --jq $query
    if ($LASTEXITCODE -ne 0) {
        throw "GitHub could not return $metric for $Repository (exit code $LASTEXITCODE)."
    }
    foreach ($row in $rows) {
        $date, $count, $unique = $row -split "`t"
        $history["$date/$metric"] = [pscustomobject]@{
            Date = $date
            Metric = $metric
            Count = [int]$count
            Unique = [int]$unique
        }
    }
}

if ($history.Count -eq 0) {
    Write-Output "GitHub returned no daily traffic records for $Repository."
    return
}

$directory = Split-Path -Parent $OutputPath
[void][System.IO.Directory]::CreateDirectory($directory)
$tempFile = Join-Path $directory ([System.IO.Path]::GetRandomFileName())
$backupFile = "$tempFile.bak"
try {
    $history.Values | Sort-Object Date, Metric | Export-Csv -LiteralPath $tempFile -NoTypeInformation -Encoding UTF8
    if ([System.IO.File]::Exists($OutputPath)) {
        [System.IO.File]::Replace($tempFile, $OutputPath, $backupFile)
    } else {
        [System.IO.File]::Move($tempFile, $OutputPath)
    }
} finally {
    [System.IO.File]::Delete($tempFile)
    [System.IO.File]::Delete($backupFile)
}

Write-Output "Saved $($history.Count) daily traffic records to $OutputPath"
