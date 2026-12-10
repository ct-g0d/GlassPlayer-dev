# Glass Player — Agent Rules

Hard architectural gates (singleton AudioContext/Deck A/B/GPModules, `SOURCE_ORDER.txt` classic non-ESM fragments, Core purity, no direct UI-to-IndexedDB/AudioNode, no fixed 60Hz timers) are enforced by `node --test tests/architecture-boundaries.test.js` and `tests/contract-tests.ps1`.

## Workflow
- Edit fragments under `src/**` (never edit `build/app.js`, legacy root `app.js`, or `original/` directly).
- Keep `SOURCE_ORDER.txt` deterministic; regenerate `build/app.js` with `build.ps1` after source changes.
- Runtime is classic script (no ES `import`/`export`), loaded via `file://` or Electron.

## Irreducible visual & product judgment
- Keep Glass/Acrylic surfaces transparent and background-aware; no fake white/black edge overlays or geometry shifts to mask bugs.
- Motion stays refresh-driven and elapsed-time based (120 Hz capable); popovers share the Snooze material; titles sample actual behind-surface contrast.
- Keep English and Chinese (`src/data/i18n.js`) strings complete and consistent; release notes in `src/data/releases.js` stay user-facing (no placeholder/roadmap wording).
- If a visual/product rule breaks twice, turn it into a test in `tests/` rather than adding prose here.

## Workflow
- **Git & PRs:** Branch off `nexus-hosted`, open a PR, verify checks pass, and **always merge your PR** once ready—then sync local `nexus-hosted` and delete the merged branch. Never leave completed PRs sitting open unless asked.
