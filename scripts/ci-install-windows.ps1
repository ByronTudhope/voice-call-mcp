# Install only into a disposable runner profile.
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or $env:RUNNER_OS -ne 'Windows') {
    throw 'This check requires a hosted Windows runner.'
}
$out = Join-Path $env:RUNNER_TEMP 'packages'
# Exercise the cross-build on the x64 runner without installing an ARM64 MSI.
& "$PSScriptRoot/../manager/packaging/build-windows.ps1" -Version '0.0.0-beta.1' -Arch arm64 -OutputDir $out
if (!(Test-Path -LiteralPath (Join-Path $out 'voice-call-manager_0.0.0-beta.1_windows_arm64.msi'))) {
    throw 'Missing ARM64 installer.'
}
$install = Join-Path $env:LOCALAPPDATA 'Programs\Voice Call MCP'
$manager = Join-Path $install 'voice-call-manager.exe'
$tray = Join-Path $install 'VoiceCallMCP.exe'
$data = Join-Path $env:APPDATA 'Voice Call MCP'
$sentinel = Join-Path $data 'installer-test'
$shortcut = Join-Path ([Environment]::GetFolderPath('Programs')) 'Voice Call MCP.lnk'
$registration = 'HKCU:\Software\VoiceCallMCP'
$startup = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
if (Test-Path -LiteralPath $install, $data, $shortcut, $registration | Where-Object { $_ }) {
    throw 'Expected a clean user profile.'
}

function Invoke-InstallerCheck([string]$Operation, [string]$Package) {
    $log = Join-Path $env:RUNNER_TEMP 'installer.log'
    $arguments = @($Operation, ('"{0}"' -f $Package), '/qn', '/norestart', '/L*v', ('"{0}"' -f $log))
    $process = Start-Process -FilePath msiexec.exe -ArgumentList $arguments -Wait -PassThru
    if ($process.ExitCode -ne 0) {
        Select-String -LiteralPath $log -Pattern 'Error [0-9]{4}|Return value 3' -Context 4,0 | Select-Object -First 5
        throw "Windows Installer $Operation failed with exit code $($process.ExitCode)."
    }
}

function Assert-InstalledManager([string]$Version) {
    $status = & $manager status --offline --json | ConvertFrom-Json
    if ($LASTEXITCODE -ne 0 -or $status.version -ne $Version -or $status.channel -ne 'development' -or $status.state -ne 'absent') {
        throw "Unexpected installed manager version or first-run state for $Version."
    }
    $record = Get-ItemProperty -LiteralPath $registration
    if ($record.ReleaseVersion -ne $Version -or $record.Tray -ne $tray -or !$record.ProductCode) {
        throw 'Missing or incorrect per-user registration.'
    }
    if (!(Test-Path -LiteralPath $tray) -or !(Test-Path -LiteralPath $shortcut)) {
        throw 'Missing tray application or Start menu shortcut.'
    }
}

foreach ($version in '0.0.0-dev.1','0.0.0-dev.2') {
    & ./manager/packaging/build-windows.ps1 -Version $version -Arch amd64 -OutputDir $out
}
$first = Join-Path $out 'voice-call-manager_0.0.0-dev.1_windows_amd64.msi'
$second = Join-Path $out 'voice-call-manager_0.0.0-dev.2_windows_amd64.msi'
& ./manager/release/verify-windows.ps1 -Package $second -Version '0.0.0-dev.2' -InspectUnsigned

Write-Host 'Installing the per-user MSI and enabling startup'
Invoke-InstallerCheck '/i' $first
Assert-InstalledManager '0.0.0-dev.1'
$enabled = & $manager startup on --json | ConvertFrom-Json
if (!$enabled.startup) { throw 'Startup registration failed.' }
Set-Content -LiteralPath $sentinel -Value 'retained'

Write-Host 'Upgrading the MSI and repairing a missing tray application'
Invoke-InstallerCheck '/i' $second
Assert-InstalledManager '0.0.0-dev.2'
Remove-Item -LiteralPath $tray
Invoke-InstallerCheck '/fa' $second
Assert-InstalledManager '0.0.0-dev.2'
if ((Get-ItemPropertyValue -LiteralPath $startup -Name VoiceCallMCP) -ne ('"{0}" --login' -f $tray)) {
    throw 'The upgrade or repair lost startup registration.'
}

Write-Host 'Uninstalling the MSI and checking registration and data retention'
Invoke-InstallerCheck '/x' $second
if (Test-Path -LiteralPath $manager, $tray, $shortcut | Where-Object { $_ }) { throw 'Installed files remain.' }
if ((Get-ItemProperty -LiteralPath $registration -ErrorAction SilentlyContinue).ProductCode -or
    (Get-ItemProperty -LiteralPath $startup -ErrorAction SilentlyContinue).VoiceCallMCP) {
    throw 'Uninstall left product or startup registration behind.'
}
if ((Get-Content -LiteralPath $sentinel) -ne 'retained') { throw 'Uninstall deleted user data.' }
