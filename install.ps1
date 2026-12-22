# Installs coding on Windows 10 and 11, in PowerShell:
#   irm https://raw.githubusercontent.com/aes-gcm/coding/main/install.ps1 | iex
# It goes into %LOCALAPPDATA%\Programs\coding, for this user only. No administrator rights are needed.
# Node.js 22.19 or newer is used when it is there; otherwise one is downloaded from nodejs.org, for coding alone.
& {
  $ErrorActionPreference = 'Stop'
  $ProgressPreference = 'SilentlyContinue'
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
  $base = if ($env:CODING_INSTALL_BASE) { $env:CODING_INSTALL_BASE } else { 'https://github.com/aes-gcm/coding/releases' }
  $root = if ($env:CODING_INSTALL_ROOT) { $env:CODING_INSTALL_ROOT } else { Join-Path $env:LOCALAPPDATA 'Programs\coding' }
  $tmp = Join-Path ([IO.Path]::GetTempPath()) ('coding-' + [Guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Path $tmp | Out-Null
  try {
    $enough = {
      param($n)
      if (-not $n -or -not (Test-Path -LiteralPath $n)) { return $false }
      $v = (& $n --version) -replace '^v', ''
      try { return [Version]$v -ge [Version]'22.19.0' } catch { return $false }
    }
    $found = Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    $node = if ($found) { $found.Source } else { $null }
    if (-not (& $enough $node)) { $node = Join-Path $root 'node\node.exe' }
    if (-not (& $enough $node)) {
      $arch = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64' -or $env:PROCESSOR_ARCHITEW6432 -eq 'ARM64') { 'arm64' } else { 'x64' }
      $dist = 'https://nodejs.org/dist/latest-v24.x'
      Write-Host 'Downloading Node.js...'
      $sums = (Invoke-WebRequest -UseBasicParsing "$dist/SHASUMS256.txt").Content
      if ($sums -is [byte[]]) { $sums = [Text.Encoding]::UTF8.GetString($sums) }
      if ($sums -notmatch "(?m)^([0-9a-f]{64})  (node-v[0-9.]+-win-$arch\.zip)\s*$") { throw "nodejs.org has no Node.js for $arch. Install it first: https://nodejs.org" }
      $hash = $Matches[1]; $file = $Matches[2]
      $zip = Join-Path $tmp $file
      Invoke-WebRequest -UseBasicParsing "$dist/$file" -OutFile $zip
      if ((Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash -ne $hash) { throw 'The download of Node.js is damaged. Try again.' }
      Expand-Archive -LiteralPath $zip -DestinationPath $tmp
      New-Item -ItemType Directory -Force -Path $root | Out-Null
      $to = Join-Path $root 'node'
      if (Test-Path -LiteralPath $to) { Remove-Item -LiteralPath $to -Recurse -Force }
      Move-Item -LiteralPath (Join-Path $tmp ($file -replace '\.zip$', '')) -Destination $to
      $node = Join-Path $to 'node.exe'
    }

    $installer = Join-Path $tmp 'install.mjs'
    Invoke-WebRequest -UseBasicParsing "$base/latest/download/install.mjs" -OutFile $installer
    $env:CODING_NODE = $node
    & $node $installer
    if ($LASTEXITCODE -ne 0) { throw 'coding was not installed.' }

    # First, so that it wins over an older way to install it. Read and written as it is stored, with its %variables%.
    $bin = Join-Path $root 'bin'
    $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $true)
    $path = [string]$key.GetValue('Path', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
    $rest = @($path -split ';' | Where-Object { $_ -and $_.TrimEnd('\') -ne $bin })
    if (($path -split ';')[0] -ne $bin -and -not $env:CODING_INSTALL_ROOT) {
      $key.SetValue('Path', ((@($bin) + $rest) -join ';'), [Microsoft.Win32.RegistryValueKind]::ExpandString)
      # Tells open programs that the environment has changed, so that new terminals have it.
      [Environment]::SetEnvironmentVariable('CODING_INSTALLED', $null, 'User')
    }
    $key.Close()
    if (($env:Path -split ';')[0] -ne $bin) { $env:Path = "$bin;$env:Path" }

    $git = (Get-Command git.exe -ErrorAction SilentlyContinue) -or (Test-Path (Join-Path $env:ProgramFiles 'Git\bin\bash.exe')) -or (Test-Path (Join-Path $env:LOCALAPPDATA 'Programs\Git\bin\bash.exe'))
    if (-not $git) { Write-Host "`nThe agent runs its commands in Git Bash, which is not here yet. Install it with:  winget install Git.Git" }
  }
  catch {
    Write-Host "`n$($_.Exception.Message)" -ForegroundColor Red
  }
  finally {
    $env:CODING_NODE = $null
    Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue
  }
}
