---
name: windows-shortcuts
description: Keyboard shortcuts in SendKeys syntax for Windows, Explorer, Chrome/Edge, Discord, Spotify, VS Code, Office. Use with press_keys.
---
SendKeys: ^=Ctrl %=Alt +=Shift. Keys: {ENTER} {TAB} {ESC} {DEL} {BACKSPACE} {UP} {DOWN} {LEFT} {RIGHT} {HOME} {END} {PGUP} {PGDN} {F1}..{F12}. Combo: ^+t = Ctrl+Shift+T. Literal + ^ % ~ ( ) { } must be wrapped: {+} {^}.
The Windows key is NOT supported. To open things use open_app, or run_command (Start-Process).

GENERAL
- ^c copy, ^x cut, ^v paste, ^a select all, ^z undo, ^y redo
- ^s save, ^+s save as, ^o open, ^n new, ^p print, ^f find, ^h replace
- %{F4} close window, %{TAB} switch app (prefer focus_window), {F5} refresh, {F11} fullscreen, {F2} rename
- ^+{ESC} Task Manager, ^w close tab/doc

EXPLORER
- ^l or %d address bar (type path, {ENTER}), ^e search box, %{UP} up a folder, %{LEFT} back
- ^+n new folder, {DEL} recycle bin, +{DEL} permanent delete (avoid), %{ENTER} properties

BROWSER (Chrome/Edge)
- ^l address bar, ^t new tab, ^w close tab, ^+t reopen closed tab, ^{TAB} next tab, ^+{TAB} previous tab, ^1..^8 tab N, ^9 last tab
- ^r reload, ^+r hard reload, %{LEFT} back, %{RIGHT} forward, ^f find on page, ^d bookmark, ^h history, ^j downloads, ^+n incognito (Chrome) / ^+p (Edge), {F12} devtools
- ^{+} zoom in, ^- zoom out, ^0 reset zoom

DISCORD
- ^k quick switcher (type friend/channel name, {ENTER}) for DMs and channels
- %{UP}/%{DOWN} prev/next channel, %+{UP}/%+{DOWN} prev/next unread, ^+m mute mic, ^+d deafen, {ESC} close popup
- In chat: {ENTER} sends, +{ENTER} newline

SPOTIFY (desktop)
- {SPACE} play/pause (only when focus is not in a text box), ^{RIGHT} next, ^{LEFT} previous, ^{UP}/^{DOWN} volume, ^l search, %{LEFT}/%{RIGHT} back/forward

VS CODE
- ^p quick open file, ^+p command palette, ^+f search in files, ^g go to line, ^b sidebar, ^, settings, ^/ comment line, ^d select next match, %{UP}/%{DOWN} move line, ^+k delete line, {F2} rename symbol, {F12} go to definition, ^+n new window
- Terminal: ^+p then type "Terminal: Create New Terminal" (backtick key is awkward in SendKeys)

OFFICE (Word/Excel/PowerPoint)
- ^b bold, ^i italic, ^u underline, ^s save, ^{HOME}/^{END} start/end of doc
- Word: ^e center, ^l left, ^r right, {F7} spellcheck
- Excel: ^{DOWN}/^{RIGHT} jump to data edge, {F2} edit cell, ^; today's date, ^+l filter, {TAB} next cell, {ENTER} cell below
- PowerPoint: {F5} start show, {ESC} end, ^m new slide, ^d duplicate

TIPS: focus_window the target first so keys go to it. After a shortcut, screenshot to confirm.

Sources: Microsoft docs shortcut lists, microsoft/UFO (prefer hotkeys over mouse)
