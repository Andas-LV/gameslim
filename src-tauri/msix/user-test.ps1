# Runs inside .github/workflows/store.yml as an ordinary user: installs the package, compresses a game of a Steam library, removes the package.
param([string]$Node, [string]$Steam)
$ErrorActionPreference = 'Stop'
trap { "FAILED: $_"; exit 1 }
# The process starts with the environment of the administrator who created the user.
$env:USERPROFILE = [Environment]::GetFolderPath('UserProfile')
$env:LOCALAPPDATA = [Environment]::GetFolderPath('LocalApplicationData')
$env:APPDATA = [Environment]::GetFolderPath('ApplicationData')
$env:TEMP = $env:TMP = "$env:LOCALAPPDATA\Temp"
New-Item -ItemType Directory $env:TEMP -Force | Out-Null

$user = [Security.Principal.WindowsIdentity]::GetCurrent()
"User $($user.Name)"
if (([Security.Principal.WindowsPrincipal]$user).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw 'the test user is an administrator' }

Add-AppxPackage signed.msix
New-Item HKCU:\Software\Valve\Steam -Force | Out-Null
Set-ItemProperty HKCU:\Software\Valve\Steam SteamPath $Steam.Split(';')[0].ToLower().Replace('\', '/')

$env:SMOKE_STEAM = $Steam
$test = Start-Process $Node "tests\smoke.mjs `"$env:LOCALAPPDATA\Microsoft\WindowsApps\gameslim.exe`" shots\steam" -NoNewWindow -PassThru -RedirectStandardOutput smoke.log -RedirectStandardError smoke.err
$null = $test.Handle
$path = $null
while (-not $test.HasExited) {
  if (-not $path) { $path = (Get-Process gameslim -ErrorAction Ignore | Select-Object -First 1).Path }
  Start-Sleep -Milliseconds 300
}
Get-Content smoke.log, smoke.err
"The app ran from: $path"
if ($test.ExitCode) { throw 'the smoke test failed' }
if ($path -notlike '*\WindowsApps\fifth-page.GameSlim_*') { throw 'the app did not run from the package' }

# The privacy page promises that the settings leave together with the app.
function Get-Settings { Get-ChildItem "$env:LOCALAPPDATA\Packages", $env:APPDATA -Recurse -Filter gameslim.json -ErrorAction Ignore | ForEach-Object FullName }
$settings = Get-Settings
"Settings: $settings"
if (-not $settings) { throw 'the settings were not found' }
Get-Process gameslim -ErrorAction Ignore | Stop-Process -Force
Get-AppxPackage fifth-page.GameSlim | Remove-AppxPackage
if (Get-Settings) { throw 'the settings stayed after the app was removed' }
'The settings left together with the app'
exit 0
