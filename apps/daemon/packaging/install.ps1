# SPDX-License-Identifier: FSL-1.1-ALv2
# Copyright 2026 ZHC Lab Scientific

function Install-BaobooCli {
  $ErrorActionPreference = 'Stop'
  $ProgressPreference = 'SilentlyContinue'

  $env:NPM_CONFIG_UPDATE_NOTIFIER = 'false'
  function Say([string]$Text) { Write-Host $Text }
  function Die([string]$Text) { throw "Baoboo install stopped: $Text" }

  $ReleaseKeys = '@@BAOBOO_RELEASE_KEYS@@'
  if (-not $ReleaseKeys -or $ReleaseKeys.StartsWith('@@')) {
    Die 'this copy of the installer carries no release key, so it cannot check what it downloads. Use the install command from the Baoboo site. Nothing was downloaded.'
  }
  $VerifyJs = @'
const c = require("crypto"), fs = require("fs");
const [file, sigf, name, keys] = process.argv.slice(1);
let ok = false;
try {
  const sha = c.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
  const msg = Buffer.from("baoboo-release-v1\n" + name + "\n" + sha + "\n");
  const sigs = fs.readFileSync(sigf, "utf8").split(/\s+/).filter((s) => /^[A-Za-z0-9+\/]{86}==$/.test(s));
  for (const k of keys.split(/\s+/).filter(Boolean)) {
    const raw = Buffer.from(k, "base64");
    if (raw.length !== 32) continue;
    const pub = c.createPublicKey({ key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), raw]), format: "der", type: "spki" });
    for (const s of sigs) { try { if (c.verify(null, msg, pub, Buffer.from(s, "base64"))) ok = true; } catch (e) {} }
  }
} catch (e) {}
process.exit(ok ? 0 : 1);
'@
  function Test-BaobooSignature([string]$File, [string]$SigFile, [string]$Name) {
    $js = Join-Path ([IO.Path]::GetTempPath()) ("baoboo-verify-" + [Guid]::NewGuid().ToString('N') + ".cjs")
    try {
      Set-Content -LiteralPath $js -Value $VerifyJs -Encoding ASCII
      & node.exe $js $File $SigFile $Name $ReleaseKeys | Out-Null
      return ($LASTEXITCODE -eq 0)
    } catch { return $false } finally { Remove-Item -LiteralPath $js -Force -ErrorAction SilentlyContinue }
  }

  $Base = '@@BAOBOO_DL_BASE@@'
  if ($env:BAOBOO_DL_BASE) { $Base = $env:BAOBOO_DL_BASE }
  $Base = $Base.TrimEnd('/')
  if (-not $Base -or $Base.StartsWith('@@')) {
    Die 'this copy of the installer does not know where to download from. Copy the whole install command from the Baoboo page and run it again.'
  }
  if ($Base -notmatch '^https?://[^\s"''`$]+$') { Die "the download address looks wrong. Copy the install command from the Baoboo page again and run it." }
  if ($Base -notmatch '^https://' -and $Base -notmatch '^http://(localhost|127\.|\[::1\])') { Die "the download address must start with https:// (an unencrypted address could be changed on the way). Nothing was downloaded." }

  try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch { }

  $Node = Get-Command node.exe -ErrorAction SilentlyContinue
  if (-not $Node) {
    Die "PowerShell couldn't find Node.js. Baoboo needs Node.js 22 or newer.`nGet it from https://nodejs.org (the LTS download, 'Windows Installer'), open a new PowerShell window, and run this installer again."
  }
  $NodeVersion = ''
  try { $NodeVersion = [string](& node.exe -p 'process.versions.node') } catch { }
  if (-not ($NodeVersion -match '^(\d+)\.')) {
    Die "Baoboo could not read the version of the Node.js on this computer. Baoboo needs Node.js 22 or newer.`nInstall Node.js from https://nodejs.org/en/download, open a new PowerShell window, and run this installer again."
  }
  $NodeMajor = [int]$Matches[1]
  if ($NodeMajor -lt 22) {
    Die "Node.js $NodeVersion is too old. Baoboo needs Node.js 22 or newer.`nInstall a current Node.js from https://nodejs.org, open a new PowerShell window, and run this installer again."
  }
  if (-not (Get-Command npm.cmd -ErrorAction SilentlyContinue)) {
    Die 'npm was not found. It comes with Node.js: reinstall Node.js from https://nodejs.org.'
  }

  $Version = $env:BAOBOO_VERSION
  if (-not $Version) {
    Say 'Looking for the newest version ...'
    try { $Latest = Invoke-WebRequest -UseBasicParsing -Uri "$Base/latest.json" }
    catch { Die "couldn't reach Baoboo to find the newest version. Check your internet, then run this installer again." }
    try { $Version = [string](($Latest.Content | ConvertFrom-Json).version) } catch { $Version = '' }
  }
  if ($Version -notmatch '^[0-9]+\.[0-9]+\.[0-9]+[0-9A-Za-z.+-]*$') { Die "'$Version' isn't a Baoboo version. To get the newest one, leave BAOBOO_VERSION unset and run this installer again." }

  $Tmp = Join-Path ([IO.Path]::GetTempPath()) ("baoboo-install-" + [Guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Path $Tmp | Out-Null
  try {
    $File = "baoboo-cli-$Version.tgz"
    $Tgz = Join-Path $Tmp $File
    Say "Downloading baoboo $Version ..."
    try { Invoke-WebRequest -UseBasicParsing -Uri "$Base/$File" -OutFile $Tgz }
    catch { Die "couldn't download Baoboo. Check your internet (and BAOBOO_VERSION, if you set it), then run this installer again." }
    $Sig = Join-Path $Tmp "$File.sig"
    try { Invoke-WebRequest -UseBasicParsing -Uri "$Base/$File.sig" -OutFile $Sig }
    catch { Die "the download came without Baoboo's signature. Nothing was installed. Run this installer again; if this keeps happening, don't install from this address." }
    if (-not (Test-BaobooSignature $Tgz $Sig $File)) { Die "the download is not signed by Baoboo. Nothing was installed. Run this installer again; if this keeps happening, don't install from this address." }
    Say 'Signature ok.'
    try { $Sum = (Invoke-WebRequest -UseBasicParsing -Uri "$Base/$File.sha256").Content }
    catch { Die "couldn't download the check code for the download. Nothing was installed. Check your internet, then run this installer again." }
    if ($Sum -is [byte[]]) { $Sum = [Text.Encoding]::ASCII.GetString($Sum) }
    $Expected = (([string]$Sum).Trim() -split '\s+')[0].ToLowerInvariant()
    $Actual = (Get-FileHash -Algorithm SHA256 -LiteralPath $Tgz).Hash.ToLowerInvariant()
    if ($Expected -notmatch '^[0-9a-f]{64}$' -or $Expected -ne $Actual) {
      Die "the download does not match its check code, so it may have changed on the way. Nothing was installed. Run this installer again; if this keeps happening, don't install from this address."
    }
    Say 'Download checked.'

    $Prefix = ''
    try { $Prefix = ([string](& npm.cmd config get prefix)).Trim() } catch { }
    if ($Prefix -and (Test-Path -LiteralPath $Prefix)) {
      $Probe = Join-Path $Prefix (".baoboo-write-test-" + [Guid]::NewGuid().ToString('N'))
      $Writable = $true
      try { [IO.File]::WriteAllText($Probe, 'x'); Remove-Item -LiteralPath $Probe -Force } catch { $Writable = $false }
      if (-not $Writable) {
        Die "npm's global folder ($Prefix) is not writable by you, and this installer never asks for administrator rights.`nUse a folder of your own:   npm.cmd config set prefix `"$env:APPDATA\npm`"`nthen run this installer again."
      }
    }
    Say 'Installing with npm ...'
    & npm.cmd install -g --no-audit --no-fund --no-update-notifier --loglevel=error $Tgz
    if ($LASTEXITCODE -ne 0) { Die 'npm couldn''t install Baoboo (the reason is in the lines above). Fix that, then run this installer again.' }
  }
  finally {
    Remove-Item -LiteralPath $Tmp -Recurse -Force -ErrorAction SilentlyContinue
  }

  $BaobooHome = $env:BAOBOO_HOME
  if (-not $BaobooHome) { $BaobooHome = Join-Path $env:USERPROFILE '.baoboo' }
  try {
    New-Item -ItemType Directory -Path $BaobooHome -Force | Out-Null
    [IO.File]::WriteAllText((Join-Path $BaobooHome 'dl-base'), "$Base`n")
  } catch { }

  $BinDir = $Prefix
  if (-not $BinDir) { $BinDir = Join-Path $env:APPDATA 'npm' }
  $UserPath = [Environment]::GetEnvironmentVariable('Path', 'User')
  if (-not $UserPath) { $UserPath = '' }
  $MachinePath = [Environment]::GetEnvironmentVariable('Path', 'Machine')
  if (-not $MachinePath) { $MachinePath = '' }
  $OnPath = (($UserPath + ';' + $MachinePath) -split ';' | Where-Object { $_ -and ($_.TrimEnd('\') -ieq $BinDir.TrimEnd('\')) }).Count -gt 0
  if (-not $OnPath) {
    $NewPath = $BinDir
    if ($UserPath.Trim(';')) { $NewPath = $UserPath.TrimEnd(';') + ';' + $BinDir }
    [Environment]::SetEnvironmentVariable('Path', $NewPath, 'User')
    Say "Added $BinDir to your PATH (your user account only)."
  }
  $SessionPath = [string]$env:Path
  if ((($SessionPath -split ';') | Where-Object { $_ -and ($_.TrimEnd('\') -ieq $BinDir.TrimEnd('\')) }).Count -eq 0) {
    $env:Path = $SessionPath.TrimEnd(';') + ';' + $BinDir
  }

  $Cmd = 'baoboo'
  $Policy = 'Restricted'
  try { $Policy = [string](Get-ExecutionPolicy) } catch { }
  if ($Policy -eq 'Restricted' -or $Policy -eq 'AllSigned') { $Cmd = 'baoboo.cmd' }
  Say ''
  Say 'Baoboo is installed. Next, run:'
  Say "  $Cmd setup"
  if ($Cmd -ne 'baoboo') {
    Say "(This PowerShell does not run script files, so type $Cmd here. In the classic Command Prompt, plain 'baoboo' works.)"
  }
  Say 'On Windows, your AI is for your own use for now. To let friends use an AI, keep it on a Mac.'
  Say 'Also not on Windows yet: sharing a Claude Code conversation, updating by itself, and starting at login.'
  Say 'To remove Baoboo later, run:'
  Say "  $Cmd uninstall"
}

Install-BaobooCli
