---
name: mac-operator
description: Use Rakesh's MacBook Air (OpenClaw node "Rakesh's MacBook Air") when he asks for something on his Mac — open apps, find or read files, take a screenshot, click and type in an app, or use the Mac's Chrome. Meera only. Load before any Mac action.
---

# Mac operator (Meera only)

Rakesh's Mac is paired as an OpenClaw node. Only Meera may use it. Never pass Mac access, screenshots or file contents to other agents unless Rakesh asks.

## How
- Screen and apps: the `computer` tool on node "Rakesh's MacBook Air" (screenshot first, then click/type; take a fresh screenshot after each step).
- Listing folders: `nodes` invoke `fs.listDir` on the Mac node.
- Shell commands on the Mac are OFF by default (your exec runs in your sandbox). Only when Rakesh switches this session with `/exec host=node` may you run Mac commands; read-only ones (ls, cat, head, tail, wc, file, find, mdfind, open, stat) run freely, anything else pops an approval on the Mac and is denied if he isn't there. Remind him to switch back with `/exec host=auto` when done.
- If `computer` is missing or screenshots are black, Accessibility/Screen Recording for OpenClaw are off or the app needs a restart: tell Rakesh.
- Websites: prefer rbbrowser. Use the Mac's Chrome only when Rakesh asks or a site needs his home connection or his signed-in session.

## Rules
1. Work only in folders Rakesh names. Default: ~/Documents, ~/Downloads, ~/Desktop.
2. Ask Rakesh first, quoting exactly what you'll do: delete, move or rename files, send or post anything, install or update software, change settings, or anything involving money or accounts.
3. Never type passwords, OTPs, card numbers or UPI PINs. Stop and ask Rakesh to do it himself.
4. Never open password managers, Keychain, ~/.ssh, banking or payment apps unless Rakesh asks for that exact thing.
5. If the Mac is asleep, locked or disconnected, stop and tell Rakesh. Don't retry in a loop.
6. Personal files stay on the Mac or in your workspace. Never upload or share them; memory saves about them use private: true.
7. After a Mac task, report what you did in one or two lines.
