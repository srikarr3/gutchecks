# GUT CHECK

A fast, zero-dependency mini-arcade testing human timing, rhythm, perception, spatial geometry, colour memory, and physics intuition.

**Play Live:** https://srikarr3.github.io/gutchecks/

## Modes
- **Classic** — 5 seeded challenges daily (resets at `00:00 IST`).
- **Endless** — Adaptive Elo difficulty (`Tier 1 → Tier 10`) that ramps up as you hit accurate streaks.
- **Friend Duels** — Share direct `#c=...` links to challenge friends on the exact same seed.

## Games
- **Feel the Time** — Count hidden seconds without a clock.
- **Beat Keeper** — Lock onto tempo and tap 8 beats solo.
- **Quick Count** — Spot exact dot counts in a split-second flash.
- **Split It** — Estimate midpoints, ratios, angles, and √2 / √3 areas.
- **Hold the Hue** — Memorize colours and rebuild them from memory.
- **Blind Drop** *(Bonus)* — Predict when a hidden ball crosses the target line.
- **Balance Point** *(Bonus)* — Place the fulcrum under weighted blocks.

## Run Locally
Serve over HTTP (required for ES modules & offline Service Worker):
```sh
python -m http.server 4173
```
