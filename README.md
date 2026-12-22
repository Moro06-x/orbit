<div align="center">

# ✦ Orbit

### Your Discord universe, mapped.

**People and servers as a living star map — closer and brighter means you interact more — plus a private, local-only memory to find that link, file, or promise without remembering the exact words.**

![Orbit preview](assets/preview.svg)

![Version](https://img.shields.io/badge/version-3.0.0-8b5cf6)
![Vencord](https://img.shields.io/badge/Vencord-userplugin-5865f2)
![Privacy](https://img.shields.io/badge/privacy-100%25%20local-23a55a)
![License](https://img.shields.io/badge/license-GPL--3.0-blue)

</div>

---

## Why Orbit?

Discord search needs exact words. Your friend list is a flat list. Your servers are icons in a column.

Orbit turns your Discord life into a universe you can *see*:

- ☀️ **You** at the center, glowing
- 🪐 **People** in the inner rings, **servers** in the outer ring — sized by *gravity*: Discord affinity + friendship + real local activity
- 🌌 **Constellations** — golden lines connecting people who share your servers
- 💥 **Live supernova** — a star flares when they message you while the map is open; typing rings pulse; presence dots show online / idle / DND
- 🚀 **Fly-to search & focus mode** — swoop across the universe to a person, or re-center everything around them
- ✨ **Catch me up** — "Since you last opened Orbit: 42 messages, 3 mentions, 1 question for you"
- 🔥 **Streaks, trends, insights** — Closest star, Rising star, Home server, Quiet friend
- 🧠 **Memory** — fuzzy local search (`link karim gpu`, `has:file raid`, `from:saif`) with auto-shelves: Links, Files, Questions, Mentions, Promises, Dates
- 📸 **Export** — your map as a PNG, your memory as JSON

All animated: nebula clouds, twinkling stars, rotating orbit rings, a shooting star, buttery inertial pan/zoom, collision-free layout. Animations can be turned off in settings.

## Privacy — the whole point

Orbit is **local-only by design**:

- ❌ No server, no account, no API key, no telemetry. Nothing leaves your device.
- ❌ No history scraping, no bulk API calls. Orbit only remembers messages your client already receives while it is open.
- 🗑️ Deleted messages are removed from memory; edits update it.
- ⏸️ One-click **Pause memory**, retention limit (default 90 days), memory cap, DM tracking toggle, and one-click **Wipe memory**.
- 💾 Memory lives in Vencord's local DataStore (IndexedDB).

## Install

Custom plugins require Vencord built from source — the normal installer cannot load them.

### Option A — install script

Clone Vencord first, then from this repo:

```powershell
# Windows (PowerShell), pointing at your Vencord folder
.\install.ps1 -VencordPath "$HOME\Vencord"
```

```bash
# macOS / Linux
./install.sh ~/Vencord
```

The script copies Orbit into `src/userplugins/orbit`, installs dependencies, and builds. Then fully restart Discord and enable **Orbit** in Settings → Vencord → Plugins.

### Option B — manual

1. Install Vencord from source: https://docs.vencord.dev/installing/
2. Copy `src/userplugins/orbit` from this repo into your Vencord tree at the same path.
3. From the Vencord root: `pnpm install` then `pnpm build`
4. Fully restart Discord → Settings → Vencord → Plugins → enable **Orbit**
5. Click the orbit icon in the chat bar, or type `/orbit`

> First run seeds instantly from your friends + Discord affinity data. Memory shelves fill as your client sees messages — give it a day in your usual servers.

## Settings

| Setting | Default | What it does |
| --- | --- | --- |
| Track memory | on | Remember messages locally for search + gravity |
| Track DMs | on | Include direct messages in memory |
| Retention days | 90 | Forget older memories |
| Max memories | 8000 | Local memory cap |
| Max stars | 60 | People + servers drawn on the map |
| Animations | on | Twinkle, float, smooth pan/zoom |
| Show servers | on | Draw servers as outer-ring stars |

## Roadmap

- [ ] Orbit Wrapped — shareable weekly recap card
- [ ] Save-to-Orbit message context menu with tags & collections
- [ ] Promise tracker with due-date reminders
- [ ] On-this-day memories
- [ ] Per-server / per-person privacy switches

## Contributing

Issues and PRs welcome. Orbit is a single-file userplugin (`src/userplugins/orbit/index.tsx`) — clone Vencord, drop it in, and run `pnpm lint`, `pnpm test:ts`, and `pnpm build --dev` before submitting. CI does the same on every push.

## Disclaimer

Client mods are against Discord's Terms of Service; use at your own risk. Orbit is an independent project, not affiliated with Discord or Vencord.

## License

GPL-3.0-or-later. See [LICENSE](LICENSE).
