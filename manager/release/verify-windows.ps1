[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Package,
    [Parameter(Mandatory)][string]$Version,
    [switch]$InspectUnsigned
)

$ErrorActionPreference = 'Stop'
function Assert-Signature([string]$File) {
    $signature = Get-AuthenticodeSignature -LiteralPath $File
    if ($InspectUnsigned) {
        if ($signature.Status -ne 'NotSigned') { throw "Expected unsigned input at $File." }
        return
    }
    if ($signature.Status -ne 'Valid' -or !$signature.TimeStamperCertificate -or
        $signature.SignerCertificate.GetNameInfo('SimpleName', $false) -cne 'SignPath Foundation') {
        throw "Missing a valid, timestamped SignPath Foundation signature on $File."
    }
}

# Inspect the embedded cabinet without installing or running the returned MSI.
Assert-Signature $Package
$work = New-Item -ItemType Directory -Path (Join-Path $env:RUNNER_TEMP ("verify-" + [Guid]::NewGuid()))
try {
    $files = Join-Path $work.FullName 'files'
    & wix msi decompile $Package -x $files -o (Join-Path $work.FullName 'package.wxs')
    if ($LASTEXITCODE -ne 0) { throw 'Cannot inspect the Windows installer.' }
    foreach ($component in 'Manager','Tray') {
        $items = @(Get-ChildItem -LiteralPath $files -Recurse -File -Filter $component)
        if ($items.Count -ne 1) { throw "Expected one $component executable in the MSI." }
        $exe = Join-Path $work.FullName "$component.exe"
        Move-Item -LiteralPath $items[0].FullName -Destination $exe
        $info = (Get-Item -LiteralPath $exe).VersionInfo
        if ($info.ProductName -cne 'Voice Call MCP' -or $info.ProductVersion -cne $Version) {
            throw "Unexpected $component product name or version."
        }
        Assert-Signature $exe
    }
} finally {
    Remove-Item -LiteralPath $work.FullName -Recurse -Force
}
