# Starts the five Go roles using loopback addresses. PostgreSQL, RabbitMQ,
# Redis and the Next.js server are separate prerequisites.
param([string]$Binary = "$PSScriptRoot\..\.tools\cluster.exe")
$ErrorActionPreference = 'Stop'
if (!$env:DATABASE_URL -or !$env:REDIS_ADDR -or !$env:AMQP_URL) {
    throw "Set DATABASE_URL, REDIS_ADDR and AMQP_URL for local dependencies."
}
$env:LOCAL_CLUSTER = '1'
$directory = Split-Path -Parent (Resolve-Path $Binary)
$children = @()
function Start-LabRole([string]$role) {
    $env:ROLE = $role
    Start-Process -WindowStyle Hidden -FilePath $Binary -PassThru -RedirectStandardOutput "$directory\$role.log" -RedirectStandardError "$directory\$role.err.log"
}
try {
    foreach ($role in 'worker','app-01','app-02','app-03','gateway') {
        $children += Start-LabRole $role
    }
    while ($true) {
        if ($children[0].HasExited) {
            Write-Warning "Restarting the queue worker"
            $children[0] = Start-LabRole 'worker'
        }
        foreach ($child in $children) {
            if ($child.HasExited) { throw "RaceLab child exited. Inspect logs in $directory" }
        }
        Start-Sleep -Seconds 2
    }
} finally {
    foreach ($child in $children) {
        if (!$child.HasExited) { Stop-Process -InputObject $child }
    }
}
