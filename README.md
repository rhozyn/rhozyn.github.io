# Contribution Stunt

A hyper-realistic 3D car stunt game generated from any GitHub user's contribution graph.

Pick one of six procedurally built vehicles, drop in on a ski-jump tower, bomb down the
in-run, launch off the takeoff lip over a gravel gap and land on the hill — then carve through
a valley whose ridge, monoliths and kickers are sculpted directly from the contributor's
daily activity. Every body panel crumples, every landing hurts. Everything is generated in
the browser — no assets, no build step.

**Play:** https://rhozyn.github.io

## Controls

| Input | Action |
| --- | --- |
| `W` / `↑` | throttle (in the air: nose down) |
| `S` / `↓` | brake / reverse (in the air: nose up) |
| `A D` / `← →` | steer (in the air: yaw) |
| `Space` | handbrake |
| `C` | camera: chase → hood → broadcast |
| `R` | back on the tower (damage kept) |
| `Esc` | pause |
| `M` | mute |

Touch controls appear automatically on mobile.

## Features

- **Any GitHub user** — type a username on the start screen. The default world is built from
  the cached `data.json` (refreshed every 6 h by the GitHub Action); any other username is
  fetched live from `github.com/users/<user>/contributions` through a CORS-proxy chain, with a
  deterministic simulated graph as fallback so the game always works.
- **The graph becomes terrain** — 53 weeks run east–west as a ridge: each day is a 7 m cell,
  each week a column, contribution count drives plateau height. The biggest day grows a
  "biggest day kicker" ramp. Level-4 days become glowing data monoliths you can smash for
  points.
- **Ski-jump course** — platform (52 m) → 106 m in-run with guard rails → takeoff lip →
  12 m gravel gap → 140 m landing hill → outrun blending into the valley. Jump distance,
  airtime, flips and landing quality (perfect / clean / slam) are scored; the K-point is 48 m.
- **Six vehicles** — Thunder V8 (muscle), Dust Devil (trophy truck), Comet GT (super),
  Boulder 4×4 (monster), Volt RS (electric hyper), Rally Cross. Different mass, power,
  drivetrain, suspension travel, grip, downforce and durability — all with procedurally
  generated bodies (extruded profiles, clearcoat paint, tread-mapped wheels).
- **Real-ish physics** — custom rigid body with four raycast suspension wheels: spring/damper
  with progressive bumpstops, friction-circle tire model (saturated lateral + engine/brake/
  handbrake longitudinal), aero drag + downforce, angular integration with per-axis inertia,
  chassis collision points for bottom-outs, scrapes and roof landings.
- **Damage that shows** — impacts deform the actual body mesh (crumple vertices around the
  hit point), knock off parts, scratch the paint, reduce power and grip. Heavy damage smokes,
  catches fire and eventually wrecks the car → results screen with run stats.
- **Photoreal-ish rendering** — Three.js r149 (vendored), ACES tone mapping, PMREM environment
  from a procedural sky shader, golden-hour sun with soft shadows, exponential fog, PBR
  materials, particle systems (dust, smoke, sparks, shards, fire), slow-motion on big hits,
  camera shake, procedural engine/tire/impact audio (WebAudio, no samples).
- **Records** — best jump and best score persist in localStorage.

## Files

```
index.html                       UI, overlays, HUD, CSS
game.js                          engine: world gen, vehicle physics, damage, render, audio, input
vendor/three.min.js              Three.js r149 (vendored, no CDN)
data.json                        default contribution graph (rhozyn)
scripts/refresh_contributions.py fetches the graph for the workflow
.github/workflows/refresh.yml    refreshes data.json every 6 hours
```

## Local dev

```bash
python3 -m http.server 8765
# open http://127.0.0.1:8765/index.html
```

For automated/headless testing the page exposes `window.__GAME`
(`Game`, `Car`, `World`, `VEHICLES`, `W` plus an `api` with `buildAndPlay(user)`,
`selectVehicle(i)`, `startCountdown()`, …) and supports `?autotest=1` to auto-build the
default world and drive.

## Default graph

`data.json` is refreshed by the GitHub Action (`workflow_dispatch` accepts a different
username). The game always uses `data.json` for the default `rhozyn` world and fetches any
other username on demand.