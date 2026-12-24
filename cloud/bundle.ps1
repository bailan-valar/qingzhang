# Distribute only the source files required to reproduce this independent build.
[CmdletBinding()]
param([string]$Name='qingzhang-cloud.zip')
$ErrorActionPreference='Stop'
if ($Name -notmatch '^[a-zA-Z0-9_-]+\.zip$') { throw 'Use a simple .zip filename.' }
$root=(Resolve-Path -LiteralPath (Split-Path -Parent $PSScriptRoot)).Path
$target=Join-Path $PSScriptRoot $Name
$files=@(
  '.gitignore','README.md','cloud/README.md',
  'cloud/bundle.ps1','cloud/build.mjs','cloud/worker.mjs',
  'cloud/pages.mjs','cloud/wrangler.jsonc','cloud/package.json',
  'cloud/package-lock.json','cloud/ui/accounts.css','cloud/ui/accounts.js',
  'cloud/ui/management.css','cloud/ui/management.js','cloud/domain/sharing.mjs',
  'cloud/supabase/migrations/20261223111218_book_sharing.sql','cloud/tests/catalog-logic.test.mjs',
  'cloud/tests/sharing-db.mjs','cloud/tests/sharing-ui.mjs','cloud/tests/account-time.test.mjs',
  'cloud/ui/app.js','cloud/ui/art.svg','cloud/ui/assistant.css','cloud/ui/bill-import.js',
  'cloud/ui/assistant.js','cloud/ui/books.css','cloud/ui/books.js',
 'cloud/ui/categories.css','cloud/ui/categories.js','cloud/ui/category-stats.css','cloud/ui/tags.css','cloud/ui/tags.js','cloud/ui/dues.js',
  'cloud/ui/category-stats.js','cloud/ui/claims.css','cloud/ui/claims.js',
  'cloud/ui/data.js','cloud/ui/logo.svg','cloud/ui/similarity.js',
  'cloud/ui/style.css','cloud/ui/transfers.css','cloud/ui/transfers.js',
  'cloud/ui/index.html','cloud/ui/cloud.css','cloud/ui/cloud.js',
  'cloud/ui/confirm.html','cloud/ui/confirm.js','cloud/ui/_headers',
  'cloud/domain/index.ts','cloud/domain/workspace.mjs','cloud/domain/categories.mjs',
 'cloud/domain/logic.mjs','cloud/domain/claims.mjs','cloud/domain/tags.mjs','cloud/supabase/migrations/001_ledger.sql','cloud/supabase/migrations/002_workspace.sql',
  'cloud/supabase/templates/confirm-signup.html','cloud/supabase/templates/reset-password.html','cloud/tests/ledger.sql',
  'cloud/tests/pg.mjs','cloud/tests/browser.mjs','cloud/tests/database.mjs',
  'cloud/tests/worker.test.mjs','cloud/tests/pages.test.mjs','cloud/tests/workspace.sql',
  'cloud/tests/workspace.test.mjs','cloud/domain/dialog.ts','cloud/domain/dialog.mjs',
  'cloud/supabase/migrations/003_dialog.sql','cloud/tests/dialog.sql','cloud/tests/dialog.test.mjs',
  'cloud/ui/plugin.html','cloud/ui/plugin.js','cloud/ui/plugin.css',
  'cloud/domain/plugin.ts','cloud/domain/plugin.mjs','cloud/domain/plugin-tools.mjs',
  'cloud/supabase/migrations/004_plugin.sql','cloud/tests/plugin.sql','cloud/tests/plugin-ui.mjs',
  'cloud/tests/plugin.test.mjs','cloud/tests/plugin-tools.test.mjs',
  'cloud/supabase/migrations/20261224001500_bill_tags.sql','cloud/tests/tags.test.mjs','cloud/tests/tags.sql','cloud/tests/tags-ui.mjs',
  'cloud/tests/bill-import.test.mjs','cloud/tests/fixtures/synthetic-wechat.xlsx',
  'cloud/ui/rules.css','cloud/ui/rules.js','cloud/tests/rules.test.mjs','cloud/tests/rules-ui.mjs',
  'cloud/supabase/migrations/20261224103000_import_rules.sql',
  'cloud/supabase/migrations/20261224105000_plugin_rules.sql'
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
