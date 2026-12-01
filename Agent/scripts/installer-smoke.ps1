$ErrorActionPreference = 'Stop'
$agentRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$agentVersion = (Get-Content -LiteralPath (Join-Path $agentRoot 'package.json') -Raw | ConvertFrom-Json).version
$installerPath = Join-Path $agentRoot ('dist\LeadHunt-Agent-' + $agentVersion + '-win-x64-setup.exe')
$localDataPath = [IO.Path]::GetFullPath((Join-Path $env:LOCALAPPDATA 'LeadHunt\Agent'))
$existingInstall = Get-ChildItem 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall' -ErrorAction SilentlyContinue | Get-ItemProperty | Where-Object { $_.DisplayName -like 'LeadHunt Agent*' }
if ($existingInstall -or (Test-Path -LiteralPath $localDataPath)) { throw 'BLOCKED: existing LeadHunt Agent installation/data; host smoke must not overwrite it.' }
if (-not (Test-Path -LiteralPath $installerPath)) { throw 'BLOCKED: installer missing.' }
$testRoot = Join-Path ([IO.Path]::GetTempPath()) ('leadhunt-stage8-install-' + [Guid]::NewGuid())
$installPath = Join-Path $testRoot 'app'
New-Item -ItemType Directory -Path $testRoot | Out-Null
$setup = Start-Process -FilePath $installerPath -ArgumentList @('/S',('/D=' + $installPath)) -WindowStyle Hidden -PassThru -Wait
if ($setup.ExitCode -ne 0) { throw 'Installer failed.' }
$installedExe = Join-Path $installPath 'LeadHunt Agent.exe'
if (-not (Test-Path -LiteralPath $installedExe)) { throw 'Installer did not honor the isolated test directory; inspect installed product before cleanup.' }
$agentProcess = Start-Process -FilePath $installedExe -ArgumentList @('--startup') -WindowStyle Hidden -PassThru
$deadline = [DateTime]::UtcNow.AddSeconds(15)
$startupRegistered = $false
while ([DateTime]::UtcNow -lt $deadline) {
  $startupValue = $null
  try { $startupValue = Get-ItemPropertyValue 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run' 'LeadHuntAgent' -ErrorAction Stop } catch { }
  if ($startupValue -and $startupValue.Contains($installedExe)) { $startupRegistered = $true; break }
  Start-Sleep -Milliseconds 200
}
if (-not $startupRegistered) { throw 'First startup did not register the expected executable.' }
$quitProcess = Start-Process -FilePath $installedExe -ArgumentList @('--quit-for-install') -WindowStyle Hidden -PassThru -Wait
if ($quitProcess.ExitCode -ne 0) { throw 'Graceful shutdown request failed.' }
if (-not $agentProcess.WaitForExit(35000)) { throw 'Installed Agent did not shut down safely.' }
$uninstaller = Get-ChildItem -LiteralPath $installPath -File | Where-Object { $_.Name -like 'Uninstall*.exe' } | Select-Object -First 1
if (-not $uninstaller) { throw 'Uninstaller missing.' }
$uninstall = Start-Process -FilePath $uninstaller.FullName -ArgumentList @('/S') -WindowStyle Hidden -PassThru -Wait
if ($uninstall.ExitCode -ne 0) { throw 'Uninstaller failed.' }
if (Test-Path -LiteralPath $installedExe) { throw 'Uninstaller left application executable behind.' }
if (Test-Path -LiteralPath (Join-Path $localDataPath 'device.bin')) { throw 'Uninstaller left credential behind.' }
$runValue = $null
try { $runValue = Get-ItemPropertyValue 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run' 'LeadHuntAgent' -ErrorAction Stop } catch { }
if ($runValue) { throw 'Uninstaller left startup registration behind.' }
# Delete only directories this invocation proved absent before it started.
$resolvedTemp = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\')
$resolvedTest = [IO.Path]::GetFullPath($testRoot)
if ([IO.Path]::GetDirectoryName($resolvedTest) -ne $resolvedTemp -or -not [IO.Path]::GetFileName($resolvedTest).StartsWith('leadhunt-stage8-install-')) { throw 'Unsafe temporary cleanup path.' }
if (Test-Path -LiteralPath $resolvedTest) { Remove-Item -LiteralPath $resolvedTest -Recurse -Force }
$expectedData = [IO.Path]::GetFullPath((Join-Path $env:LOCALAPPDATA 'LeadHunt\Agent'))
if ($localDataPath -ne $expectedData) { throw 'Unsafe local data cleanup path.' }
if (Test-Path -LiteralPath $localDataPath) {
  if ((Get-Item -LiteralPath $localDataPath).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Refuse data reparse point.' }
  Remove-Item -LiteralPath $localDataPath -Recurse -Force
}
@{ passed = $true; cleanMachine = $false; install = $true; uninstall = $true; startupRegistered = $startupRegistered; startupRemoved = $true; installerSha256 = (Get-FileHash -LiteralPath $installerPath -Algorithm SHA256).Hash.ToLowerInvariant() } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $agentRoot 'dist\installer-smoke.json')
Write-Output 'INSTALLER_HOST_SMOKE_PASSED (not a clean-machine gate)'
