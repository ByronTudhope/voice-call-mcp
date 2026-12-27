param(
    [Parameter(Mandatory=$true)][string] $Version,
    [Parameter(Mandatory=$true)][string] $Arch,
    [Parameter(Mandatory=$true)][string] $OutputDir
)

$ErrorActionPreference = 'Stop'
$temporary = $null
$importedThumbprints = @()

try {
    if ($env:VOICE_REQUIRE_SIGNING -eq '1') {
        if (!$env:RUNNER_TEMP -or !$env:VOICE_RELEASE_KEY -or !$env:WINDOWS_SIGNING_PFX -or !$env:WINDOWS_SIGNING_PASSWORD) {
            throw 'Configure the release public key and Windows code-signing identity.'
        }
        $temporary = Join-Path $env:RUNNER_TEMP ("voice-signing-" + [Guid]::NewGuid() + ".pfx")
        [IO.File]::WriteAllBytes($temporary, [Convert]::FromBase64String($env:WINDOWS_SIGNING_PFX))
        $password = ConvertTo-SecureString $env:WINDOWS_SIGNING_PASSWORD -AsPlainText -Force
        $installedThumbprints = @(Get-ChildItem Cert:\CurrentUser\My | ForEach-Object Thumbprint)
        $certificates = @(Import-PfxCertificate -FilePath $temporary -CertStoreLocation Cert:\CurrentUser\My -Password $password)
        $importedThumbprints = @($certificates | Where-Object { $_.Thumbprint -notin $installedThumbprints } | ForEach-Object Thumbprint)
        $signer = @($certificates | Where-Object { $_.HasPrivateKey })
        if ($signer.Count -ne 1) {
            throw 'The Windows identity archive must contain one code-signing private key.'
        }
        $env:WINDOWS_SIGNING_THUMBPRINT = $signer[0].Thumbprint
        Remove-Item -LiteralPath $temporary -Force
        $temporary = $null
        Remove-Item Env:WINDOWS_SIGNING_PFX, Env:WINDOWS_SIGNING_PASSWORD
    }
    pwsh -NoProfile -File manager/packaging/build-windows.ps1 -Version $Version -Arch $Arch -OutputDir $OutputDir
    if ($LASTEXITCODE -ne 0) {
        throw 'Native Windows packaging failed.'
    }
} finally {
    if ($temporary) {
        Remove-Item -LiteralPath $temporary -Force -ErrorAction SilentlyContinue
    }
    foreach ($thumbprint in $importedThumbprints) {
        Remove-Item -LiteralPath ("Cert:\CurrentUser\My\" + $thumbprint) -DeleteKey -ErrorAction SilentlyContinue
    }
}
