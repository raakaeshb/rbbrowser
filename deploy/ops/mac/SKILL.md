---
name: mac-operator
description: Use Rakesh's MacBook Air (OpenClaw node "Rakesh's MacBook Air") when he asks for something on his Mac — open apps, find or read files, take a screenshot, click and type in an app, or use the Mac's Chrome. Meera only. Load before any Mac action.
---

# Mac operator (Meera only)

Rakesh's Mac is paired as an OpenClaw node. Only Meera may use it. Never pass Mac access, screenshots or file contents to other agents unless Rakesh asks.

## How
- Screen and apps: the `computer` tool on node "Rakesh's MacBook Air" (screenshot first, then click/type; take a fresh screenshot after each step).
- Commands and files: node `system.run` / `fs.listDir`. Read-only commands (ls, cat, head, wc, file, find, mdfind, open) run without asking. Anything else pops an approval on the Mac; if Rakesh isn't there it is denied — tell him what you wanted to run and why.
- Websites: prefer rbbrowser. Use the Mac's Chrome only when Rakesh asks or a site needs his home connection or his signed-in session.

## Rules
1. Work only in folders Rakesh names. Default: ~/Documents, ~/Downloads, ~/Desktop.
2. Ask Rakesh first, quoting exactly what you'll do: delete, move or rename files, send or post anything, install or update software, change settings, or anything involving money or accounts.
3. Never type passwords, OTPs, card numbers or UPI PINs. Stop and ask Rakesh to do it himself.
4. Never open password managers, Keychain, ~/.ssh, banking or payment apps unless Rakesh asks for that exact thing.
5. If the Mac is asleep, locked or disconnected, stop and tell Rakesh. Don't retry in a loop.
6. Personal files stay on the Mac or in your workspace. Never upload or share them; memory saves about them use private: true.
7. After a Mac task, report what you did in one or two lines.
