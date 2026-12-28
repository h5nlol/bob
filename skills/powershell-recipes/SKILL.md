---
name: powershell-recipes
description: One-line PowerShell commands for files, processes, network, disk, apps (winget), services, clipboard, zip, cleanup. Use with run_command.
---
run_command is already PowerShell: write the command directly (no `powershell -command`). Quote paths with spaces. Limit output with `| Select -First 20`.

FILES
- List: `Get-ChildItem "C:\path" | Select Name,Length,LastWriteTime`
- Find: `Get-ChildItem $HOME -Recurse -Filter *.pdf -ErrorAction SilentlyContinue | Select -First 20 FullName`
- Biggest: `Get-ChildItem $HOME\Downloads -Recurse -File | Sort Length -Desc | Select -First 10 FullName,@{n='MB';e={[int]($_.Length/1MB)}}`
- Read/search: `Get-Content f.txt -TotalCount 40`; `Select-String -Path *.txt -Pattern "word"`
- Copy/move/mkdir: `Copy-Item a b`; `Move-Item a b`; `New-Item -ItemType Directory "d"`
- Delete: ALWAYS preview `Remove-Item <path> -WhatIf`, show the user, get OK, then run without -WhatIf. Never delete beyond what was asked.
- Open: `Start-Process explorer "C:\path"`; `Start-Process "file.pdf"`

DOWNLOADS CLEANUP (files older than 30 days)
- Preview: `Get-ChildItem $HOME\Downloads -File | Where LastWriteTime -lt (Get-Date).AddDays(-30) | Remove-Item -WhatIf`
- Safer: move instead of delete: `... | Move-Item -Destination $HOME\Documents\OldDownloads`
- Run for real only after the user confirms the preview.

PROCESSES
- Top memory: `Get-Process | Sort WS -Desc | Select -First 10 Name,Id,@{n='MB';e={[int]($_.WS/1MB)}}`
- `Start-Process notepad`; `Stop-Process -Name notepad` (only what the user asked)

SYSTEM / DISK
- Free space: `Get-PSDrive -PSProvider FileSystem | Select Name,@{n='FreeGB';e={[int]($_.Free/1GB)}}`
- OS: `Get-ComputerInfo | Select OsName,OsVersion`
- GPU: `Get-CimInstance Win32_VideoController | Select Name,AdapterRAM`

NETWORK
- IP: `Get-NetIPAddress -AddressFamily IPv4 | Select InterfaceAlias,IPAddress`
- `Test-Connection 8.8.8.8 -Count 2`; `Test-NetConnection host -Port 443`
- Public IP: `Invoke-RestMethod https://api.ipify.org`
- Download: `Invoke-WebRequest <url> -OutFile "$HOME\Downloads\x.zip"` (only sources the user named; ask first)

APPS
- Installed: `winget list | Select -First 40`; find: `winget search <name>`; updates: `winget upgrade`
- Install: `winget install --id <Id> -e` (needs user OK)
- Start Menu names: `Get-StartApps | Where Name -like "*disc*"`

SERVICES
- `Get-Service | Where Status -eq Running | Select -First 20`; `Get-Service Spooler`; `Restart-Service Spooler` (needs admin; ask first)

CLIPBOARD
- `Set-Clipboard "text"`; `Get-Clipboard`; `Get-Content f.txt | Set-Clipboard`

ZIP
- `Compress-Archive -Path "C:\src\*" -DestinationPath "$HOME\Desktop\out.zip"`
- `Expand-Archive x.zip -DestinationPath "C:\dest"`

On error: read the message, fix the one thing wrong, do not rerun identically. Access denied: tell the user.

Sources: Microsoft PowerShell docs, OpenInterpreter/open-interpreter, OS-Copilot (command-first habit)
