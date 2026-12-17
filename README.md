# Big Alta 100K — 3D fly-through

A browser fly-through of the Big Alta 100K (Marin Headlands, 21 March 2026, start 06:00 PDT =
`2026-03-21T13:00:00Z`) driven by the runner's recorded GPS/HR/cadence streams. Everything drawn is
a pure function of race time `t` (seconds after the start): runner position and gait, camera, sun,
sky, stars, lights, traffic. Video export renders frames offline from the same functions.

**The whole course, 98.65 km, 06:00:00 – 16:58:51 PDT**, in eight segments (`src/segments/seg01` … `seg08`):
Fort Baker → Rodeo Beach (km 0–10.4) → Muir Beach (19.9) → Stinson Beach (35.9) → Lake Lagunitas (57.4) →
Azalea Hill (62.5) → Glen Drive, Fairfax (76.9) → Big Rock (84.7) → Marinwood (98.65). Segment 1 has its
landmarks; segments 2–8 are registered stubs. Parts of the timeline whose data is not built are hatched and
cannot be selected.

## Build and run

```sh
pip install numpy scipy pillow rasterio pyarrow shapely   # pipeline (Python 3.11+)
python3 pipeline/build.py --km 0 10.4      # data -> data/out/ (cached in data/cache/)
npm install && npm run build                # -> dist/index.html + dist/data/
npm run serve                               # http://localhost:8642 (strict CSP header, like the host)
```

* First pipeline run for km 0–10.4: ~25 min (dominated by NAIP / lidar downloads, ~4.5 GB cache).
  Re-runs are cached: ~1 min with `--force` for near blocks, seconds otherwise.
  `--force` rebuilds blocks that exist; `--force-course` rebuilds the map-matched track.
* `npm run build` takes ~2 s. Output for this segment: **70 files, 26.8 MiB**.
* The full course will be `python3 pipeline/build.py --km 0 98.65` with no code changes.

Checks (need Playwright installed globally, not a project dependency, and `ffprobe`):

```sh
npm run test:astro                 # sun position table
node tools/shots.mjs               # §8 screenshot set -> verification/shots/ (also --quick, --only a,b, --views "name:t:cam:yaw:pitch:light;...")
node tools/shots.mjs --km 0.9,19.9,57.4 --out verification/tmp/km   # race-light chase + first-person shots at those km
node tools/verify.mjs              # standing checks over the built range, 20 s 720p export across a block boundary + ffprobe
node tools/verify.mjs --km 40 60 --step 1 --skip-export   # the same checks sampled over any stretch
node tools/verify.mjs --km 0 98.65 --step 2 --sweep --skip-export --skip-playback   # + 480x memory sweep
node tools/ui_shots.mjs --km 19.88 # desktop (timeline tooltip, export dialog), phone portrait, no-WebGL message
python3 tools/registration.py      # top-down bridge/track registration -> verification/registration.jpg
```

`verify.mjs` options: `--km A B` (default: the built range), `--step S` km between samples (default 0.5; each
sample settles and renders both cameras, about 5–15 s each on software GL), `--params "unlock=1"` extra page
parameters, `--sweep` (three passes at 480× over the range, then back to the start; `renderer.info.memory`,
resident blocks and feature blocks must return to the baseline), `--skip-export`, `--skip-playback`,
`--export-seconds N`. Results go to `verification/verify.json` (default range) or
`verification/tmp/verify_kmA-B.json`. `shots.mjs` also takes `--speed N` (camera smoothing depends on the
playback speed; default 5) and `--params`.

Deep links and dev query parameters: `?km=36.2&cam=first&speed=5&light=race` (also `t=` race seconds,
`yaw=`, `pitch=`, `skip=1` skip stops, `quality=high`, `test=1`, `autoplay=0`). `?unlock=1` (dev) opens every
stretch of the timeline that has near tiles, whatever `built_km` says; `?unlock=all` opens the whole course on
coarse terrain where tiles are missing. `node tools/build.mjs --scan` (dev) also ships tiles that are on disk
but not yet in the manifest (a data build in progress), so `?unlock=1` can preview them.

## Controls

Playback starts at **5×** (1 s of wall time = 5 s of race). Space play/pause · ←/→ seek 10 s (Shift: 2 min) ·
↑/↓ speed 1× … 480× · `[` / `]` previous / next aid station · S skip aid-station stops · C camera ·
L race/day light · H hide HUD · F fullscreen · R recentre · drag to look (chase: orbit) · wheel/pinch zoom.

The top bar names the current segment. The timeline is the elevation profile of the whole 98.65 km with the
eight segments as bands along its top (numbered), aid stations as white ticks, sunrise (07:10:58) in gold and
the finish flag; hover it for km, clock time and place, click or drag to seek.

**Stops** are derived from the 1 Hz `moving` stream (`Course.computeStops`): contiguous not-moving runs of at
least 45 s, merged when within 30 m along the course (six stops, 22 min in all). While stopped the runner stands
in an idle pose, the camera holds still and the HUD shows e.g. "Aid station · Muir Beach · stopped 1:24";
names come from `AID_STATIONS` in `src/segments/index.js`. No aid-station props are drawn (there is no record
of what stood there). "Skip stops" jumps over them during playback and in exports. At the finish (16:58:51)
the runner stops, the HUD shows the finish time and playback pauses. While the near block under the runner is
still loading, playback holds and a small "Loading terrain…" indicator shows instead of running onto coarse
terrain; blocks are preloaded along the course ahead (about 25 s of wall time at the current speed).

**Export** (Export button): range presets *current segment*, *whole course*, *custom km* or *custom clock
time* range; speed 1× … 480× (defaults to the playback speed); 720p/1080p; 30/60 fps; camera; light; HUD
burn-in; skip stops. The dialog shows the race and video duration, frame count, estimated file size and render
time before starting (the whole course at 5× is about 2 h 12 min of video, ~3.1 GB at 720p30; estimates above
4 GB are refused), then progress with ETA and Cancel. Frames are rendered offline, each a pure function of its
race time, encoded with WebCodecs and muxed into 16 MiB pages that become Blobs as they fill (the browser can
keep those on disk), so long exports are not held in one buffer. Files are named like
`big-alta-100k_seg03-muir-beach-to-stinson-beach_chase_5x_720p.mp4`. Saving uses the host's `downloads`
capability (requested at boot, never awaited by the UI) and falls back to an `<a download>` link. Record live
captures the live view in real time with MediaRecorder.

**Cameras.** Chase rides the course line an arc length behind the runner (6.5 m × zoom at ≤ 5×, further back
at higher speeds), with its heading taken from the runner and the anchor averaged over a centred window of
race time (0.45 s of wall time), so it follows switchbacks instead of swinging wide; above 20× it blends
toward a time-smoothed course heading. It keeps terrain clearance along the line of sight, and under forest
canopy (`features.canopyCover(x, z)` > 0.3) stays within 3 m of the centreline and below 5 m above the ground.
First person: no roll, heading and pitch smoothed over a centred time window, head bob only below 4×.
On portrait screens the chase camera backs off a little and centres the runner so it sits between the compact HUD (top) and the transport bar.

Light modes: **Race light** (default) is the real sun for each instant. **Daylight** puts a fixed
10:30 PDT sun in the sky for inspecting scenery and is labelled as not race-accurate.

## World frame

UTM zone 10N (WGS84) relative to `E0 = 540000, N0 = 4200000`:
`x = E − E0`, `y = elevation (m, NAVD88 ≈ MSL)`, `z = −(N − N0)`. So +x is grid east, −z is grid
north. Grid north differs from true north by the convergence `γ = atan(tan(λ − λ0) · sin φ)`
(≈ +0.32° here: true bearing = grid bearing + 0.32°); the sun, stars and the HUD compass include it. Conversion: `src/engine/geo.js`
(Krüger series, round-trip exact to < 1 mm) and `pipeline/common.py` (pyproj-equivalent).

## Architecture

```
pipeline/            Python, produces data/out/ (deterministic global tile grid)
  build.py           CLI: course -> stars -> far -> mid (+lights) -> near (+features) -> landmarks -> manifest
  track.py           GPS 2 m resample, Viterbi map-match to Overture paths, DEM heights, surfaces, spans
  overrides.py       manual elevation / position / surface spans (bridges, tunnels, boardwalks)
  sources.py         DEM 10 m (3DEP) + lidar 1 m (QL1 2018 Marin, B23 SF), NAIP, Sentinel-2, WorldCover, canopy height
  terrain.py         height/colour blocks, water mask, track burn-in, NAIP->S2 colour match, ghost-bridge inpaint
  features.py        trees (canopy-height local maxima), shrubs, buildings, inland water per near block
  lights.py          street lights along Overture roads per mid block
  stars.py, landmarks.py
src/
  main.js, ui.js     app, window.BA test API, HUD, transport, timeline
  astro.js           NOAA/Meeus sun, GMST, IAU-1976 precession, equatorial -> world matrix
  engine/            terrain (CDLOD), sky + atmosphere LUT, postfx (bloom, ACES), runner, camera rig,
                     lighting/exposure, course streams, landmarks manager, features, video export
  shared/            reusable scenery: water, city lights, beacons, trees, buildings, structure material, SF skyline
  segments/          per-segment scenery (seg01_*.js) + index.js registry
tools/               build.mjs (esbuild), serve.mjs (CSP), shots.mjs, verify.mjs, ui_shots.mjs, registration.py, test_astro.mjs
```

**Terrain.** One instanced draw of 33×33 vertex patches, CDLOD quadtree with 14 levels (leaf 32 m,
1 m vertex spacing near the eye) and vertex morphing, so there are no cracks. The vertex shader samples
heights from three texture-array levels and blends across block seams; `Terrain.heightAt` runs the
same sampling on the CPU, so the runner, camera and landmarks sit exactly on the rendered surface.
The fragment shader adds procedural grass/flower/dirt/gravel/asphalt/rock detail within 90 m, guided by
a path-coverage mask (Overture paths + the course). Blocks stream in Web Workers in course-progress
order and are evicted LRU.

**Trail.** The course is map-matched to Overture trails/roads, takes its heights from the DEM (GPS
altitude is ignored; it is offset by about +57 m), and is burned into the near heightfield as a
cross-sloped bench of the surface width (road 5 m, fire road 3.6 m, single-track 1.3 m). Elevation
override spans (`pipeline/overrides.py`) handle bridges, decks and tunnels; inside a span the runner
follows the span profile, elsewhere `heightAt`.

**Light.** Physical units throughout: the sun in lux, the sky in cd/m² from a CPU single-scattering
atmosphere (Rayleigh, Mie, ozone with the Chappuis band in the red channel, Earth shadow) with a multiple-scattering term and a twilight skylight fill (each air parcel lit isotropically by the sky irradiance, which gives the blue Earth-shadow band and the Belt of Venus). It is computed into a
64×48 LUT, quantised to 0.05° of sun altitude so results are deterministic. Stars come from the
Yale Bright Star catalogue (V ≤ 6, 5080 stars), with extinction and blackbody colour, rotated by local
sidereal time and precession. Exposure is a function of scene illuminance with a perceptual key.
While the headlamp is on (sun < −4°), adaptation is set by the lamp pool (650 cd). The sky and
stars use a partially dark-adapted exposure so twilight and stars stay readable. The final pass desaturates dim tones (mesopic vision) at night and in twilight; bright lights keep their colour. The headlamp has a Gaussian beam profile (≈11° core plus spill), with no visible volumetric cone (clear air).
*Artistic aid:* a 0.5 lux bluish night fill (about 2× full moonlight) keeps terrain silhouettes legible
before dawn. It fades out through civil twilight (`src/engine/lighting.js`).

**Golden Gate Bridge** (`segments/seg01_bridge.js`). It is anchored on surveyed tower centres
(N 37.82551,−122.47931; S 37.81402,−122.47799: 1280 m main span). NAIP is not used for alignment
because relief displacement shifts the tower tops about 80 m east in the imagery. Modelled parts:
* towers 227 m above water, with stepped legs, portals, bracing and Art Deco fluting;
* deck with camber, stiffening truss, railings and sidewalks;
* main cables (sag 144 m) and suspenders every 15.24 m;
* north side span 343 m, pylon/anchorage, and the north approach viaduct (steel truss on steel
  bents founded on the terrain) to the Vista Point abutment;
* south side span and piers;
* roadway lamps with water reflections, red aviation lights, tower floodlighting, and shader-driven
  two-way traffic (a pure function of `t`).

The ghost bridge in NAIP is masked and inpainted on land, swept east by 0.6 m per m of height.

## Data format (`data/out/`, copied to `dist/data/`)

| file | content |
|---|---|
| `manifest.json` | grid constants, built km ranges, block lists, landmark files |
| `course.json` | track every 2 m (x,z dm, y cm; delta-encoded), surface string, trail names, spans, 1 Hz streams (dist, hr, cad, vel, grade, moving) |
| `stars.json` | `[ra°, dec°, V, B−V-derived K]` |
| `terrain/far.{h.png,c.jpg}` | one 163.84 km block at 160 m |
| `terrain/mid_X_Z.{h.png,c.jpg,lights.json}` | 16.384 km blocks, 513² heights at 32 m, 2048² colour; street lights as `{n, b64}` = base64 little-endian Int16 quads `[x·2, z·2 (block-centre relative), y·4, intensity \| warmth<<8]` (manifest `lights` = count, 0 = no file) |
| `terrain/near_X_Z.{h.png,c.jpg,m.png,f.json}` | 2.048 km blocks, 1025² heights at 2 m, 2048² colour at 1 m, path mask, features |
| `landmarks/*.json` | per-landmark data (e.g. SF skyline footprints) |

Heights are 16-bit greyscale PNG with `h = v / 40 − 50` (2.5 cm steps, −50 … 1588 m). Block names use
the global grid index (`p02`/`m01` = +2/−1), so blocks built for any km range never collide. Each block is
built once and reused by every range that needs it.

## How to add a segment

1. Build its data: `python3 pipeline/build.py --km 10.4 21`. This adds near blocks within 520 m of the
   course and mid blocks within 12 km, and widens `built_km` in the manifest. Add any landmark data
   builders to `BUILDERS` in `pipeline/landmarks.py`.
2. Check the track (`tools/registration.py` pattern, or the timeline profile). Add
   `MANUAL_ELEVATION_SPANS` / `MANUAL_SURFACE_SPANS` in `pipeline/overrides.py` for bridges, stairs or
   boardwalks the DEM misses. Spans from Overture `is_bridge` / `is_tunnel` are added automatically.
3. Fill in `src/segments/segNN_<name>.js` (stubs for seg02 … seg08 exist), exporting
   `segment = { id, name, km: [a, b], places: [{km: [a, b], name}], landmarks(ctx) { return [...] } }`.
   * Each landmark is `{ id, lat, lon, viewRange, create(ctx) -> Object3D, update?(obj, st) }`.
   * Landmarks are created lazily when within `viewRange` and disposed beyond 1.25× that.
   * Reuse `shared/` pieces: `structMaterial` for lit or floodlit structures, `buildBuildings`,
     `beacon`/`pattern` for navigation lights, `Water.addPolygon`, `lightPoints`.
4. Register it in `src/segments/index.js` and run `npm run build && node tools/shots.mjs --only <name>`.

Only file types the artifact host serves may be emitted (`tools/build.mjs` fails otherwise): html, css, js, json, png, jpg, webp, mp4, webm, … — no .bin/.dat/.glb/.ktx2/.hdr/.exr.

Budgets: full course ≤ ~400 files / 150 MiB; per segment ≤ 200 files / 45 MiB; each file ≤ 8 MiB
(hard limit 32). Per frame: ≤ 250 draw calls, ≤ 1.2 M triangles.

## Data sources

USGS 3DEP 1/3″ DEM and 1 m lidar DEMs (CA_NoCal_Wildfires_B5b_QL1_2018 for Marin,
CA_SanFrancisco_B23); USDA NAIP imagery; Copernicus Sentinel-2 L2A (scenes of 2026-03-24, used to
colour-match NAIP to race week); ESA WorldCover; Meta/WRI global canopy height; Overture Maps
(transportation, buildings, water); Yale Bright Star Catalogue. Strava streams of the race (raw
input, `data/raw`).
