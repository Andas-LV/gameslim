# Puts the built app into an unsigned package for the Microsoft Store, which signs it itself.
# The name and the publisher are the ones that Partner Center gave the app (Product identity).
param(
  [Parameter(Mandatory)] [string] $Exe,
  [Parameter(Mandatory)] [string] $Out,
  [string] $Name = 'fifth-page.GameSlim',
  [string] $Publisher = 'CN=720048DC-B17E-4000-ABD4-C8ABC82FBF3D',
  [string] $PublisherName = 'fifth-page'
)
$ErrorActionPreference = 'Stop'
$tauri = Split-Path $PSScriptRoot
$version = (Get-Content "$tauri\tauri.conf.json" -Raw | ConvertFrom-Json).version

$files = Join-Path ([IO.Path]::GetTempPath()) "gameslim-msix-$([guid]::NewGuid())"
New-Item -ItemType Directory "$files\icons" | Out-Null
Copy-Item $Exe "$files\gameslim.exe"
'StoreLogo.png', 'Square150x150Logo.png', 'Square44x44Logo.png' | ForEach-Object { Copy-Item "$tauri\icons\$_" "$files\icons" }

$manifest = [IO.File]::ReadAllText("$PSScriptRoot\AppxManifest.xml")
$values = @{ name = $Name; publisher = $Publisher; publisherName = $PublisherName; version = $version }
foreach ($key in $values.Keys) { $manifest = $manifest.Replace("{$key}", [Security.SecurityElement]::Escape($values[$key])) }
[IO.File]::WriteAllText("$files\AppxManifest.xml", $manifest)

$tool = Get-ChildItem "${env:ProgramFiles(x86)}\Windows Kits\10\bin\*\x64\makeappx.exe" | Sort-Object { [version]$_.Directory.Parent.Name } | Select-Object -Last 1
if (-not $tool) { throw 'makeappx.exe is missing: install the Windows SDK' }
& $tool.FullName pack /o /d $files /p $Out
if ($LASTEXITCODE) { throw "makeappx failed: $LASTEXITCODE" }
Remove-Item $files -Recurse
