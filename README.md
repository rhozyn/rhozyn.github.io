# Contribution Obby

A Roblox-style 3D obstacle course that is generated live from any GitHub user's contribution graph.

Every day of the graph becomes a platform, every week a checkpoint. The busiest days rise into
sandstone / moss / copper / gold towers, gold towers carry contribution coins and spin with
kill-bars, and the whole thing sits in a procedural golden-hour canyon with lava, rock spires
and drifting clouds. Everything is generated in the browser — no assets, no build step.

**Play:** https://rhozyn.github.io

## Controls

| Input | Action |
| --- | --- |
| `W A S D` / arrows | run (camera-relative) |
| `Space` | jump (hold = full jump, tap = short hop) |
| Mouse drag | orbit camera |
| Wheel | zoom |
| `R` | back to last checkpoint |
| `Esc` / `P` | pause |

## Features

- **Any GitHub user** — type a username on the start screen; the graph is fetched live from
  `github.com/users/<user>/contributions` (through a CORS proxy chain) and the canyon is rebuilt.
  If the fetch fails, a deterministic graph is simulated for that name so the game always works.
- **Level design from the data** — contribution level 0–4 → platform height 0 … 1.8 m and
  size 1.6 … 3.84 m. Gaps are computed from the jump physics, so every transition in the
  serpentine is makeable with a jump at the edge (or a walk-off for drops).
- **Checkpoints** — the last day of every week is a checkpoint (green pad + flag). Falling
  into the lava or touching a kill-bar respawns you there.
- **Coins** — one per level-3/4 day, 5 total on the default `rhozyn` graph.
- **Hazards** — level-4 platforms have a safe centre hub and two spinning kill-bars; time your exit.
- **HUD** — live minimap of the contribution grid (green = reached), timer, falls, coins, progress.
- **Photoreal-ish rendering** — Three.js (vendored), ACES tone mapping, PMREM environment map,
  sun shadows, procedural PBR textures (basalt, concrete, sandstone, moss, copper patina, gold),
  animated lava with a bloom-like glow, fog, sky shader with clouds.

## Files

```
index.html                 UI, overlays, HUD, CSS
game.js                    engine: world gen, physics, render, audio, input
vendor/three.min.js        Three.js r149 (vendored, no CDN)
data.json                  default contribution graph (rhozyn)
scripts/refresh_contributions.py   fetches the graph for the workflow
.github/workflows/refresh.yml      refreshes data.json every 6 hours
```

## Local dev

```bash
python3 -m http.server 8765
# open http://127.0.0.1:8765/index.html
```

The page exposes `window.__obby` (state, `teleport(i)`, `loadData(graph)`, `info()`,
`renderStats()`) for automated testing.

## Default graph

`data.json` is refreshed by the GitHub Action (`workflow_dispatch` accepts a different username).
The game itself always uses `data.json` for the default `rhozyn` world and fetches any other
username on demand.
