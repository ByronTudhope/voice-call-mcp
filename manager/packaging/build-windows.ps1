[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Version,
    [Parameter(Mandatory)][ValidateSet('amd64','arm64')][string]$Arch,
    [Parameter(Mandatory)][string]$OutputDir,
    [switch]$StageForSignPath
)

$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT') { throw 'Run the Windows package build on Windows.' }
if ($Version -notmatch '^(\d+)\.(\d+)\.(\d+)(?:-(beta|dev)\.(\d+))?$') { throw 'Use a plain release version.' }
$major = [int]$Matches[1]; $minor = [int]$Matches[2]; $patch = [int]$Matches[3]
$phase = 99
if ($Matches[4] -eq 'dev') {
    if ([int]$Matches[5] -lt 1 -or [int]$Matches[5] -gt 29) { throw 'MSI development builds support sequence numbers 1 to 29.' }
    $phase = [int]$Matches[5]
} elseif ($Matches[4] -eq 'beta') {
    if ([int]$Matches[5] -lt 1 -or [int]$Matches[5] -gt 59) { throw 'MSI beta builds support sequence numbers 1 to 59.' }
    $phase = 29 + [int]$Matches[5]
}
$build = 100 * $patch + $phase
if ($major -gt 255 -or $minor -gt 255 -or $build -gt 65535) { throw 'This release exceeds the Windows Installer version range.' }
$msiVersion = "$major.$minor.$build"
$windowsArch = if ($Arch -eq 'amd64') { 'x64' } else { 'arm64' }
$releaseKey = $env:VOICE_RELEASE_KEY
$thumbprint = $env:WINDOWS_SIGNING_THUMBPRINT
if ($StageForSignPath -and (!$releaseKey -or $thumbprint)) {
    throw 'SignPath staging requires a release verification key and an unsigned input.'
}
if ($env:VOICE_REQUIRE_SIGNING -eq '1' -and (!$releaseKey -or (!$thumbprint -and !$StageForSignPath))) {
    throw 'A Windows release requires a signing certificate and the release verification key.'
}

function Invoke-Tool($Program, $Arguments) {
    & $Program @Arguments
    if ($LASTEXITCODE -ne 0) { throw "Build command failed ($LASTEXITCODE): $Program" }
}

function Find-SdkTool($Name) {
    $onPath = Get-Command $Name -ErrorAction SilentlyContinue
    if ($onPath) { return $onPath.Source }
    $kits = Join-Path ${env:ProgramFiles(x86)} 'Windows Kits\10\bin'
    $found = Get-ChildItem $kits -Filter $Name -Recurse -File |
        Where-Object { $_.Directory.Name -eq 'x64' } | Sort-Object FullName -Descending | Select-Object -First 1
    if (!$found) { throw "Install $Name from the Windows SDK." }
    return $found.FullName
}

function Sign-File($Target) {
    if (!$thumbprint) { return }
    $timestamp = if ($env:WINDOWS_TIMESTAMP_URL) { $env:WINDOWS_TIMESTAMP_URL } else { 'https://timestamp.digicert.com' }
    Invoke-Tool $signTool @('sign', '/sha1', $thumbprint, '/fd', 'SHA256', '/td', 'SHA256', '/tr', $timestamp, $Target)
    Invoke-Tool $signTool @('verify', '/pa', $Target)
}

$managerRoot = Split-Path -Parent $PSScriptRoot
$out = (New-Item -ItemType Directory -Path $OutputDir -Force).FullName
$packageName = "voice-call-manager_${Version}_windows_${Arch}.msi"
$destination = Join-Path $out $packageName
if (Test-Path -LiteralPath $destination) { throw 'Choose an output directory without this package.' }
$temp = Join-Path ([IO.Path]::GetTempPath()) ("voice-call-windows-" + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $temp | Out-Null
$original = @{CGO_ENABLED=$env:CGO_ENABLED;GOOS=$env:GOOS;GOARCH=$env:GOARCH}
try {
    $env:CGO_ENABLED = '0'; $env:GOOS = 'windows'; $env:GOARCH = $Arch
    $managerExe = Join-Path $temp 'voice-call-manager.exe'
    $trayExe = Join-Path $temp 'VoiceCallMCP.exe'
    $stagedMSI = Join-Path $temp $packageName
    # Both executables carry the product and release version checked by SignPath.
    $rc = Join-Path $temp 'manager.rc'
    $res = Join-Path $temp 'manager.res'
    $object = Join-Path $temp 'manager.syso'
    $resourcePath = Join-Path $managerRoot "version_windows_$Arch.syso"
    @"
1 VERSIONINFO
FILEVERSION $major,$minor,$build,0
PRODUCTVERSION $major,$minor,$build,0
FILETYPE 1
BEGIN
  BLOCK "StringFileInfo"
  BEGIN
    BLOCK "040904b0"
    BEGIN
      VALUE "CompanyName", "Voice Call MCP\0"
      VALUE "FileDescription", "Voice Call MCP Manager\0"
      VALUE "FileVersion", "$msiVersion.0\0"
      VALUE "OriginalFilename", "voice-call-manager.exe\0"
      VALUE "ProductName", "Voice Call MCP\0"
      VALUE "ProductVersion", "$Version\0"
    END
  END
  BLOCK "VarFileInfo"
  BEGIN
    VALUE "Translation", 0x0409, 1200
  END
END
"@ | Set-Content -LiteralPath $rc -Encoding ASCII
    Invoke-Tool (Find-SdkTool 'rc.exe') @('/nologo', '/fo', $res, $rc)
    $vswhere = Join-Path ${env:ProgramFiles(x86)} 'Microsoft Visual Studio\Installer\vswhere.exe'
    $cvtres = & $vswhere -latest -products '*' -find 'VC\Tools\MSVC\*\bin\Hostx64\x64\cvtres.exe' |
        Sort-Object -Descending | Select-Object -First 1
    if (!$cvtres) { throw 'Install Visual Studio C++ Build Tools for Windows resources.' }
    Invoke-Tool $cvtres @('/nologo', "/machine:$windowsArch", "/out:$object", $res)
    Push-Location $managerRoot
    try {
        # Go's linker reads native objects directly, outside the build overlay.
        [IO.File]::Copy($object, $resourcePath, $false)
        try { Invoke-Tool 'go' @('build', '-trimpath', "-ldflags=-X main.releaseKey=$releaseKey -X main.managerVersion=$Version", '-o', $managerExe, '.') }
        finally { Remove-Item -LiteralPath $resourcePath -Force }
    }
    finally { Pop-Location }

    $compiler = Join-Path $env:SystemRoot 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
    $native = Join-Path $managerRoot 'native\windows'
    $metadata = Join-Path $temp 'AssemblyInfo.cs'
    @"
using System.Reflection;
[assembly: AssemblyProduct("Voice Call MCP")]
[assembly: AssemblyCompany("Voice Call MCP")]
[assembly: AssemblyTitle("Voice Call MCP")]
[assembly: AssemblyFileVersion("$msiVersion.0")]
[assembly: AssemblyInformationalVersion("$Version")]
"@ | Set-Content -LiteralPath $metadata -Encoding ASCII
    Invoke-Tool $compiler @('/nologo', '/utf8output', '/target:winexe', '/platform:anycpu', '/optimize+',
        '/reference:System.Windows.Forms.dll', '/reference:System.Drawing.dll', '/reference:System.Web.Extensions.dll',
        "/out:$trayExe", $metadata, (Join-Path $native 'Manager.cs'), (Join-Path $native 'Tray.cs'))

    foreach ($exe in $managerExe, $trayExe) {
        $info = (Get-Item -LiteralPath $exe).VersionInfo
        if ($info.ProductName -cne 'Voice Call MCP' -or $info.ProductVersion -cne $Version) {
            throw "Incorrect Windows product metadata in $exe."
        }
    }
    if ($thumbprint) { $signTool = Find-SdkTool 'signtool.exe' }
    Sign-File $managerExe
    Sign-File $trayExe
    Invoke-Tool 'wix' @('build', '-arch', $windowsArch, '-d', "MsiVersion=$msiVersion", '-d', "ReleaseVersion=$Version",
        '-d', "Payload=$temp", '-o', $stagedMSI, (Join-Path $PSScriptRoot 'windows\VoiceCallMCP.wxs'))
    Sign-File $stagedMSI
    Move-Item -LiteralPath $stagedMSI -Destination $destination
    Write-Output $destination
} finally {
    foreach ($key in $original.Keys) { [Environment]::SetEnvironmentVariable($key, $original[$key], 'Process') }
    Remove-Item -Recurse -Force -LiteralPath $temp
}
