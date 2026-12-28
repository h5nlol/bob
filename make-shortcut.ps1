# Creates a Desktop shortcut "Bob.lnk" that launches Bob without a console window.
$dir = Split-Path -Parent $MyInvocation.MyCommand.Path
$exe = Join-Path $dir 'node_modules\electron\dist\electron.exe'
if (-not (Test-Path $exe)) { Write-Error "Run 'npm install' first ($exe not found)."; exit 1 }
$lnk = Join-Path ([Environment]::GetFolderPath('Desktop')) 'Bob.lnk'
$s = (New-Object -ComObject WScript.Shell).CreateShortcut($lnk)
$s.TargetPath = $exe
$s.Arguments = '"' + $dir + '"'
$s.WorkingDirectory = $dir
$s.Description = 'Bob'
$s.Save()
Write-Host "Created $lnk"
