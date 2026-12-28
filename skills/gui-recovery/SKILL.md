---
name: gui-recovery
description: What to do when GUI actions fail (wrong window, loading, popups, off-screen, login walls) and how to read a screenshot to click.
---
AFTER EVERY GUI ACTION: screenshot (or list_windows). Compare with the previous one. If nothing changed, the action did not work: do NOT repeat it unchanged.

FAILURES -> FIX
- Wrong window got the keys: list_windows, focus_window <title word>, screenshot to confirm it is in front, then redo the step. Check nothing wrong was typed/sent.
- App still loading (blank, spinner, "Not responding"): wait 3, screenshot; repeat up to 3 times (wait 5 for Discord/Office/browsers). Only then report.
- App not in list_windows after open_app: wait 3, list_windows again. If still missing, run_command Get-StartApps | Where Name -like *<name>* to find the real name, or Start-Process <exe>.
- Popup/dialog/cookie banner in the way: read it. Close with {ESC}, or click its X / "Not now" / "Later" / "Reject". Skip update prompts. Do not click Install/Allow/Accept unless the task needs it.
- Shortcut did nothing: click a safe blank spot in the app once, retry once; else use the mouse path via screenshot.
- Typed text went nowhere: click the input box first, screenshot, then type_text, then check it appears.
- Element off-screen: scroll down 3 at a time over the content, screenshot each time. Max 5 scrolls, then use the app's search (^f / ^k / ^l).
- Login wall / captcha / 2FA / password prompt: STOP. Tell the user to sign in themselves. Never enter passwords or bypass captchas. Continue when they say done.
- Admin/UAC prompt: do not approve; tell the user.
- Same failure twice: switch method (shortcut <-> click <-> run_command). After 2 alternatives, report what you tried and what you saw.

READING A SCREENSHOT TO CLICK
- Coordinates are pixels in the LATEST screenshot: x from the left, y from the top. Take a fresh screenshot if anything moved or the window changed.
- Aim at the CENTER of the button/field/text, not its edge.
- Identify by visible text or icon label. Never click something you cannot see.
- Several similar items (chats, tabs, results): read their labels, pick the exact match.
- After the click, screenshot: did a menu/dialog/page change? If not, you probably missed; adjust 10-20 px toward the center and retry once.
- Tiny icons: prefer a keyboard shortcut or the app's search box.
- Before send/delete/pay: verify the content on screen first; send only what the user asked.

Sources: microsoft/UFO, anthropics/anthropic-quickstarts (computer-use-demo), browser-use/browser-use
