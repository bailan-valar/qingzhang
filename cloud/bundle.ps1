# Distribute only the source files required to reproduce this independent build.
[CmdletBinding()]
param([string]$Name='qingzhang-cloud.zip')
$ErrorActionPreference='Stop'
if ($Name -notmatch '^[a-zA-Z0-9_-]+\.zip$') { throw 'Use a simple .zip filename.' }
$root=(Resolve-Path -LiteralPath (Split-Path -Parent $PSScriptRoot)).Path
$target=Join-Path $PSScriptRoot $Name
$files=@(
  '.gitignore','README.md',
  'cloud/README.md','cloud/bundle.ps1','cloud/build.mjs','cloud/worker.mjs','cloud/pages.mjs',
  'cloud/wrangler.jsonc','cloud/package.json','cloud/package-lock.json',
  'cloud/ui/_headers','cloud/ui/cloud.css','cloud/ui/cloud.js','cloud/ui/confirm.html','cloud/ui/confirm.js',
  'cloud/supabase/migrations/001_ledger.sql',
  'cloud/supabase/templates/confirm-signup.html','cloud/supabase/templates/reset-password.html',
  'cloud/tests/ledger.sql','cloud/tests/pg.mjs','cloud/tests/browser.mjs',
  'cloud/tests/database.mjs','cloud/tests/worker.test.mjs','cloud/tests/pages.test.mjs',
  'sites/qingzhang/dist/index.html','sites/qingzhang/dist/art.svg','sites/qingzhang/dist/logo.svg',
  'sites/qingzhang/dist/style.css','sites/qingzhang/dist/accounts.css','sites/qingzhang/dist/app.js',
  'sites/qingzhang/dist/accounts.js','sites/qingzhang/dist/data.js'
)
Add-Type -AssemblyName System.IO.Compression.FileSystem
$verified=foreach ($entry in $files) {
  $source=Get-Item -LiteralPath (Join-Path $root $entry) -Force
  if ($source.PSIsContainer -or $source.LinkType -or !$source.FullName.StartsWith($root+[IO.Path]::DirectorySeparatorChar)) { throw "Unexpected file $entry" }
  [PSCustomObject]@{ Path=$source.FullName; Name=$entry }
}
$zip=[System.IO.Compression.ZipFile]::Open($target,[System.IO.Compression.ZipArchiveMode]::Create)
try {
  foreach ($source in $verified) {
    [void][System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip,$source.Path,$source.Name)
  }
} finally { $zip.Dispose() }
$zip=[System.IO.Compression.ZipFile]::OpenRead($target)
try {
  if (Compare-Object $files $zip.Entries.FullName) { throw 'Archive contents mismatch' }
  foreach ($source in $verified) {
    $stream=$zip.GetEntry($source.Name).Open()
    try {
      if ((Get-FileHash -InputStream $stream).Hash -ne (Get-FileHash -LiteralPath $source.Path).Hash) { throw "Archive verification failed for $($source.Name)" }
    } finally { $stream.Dispose() }
  }
  Write-Output "Verified $($zip.Entries.Count) files in $target"
} finally { $zip.Dispose() }
