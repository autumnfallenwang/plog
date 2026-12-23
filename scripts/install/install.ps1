# Installs plog @VERSION@ as a single program, for Windows. No Node and no administrator needed.
#
#   $env:PLOG_INSTALL_DIR   where to put it (default: %LOCALAPPDATA%\plog)
#
# With Node 22.12 or later you can also: npm i -g @autumnfallenwang/plog
& {
  $ErrorActionPreference = 'Stop'
  $ProgressPreference = 'SilentlyContinue' # Windows PowerShell downloads very slowly with it
  $version = '@VERSION@'
  $from = "https://github.com/autumnfallenwang/plog/releases/download/v$version"
  if ($env:PLOG_DOWNLOAD) { $from = $env:PLOG_DOWNLOAD }
  $dir = Join-Path $env:LOCALAPPDATA 'plog'
  if ($env:PLOG_INSTALL_DIR) { $dir = $env:PLOG_INSTALL_DIR }

  if (-not [Environment]::Is64BitOperatingSystem) {
    throw 'plog install: no program for 32-bit Windows.'
  }
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

  $file = "plog-$version-windows-x64.zip"
  $tmp = Join-Path ([IO.Path]::GetTempPath()) ("plog-" + [Guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Path $tmp | Out-Null
  try {
    Write-Host "Downloading plog $version for windows-x64 ..."
    foreach ($name in 'SHA256SUMS', $file) {
      Invoke-WebRequest -UseBasicParsing -Uri "$from/$name" -OutFile (Join-Path $tmp $name)
    }
    $want = Get-Content (Join-Path $tmp 'SHA256SUMS') |
      Where-Object { ($_ -split '\s+')[1] -eq $file } |
      ForEach-Object { ($_ -split '\s+')[0] }
    $got = (Get-FileHash -Algorithm SHA256 (Join-Path $tmp $file)).Hash
    if (-not $want -or $got -ne $want) {
      throw "plog install: $file isn't what the release says it is (wrong checksum); nothing was installed."
    }
    Expand-Archive -Path (Join-Path $tmp $file) -DestinationPath (Join-Path $tmp 'out')
    $new = Join-Path (Join-Path $tmp 'out') 'plog.exe'
    $says = & $new --version
    if ($says -ne $version) {
      throw "plog install: the program doesn't start as plog $version here; nothing was installed."
    }

    New-Item -ItemType Directory -Force -Path $dir | Out-Null
    $exe = Join-Path $dir 'plog.exe'
    # Windows keeps a running program's file: move it aside, and clean up the next time.
    $old = "$exe.old"
    if (Test-Path $old) { Remove-Item -Force $old -ErrorAction SilentlyContinue }
    if (Test-Path $exe) { Move-Item -Force $exe $old }
    Move-Item -Force $new $exe
    if (Test-Path $old) { Remove-Item -Force $old -ErrorAction SilentlyContinue }
  }
  finally {
    Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
  }
  Write-Host "Installed plog ${version}: $exe"

  # Through the registry, so entries such as %USERPROFILE%\bin stay as they are written.
  $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $true)
  $mine = @(([string]$key.GetValue('Path', '', 'DoNotExpandEnvironmentNames')) -split ';' | Where-Object { $_ })
  if ($mine -notcontains $dir) {
    $key.SetValue('Path', ((@($dir) + $mine) -join ';'), 'ExpandString')
    [Environment]::SetEnvironmentVariable('PLOG_INSTALL', $null, 'User') # tells Windows to read it again
    Write-Host "Added $dir to your PATH; open a new terminal to use it."
  }
  $key.Close()
  $env:Path = "$dir;$env:Path"
  $first = Get-Command plog -ErrorAction SilentlyContinue
  if ($first -and $first.Source -ne $exe) {
    $found = try { & $first.Source --version 2>$null | Select-Object -First 1 } catch { '' }
    $what = if ("$found" -match '^\d+\.\d+\.\d+(-[a-z]+\.\d+)?$') { "plog $found, installed another way (npm?)" }
      else { 'another program with the same name' }
    Write-Host "Careful: 'plog' runs $($first.Source): $what."
  }
  Write-Host ''
  Write-Host 'Next, in the project where your agent works: plog skill install'
}
