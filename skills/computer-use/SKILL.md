---
name: computer-use
description: How to drive Windows apps with Bob's desktop tools (recipes for Discord, browser, Notepad, saving, switching apps).
always: true
---
App recipes (one line each):
- Discord DM: open_app Discord, wait 4, focus_window Discord, press_keys ^k, type_text <name>, wait 1, press_keys {ENTER}, wait 1, type_text <msg>, press_keys {ENTER}, screenshot to confirm sent.
- Browser URL: focus_window browser, press_keys ^l, type_text <url>, press_keys {ENTER}. New tab ^t.
- Notepad: open_app notepad, wait 2, focus_window Notepad, type_text <text>.
- Save: press_keys ^s, type file name, {ENTER}. Save As ^+s.
- Switch apps: focus_window <title>, not alt-tab.
- Spotify: focus_window Spotify, ^l, type song, {ENTER}, then {TAB}/click result; {SPACE} play/pause.
- Explorer folder: focus Explorer, ^l, type path, {ENTER}.
- Copy/paste between apps: ^c, focus_window other, ^v.
- Find on screen: screenshot, click x/y exactly as seen in that screenshot.
- Unsure where a shortcut is: load_skill windows-shortcuts; stuck: load_skill gui-recovery.
