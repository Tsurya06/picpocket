# PicPocket mobile (React Native + Expo)

Android app for the same encrypted Telegram vault, with the Photos vault / On-phone
folder sync as the main screen.

> **Working on this project?** Read [HANDOFF.md](HANDOFF.md) first — it carries the
> current branch/commit state, check results and open items, and is appended after
> every task.

## Run it

```bash
cd mobile
npm install            # already installed in this workspace
npx expo start         # scan the QR with Expo Go for the UI
npm run android:dev    # development build (needed for background sync)
npx tsc --noEmit       # typecheck
```

Android-only features (WhatsApp folder, restore) need a real Android phone:
the folder picker uses the Storage Access Framework.

## What is inside

- `src/app/` — Expo Router screens: `(tabs)/index` Vault ↔ On-phone slider grid,
  `(tabs)/whatsapp` backup + restore (currently disabled in `(tabs)/_layout.tsx`),
  `settings`, plus the onboarding gate in `_layout`.
- `plugins/withWorkManagerProguard.js` — Expo config plugin that keeps WorkManager /
  Room reflection constructors under R8 release shrinking.
- `src/lib/crypto/` — vault keys and `TGP1` envelope, identical to the web app
  (PBKDF2-SHA256 600k, AES-256-GCM).
- `src/lib/telegram/` — mtcute core with a pure-JS crypto provider (noble +
  fflate) and an RN WebSocket transport; no WASM, no WebView.
- `src/lib/whatsapp/` — SAF folder scan, upload plan, manifest, restore.
- `src/lib/db.ts` — SQLite: settings, WhatsApp file index, backup bookkeeping.

## Background sync (development build)

Both the WhatsApp backup and the Photos-tab folder sync are registered with
Android's WorkManager through `expo-background-task`, so the chosen daily or
weekly time can be honoured while the app is closed. That needs a development or
production build — Expo Go does not run the worker reliably.

```bash
cd mobile
npm run android:dev         # prebuild + gradle install on a USB-connected phone
# or, cloud build:
npx eas-cli@latest build --profile preview --platform android
```

The system picks the exact moment (minimum ~15 minutes apart, later when the
battery is low), so a 03:00 schedule can run later. Uploads need the vault
unlocked: a background run that starts locked leaves a note on the WhatsApp tab
and the next unlocked app open catches up. In a debug build the WhatsApp tab has
a **Test background run now** button.

## Known limits

- Restore writes the `.crypt` database back to WhatsApp's `Databases` folder; it
  does not copy media back into WhatsApp's media folders.
- The Telegram session is sealed with the vault key and kept in SQLite.
- Folder sync skips files above 100 MB (they cannot be sealed in memory).
