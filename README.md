# PixelPaw 🦦

**A pixel pet that lives on your desktop and reacts to Claude Code.**

- 🧠 **Claude is working** → your otter is thinking hard
- 👀 **Claude needs you** → it shakes and yells "approve Bash?" until you do
- 🚢 **Task done** → it celebrates
- 😱 **Tests fail** → it panics
- ⛑️ **Running with `--dangerously-skip-permissions`** → it puts on a hard hat and gets nervous
- 📱 **An agent is driving your phone through [Mobius](https://github.com/Anu-Code07/mobius)** → it watches the phone
- 🍣 **It eats your tokens.** The more Claude Code you use today, the chubbier it gets: *snack-sized → well fed → chonky → absolute unit → OH LAWD HE COMIN*

Click the otter to **toss it a fish 🐟**, then click again right as the fish reaches its mouth to catch it. Chain catches for combos.

At the end of the day, right-click → **Share today's card 📸** to get a brag card for X or LinkedIn: tokens eaten, tasks shipped, approvals, panics, fish caught.

## Install

Download the latest `.dmg` (macOS), `.msi`/`.exe` (Windows) or `.AppImage`/`.deb` (Linux) from [Releases](https://github.com/Anu-Code07/otter-js/releases). It's about 2–5 MB.

Then right-click the pet → **Connect to Claude Code**. That's it.

## How it works

Connecting adds a few [hooks](https://docs.anthropic.com/en/docs/claude-code/hooks) to `~/.claude/settings.json` (a backup is saved next to it as `settings.json.pixelpaw.bak`). Each hook pipes Claude Code's event to `http://127.0.0.1:47832` with a 1-second timeout and always exits 0, so it can never slow down or block Claude. Your other hooks are left alone; disconnecting removes only PixelPaw's.

Token counts come from the transcripts Claude Code already keeps in `~/.claude/projects` (input + output + cache writes; cache reads are skipped). Nothing leaves your machine.

## Controls

| | |
|---|---|
| Click | Toss a fish / catch it |
| Drag | Move the pet |
| Right-click | Pet & size, share card, Claude Code connection, launch at login, quit |
| Tray icon | Same essentials, plus *Reset position* if the pet ever goes missing |

Five pets: otter, cat, penguin, raccoon, dragon.

## Develop

Needs Node 18+ and Rust.

```bash
npm install
npm run dev          # app with hot reload
npm test             # UI logic tests
npm run test:rust    # hook + token parser tests
npm run build        # release bundles in src-tauri/target/release/bundle
```

Built with [Tauri 2](https://tauri.app): React draws the pet, a small Rust core handles the window, tray, hook server and token counting.

Fake a Claude event without Claude:

```bash
curl --data-binary '{"hook_event_name":"Notification","session_id":"x","message":"Claude needs your permission to use Bash"}' http://127.0.0.1:47832/claude
```

## License

MIT
