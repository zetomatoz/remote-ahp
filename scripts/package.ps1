#Requires -Version 7.4
[CmdletBinding()]
param(
    [ValidateSet('osx-arm64', 'win-x64', 'linux-x64', 'linux-arm64')]
    [string]$Rid = [System.Runtime.InteropServices.RuntimeInformation]::RuntimeIdentifier,
    [switch]$Portable,
    [switch]$Broker
)

$ErrorActionPreference = 'Stop'
$hostRid = [System.Runtime.InteropServices.RuntimeInformation]::RuntimeIdentifier
if ($Rid -ne $hostRid -and !$Portable) {
    throw "NativeAOT requires a matching runner. Use -Portable to cross-publish a self-contained .NET build."
}
if ($IsWindows -and $Rid -ne 'win-x64') {
    throw 'Package Unix clients on Linux or macOS to preserve executable permissions.'
}
if ($Broker -and $Rid -eq 'linux-arm64') {
    throw 'The MSAL broker package does not ship a Linux ARM64 library.'
}

$root = Split-Path $PSScriptRoot -Parent
$name = "remote-ahp-$Rid"
if ($Portable) { $name += '-portable' }
if ($Broker) { $name += '-broker' }
$work = [System.IO.Directory]::CreateTempSubdirectory('remote-ahp-build-').FullName
$publish = Join-Path $work 'publish'
$bundle = Join-Path $work $name
$dist = Join-Path $root 'dist/platforms'
$exe = if ($Rid -eq 'win-x64') { 'remote-ahp.exe' } else { 'remote-ahp' }

try {
    $options = @('-c', 'Release', '-r', $Rid, '--self-contained', 'true', '-o', $publish,
        "-p:EnableAzureBroker=$($Broker.IsPresent)")
    if ($Portable) {
        # Keep native libraries alongside the app, avoiding runtime extraction to a VDI temp folder.
        $options += @('-p:PublishAot=false', '-p:PublishSingleFile=true', '-p:IncludeNativeLibrariesForSelfExtract=false')
    }
    dotnet publish (Join-Path $root 'src/RemoteAHP') @options
    if ($LASTEXITCODE) { throw "Publish failed for $Rid." }

    New-Item -ItemType Directory -Path $bundle | Out-Null
    Get-ChildItem -LiteralPath $publish -File |
        Where-Object { $_.Extension -notin '.pdb', '.dbg' } |
        Copy-Item -Destination $bundle
    foreach ($file in 'LICENSE', 'NOTICE') {
        Copy-Item -LiteralPath (Join-Path $root $file) -Destination $bundle
    }
    $client = Join-Path $bundle $exe
    if (!(Test-Path -LiteralPath $client -PathType Leaf)) { throw "Missing $exe." }
    if ($Rid -eq $hostRid) {
        dotnet test --project (Join-Path $root 'tests/RemoteAHP.UnitTests')
        if ($LASTEXITCODE) { throw "Unit tests failed for $Rid." }

        $originalClient = $env:REMOTE_AHP_EXE
        $originalBroker = $env:REMOTE_AHP_BROKER
        try {
            $env:REMOTE_AHP_EXE = $client
            $env:REMOTE_AHP_BROKER = if ($Broker) { '1' } else { '0' }
            dotnet test --project (Join-Path $root 'tests/RemoteAHP.IntegrationTests')
            if ($LASTEXITCODE) { throw "Integration tests failed for $Rid." }
        } finally {
            $env:REMOTE_AHP_EXE = $originalClient
            $env:REMOTE_AHP_BROKER = $originalBroker
        }
    } else {
        Write-Warning "Cross-published on $hostRid. Run the offline checks on $Rid before distributing."
    }

    New-Item -ItemType Directory -Path $dist -Force | Out-Null
    if ($Rid -eq 'win-x64') {
        $archive = "$name.zip"
        [System.IO.Compression.ZipFile]::CreateFromDirectory($bundle, (Join-Path $work $archive))
    } else {
        $archive = "$name.tar.gz"
        $tarOptions = if ($IsMacOS) {
            @('--no-mac-metadata', '--no-xattrs', '--no-acls', '--no-fflags',
                '--uid', '0', '--gid', '0', '--uname', 'root', '--gname', 'root')
        } else {
            @('--owner=0', '--group=0', '--numeric-owner')
        }
        tar -czf (Join-Path $work $archive) @tarOptions -C $work $name
        if ($LASTEXITCODE) { throw "Could not package $Rid." }
    }
    $package = Join-Path $dist $archive
    Copy-Item -LiteralPath (Join-Path $work $archive) -Destination $package -Force
    $hash = (Get-FileHash -LiteralPath $package -Algorithm SHA256).Hash.ToLowerInvariant()
    Set-Content -LiteralPath "$package.sha256" -Encoding ascii -Value "$hash  $archive"
    Write-Host "Built $package"
} finally {
    Remove-Item -LiteralPath $work -Recurse -Force
}
