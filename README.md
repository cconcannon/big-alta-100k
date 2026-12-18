# Big Alta 100K — 3D fly-through

A browser fly-through of the Big Alta 100K (Marin Headlands, 21 March 2026, start 06:00 PDT =
`2026-03-21T13:00:00Z`) driven by the runner's recorded GPS/HR/cadence streams. Everything drawn is
a pure function of race time `t` (seconds after the start): runner position and gait, camera, sun,
sky, stars, lights, traffic. Video export renders frames offline from the same functions.

**The whole course, 98.65 km, 06:00:00 – 16:58:51 PDT**, in eight segments (`src/segments/seg01` … `seg08`):
Fort Baker → Rodeo Beach (km 0–10.4) → Muir Beach (19.9) → Stinson Beach (35.9) → Lake Lagunitas (57.4) →
Azalea Hill (62.5) → Glen Drive, Fairfax (76.9) → Big Rock (84.7) → Marinwood (98.65). The data for the whole
course is built. Every segment has HUD (heads-up display) place names for each stretch, taken from named map
features beside the line. Landmarks are modelled where the data supports them: the Golden Gate Bridge and the
San Francisco skyline (segment 1) and the Sir Francis Drake Boulevard bridge over the course at White's Hill
(segment 6, km 73.2). Terrain, trees, shrubs, buildings, inland water and footbridges are drawn from the data along
the whole course. Parts of the timeline whose data is not built would be hatched and cannot be selected.

**Live:** <https://cconcannon.github.io/big-alta-100k/> (GitHub Pages, served from the `gh-pages` branch).

## Build and run

```sh
pip install numpy scipy pillow rasterio pyarrow shapely pyproj requests   # pipeline (Python 3.11+)
python3 pipeline/build.py --km 0 98.65     # whole course -> data/out/ (downloads cached in data/cache/)
npm install && npm run build                # -> dist/index.html + dist/data/
npm run serve                               # http://localhost:8642 (strict CSP (content security policy) header, like the host)
```

`dist/` is a plain static folder with relative paths and no external requests, so it can be hosted anywhere.
`tools/deploy_pages.sh` commits the current `dist/` (plus `.nojekyll`) to the `gh-pages` branch and pushes it;
GitHub Pages serves that branch's root. Run `npm run build` first. The published data includes the GPS track,
timestamps and heart rate from `data/raw/strava_streams.json`.

* The current whole-course build is about 264 files, about 127 MiB in `dist/`; the download cache in
  `data/cache/` is about 7.9 GB.
* Builds are idempotent: every output lives on a fixed global grid, existing blocks are skipped, and the
  manifest is rewritten each run by scanning `data/out/`. `course.json` is rebuilt whenever the raw streams,
  `track.py`, `overrides.py`, `manual_*.py` or `approved/*.json` change (hash in `data/out/course.stamp`).
* `build.py` options: `--km A B` (required) range to build; `--force` rebuild blocks that already exist;
  `--force-since T` resumable forced rebuild of every output older than T (ISO time such as
  `2026-12-17T18:00:00Z`, or unix seconds; re-run with the same T to resume); `--force-course` rebuild the
  map-matched track; `--stage mid` (far + mid blocks + street lights only) or `--stage near` (near blocks +
  features only), default `all`; `--shard I N` build only near blocks k with k mod N = I, for parallel builds
  over disjoint blocks (far, mid and stars are built in shard 0 only). Only a complete, unsharded `--stage all`
  run builds landmark data and records its km range as built.
* `python3 pipeline/features.py --relevel` rewrites only the water polygons of every existing near `f.json`
  (levels from `terrain.lake_level`), leaving vegetation and buildings untouched.
* `python3 pipeline/forest.py near_m04_p02 … | --km A B [--floor]` rebuilds the features of the listed blocks
  only (`--floor` also rebuilds their near colour, which carries the under-canopy floor colour).

Checks (need Playwright installed globally, not a project dependency, and `ffprobe`):

```sh
npm run test:astro                 # sun position table
node tools/shots.mjs               # standard screenshot set -> verification/shots/ (also --quick, --only a,b, --views "name:t:cam:yaw:pitch:light;...")
node tools/shots.mjs --km 0.9,19.9,57.4 --out verification/tmp/km   # race-light chase + first-person shots at those km
node tools/verify.mjs              # standing checks over the built range, 20 s 720p export across a block boundary + ffprobe
node tools/verify.mjs --km 40 60 --step 1 --skip-export   # the same checks sampled over any stretch
node tools/verify.mjs --km 0 98.65 --step 2 --sweep --skip-export --skip-playback   # + 480x memory sweep
node tools/ui_shots.mjs --km 19.88 # desktop (timeline tooltip, export dialog), phone portrait, no-WebGL message
python3 tools/registration.py      # top-down bridge/track registration -> verification/registration.jpg (also --sites, --km A B)
python3 tools/qa_track.py          # audit of the course line and the ground under it -> verification/qa_track.json + verification/qa/track_*.jpg
python3 tools/qa_tiles.py          # tile audit (seams, height holes/spikes, water mask, trail bench) -> verification/qa_tiles.json + contact sheets
```

`qa_track.py` tabulates the line per 100 m (lateral offset from the raw GPS, device grade against line grade,
cross-slope, steps in the DEM (digital elevation model), spikes, node-spacing jumps, unmatched stretches, curvature) and flags each against the
thresholds stored in the JSON; it rebuilds the track diagnostics (`verification/tmp/track_debug.npz`) if they are
missing or stale, or with `--rebuild`.

`verify.mjs` options: `--km A B` (default: the built range), `--step S` km between samples (default 0.5; each
sample settles and renders both cameras), `--params "unlock=1"` extra page
parameters, `--sweep` (three passes at 480× over the range, then back to the start; `renderer.info.memory`,
resident blocks and feature blocks must return to the baseline), `--skip-export`, `--skip-playback`,
`--export-seconds N`. Results go to `verification/verify.json` (default range) or
`verification/tmp/verify_kmA-B.json`. `shots.mjs` also takes `--speed N` (camera smoothing depends on the
playback speed; default 5) and `--params`.

Deep links and dev query parameters: `?km=36.2&cam=first&speed=5&light=race` (also `t=` race seconds,
`yaw=`, `pitch=`, `skip=1` skip stops, `test=1`, `autoplay=0`). `?unlock=1` (dev) opens every
stretch of the timeline that has near tiles, whatever `built_km` says; `?unlock=all` opens the whole course on
coarse terrain where tiles are missing. `node tools/build.mjs --scan` (dev) also ships tiles that are on disk
but not yet in the manifest (a data build in progress), so `?unlock=1` can preview them.

`window.BA` (automation API, `src/main.js`): `ready`, `seek(t)`, `seekKm(km)`, `play()`, `pause()`, `setSpeed(x)`,
`setCamera(m)`, `setLook(yaw, pitch)`, `setLightMode(m)`, `setSkipStops(on)`, `jumpAid(dir)`, `stops()`,
`getState()`, `renderOnce()`, `settle(ms)`, `exportVideo(opts)`, `decodeLights`, `app`, `debug.setSunTime(t)` (dev).

## Controls

Playback starts at **5×** (1 s of wall time = 5 s of race). Space play/pause · ←/→ seek 10 s (Shift: 2 min) ·
↑/↓ speed 1× … 480× · `[` / `]` previous / next aid station · S skip aid-station stops · C camera ·
L race/day light · H hide HUD · F fullscreen · R recentre · drag to look (chase: orbit) · wheel/pinch zoom.

The top bar names the current segment. The timeline is the elevation profile of the whole 98.65 km with the
eight segments as bands along its top (numbered), aid stations as white ticks, sunrise (07:10:58) in gold and
the finish flag; hover it for km, clock time and place, click or drag to seek.

**Stops** are derived from the 1 Hz `moving` stream (`Course.computeStops`): contiguous not-moving runs of at
least 45 s, merged when within 30 m along the course (six stops, 22 min in all). While stopped the runner stands
in an idle pose, the camera holds the arrival heading and pans to the departure heading over the last 30 % of the
stop, and the HUD shows e.g. "Aid station · Muir Beach · stopped 1:24";
names come from `AID_STATIONS` in `src/segments/index.js` (nearest listed station within 1.5 km). No aid-station
props are drawn (there is no record of what stood there). "Skip stops" jumps over them during playback and in
exports. At the finish (16:58:51) the runner stops, the HUD shows the finish time and playback pauses. While the
near block under the runner is still loading, playback holds and a small "Loading terrain…" indicator shows
instead of running onto coarse terrain; blocks are preloaded along the course ahead (about 25 s of wall time at
the current speed, at least 400 m).

**Export** (Export button): range presets *current segment*, *whole course*, *custom km* or *custom clock
time* range; speed 1× … 480× (defaults to the playback speed); 720p/1080p; 30/60 fps; camera; light; HUD
burn-in; skip stops. The dialog shows the race and video duration, frame count, estimated file size and render
time before starting (the whole course at 5× is about 2 h 12 min of video, ~3.1 GB at 720p30; estimates above
4 GiB are refused), then progress with ETA and Cancel. Frames are rendered offline, each a pure function of its
race time, encoded with WebCodecs and muxed into 16 MiB pages that become Blobs as they fill (the browser can
keep those on disk), so long exports are not held in one buffer. Files are named like
`big-alta-100k_seg03-muir-beach-to-stinson-beach_chase_5x_720p.mp4`. Saving uses the host's `downloads`
capability (requested at boot, never awaited by the UI) and falls back to an `<a download>` link. Record live
captures the live view in real time with MediaRecorder.

**Cameras** (`src/engine/camera.js`; every smoothed quantity is an average over the course or over a window of
race time around `t`, so scrubbing and export are exact). Course tangents: the runner's body faces along a
±2 m tangent of the course line, the cameras use a ±6 m tangent (`src/engine/course.js`). *Chase* sits a constant
6.5 m × zoom behind the runner (height 2.6 m × √zoom) along the mean direction of the trail behind it: node
tangents from 4 m ahead back to where the line first gets 0.6 × that distance from the runner, averaged as
unwrapped angles weighted toward the runner, so a hairpin turns the view the way the runner turned. That heading
is averaged over a centred race-time window (σ = 0.6 s of wall time, at least 0.8 s); from 20× to 100× it blends
toward a time-smoothed course heading. At stops and at the finish it holds the heading from 2 s before arrival
(ramping in and out over max(4 s, 2 s of wall time)). Where terrain blocks the line of sight it alternately raises
the orbit and pulls in; it stays at least 0.8 m above the ground. Under forest canopy (cover from
`features.canopyCover(x, z)`, phased in between 0.2 and 0.4) it stays within 3 m of the centreline and below 5 m
above the ground. It looks 4 m ahead of the runner; at stops and on portrait screens it aims closer to the runner,
and portrait screens back off by up to 35 % so the runner sits between the compact HUD and the transport bar.
*First person*: eye 1.62 m above the runner, no roll; heading is the mean of course tangents over a window
ahead that grows with playback speed, where tangents turned 150° or more from the runner's own (the far leg of a
hairpin) get 3 % weight, then smoothed over a centred time window (σ = max(0.6 s, 0.35 s of wall time)); same
hold at stops and the finish; pitch follows the slope ahead; head bob only below 4× and not when standing.

Light modes: **Race light** (default) is the real sun for each instant. **Daylight** puts a fixed
10:30 PDT sun in the sky for inspecting scenery and is labelled as not race-accurate.

## World frame

UTM zone 10N (NAD83, EPSG:26910) relative to `E0 = 540000, N0 = 4200000`:
`x = E − E0`, `y = elevation (m, NAVD88 ≈ MSL)`, `z = −(N − N0)`. So +x is grid east, −z is grid
north. Grid north differs from true north by the convergence `γ = atan(tan(λ − λ0) · sin φ)`
(≈ +0.32° here: true bearing = grid bearing + 0.32°); the sun, stars and the HUD compass include it. Conversion: `src/engine/geo.js`
(Krüger series on GRS80, round-trip exact to < 1 mm) and `pipeline/common.py` (pyproj).

## Architecture

```
pipeline/            Python, produces data/out/ (deterministic global tile grid)
  build.py           CLI: course -> stars -> far -> mid (+lights) -> near (+features) -> landmarks -> manifest
  common.py          world frame, grid constants, height encoding
  track.py           GPS 2 m resample, Viterbi map-match to Overture paths, stop holding, DEM heights, surfaces, spans
  overrides.py       elevation / position / surface spans, auto gully fills, approved line for km 0-10.4
  manual_south.py    hand-checked spans for km 10.4-57.4; manual_north.py: km 57.4-98.65
  approved/          seg01_line.json: the signed-off course line for km 0-10.4
  sources.py         DEM 10 m (3DEP) + lidar 1 m, NAIP, Sentinel-2, WorldCover, canopy height, Terrarium tiles
  overture.py        Overture Maps queries (cached)
  terrain.py         height/colour blocks, water mask and lake levels, track burn-in, NAIP->S2 colour match, ghost-bridge inpaint
  features.py        per near block: vegetation (forest.py), buildings, inland water -> f.json
  forest.py          tree placement and species, shrubs, understory, trail corridor, canopy cover, floor colour
  lights.py          street lights along Overture roads per mid block
  stars.py, landmarks.py
src/
  main.js, ui.js     app, render settings, window.BA API, HUD, transport, timeline
  astro.js           NOAA/Meeus sun, GMST, IAU-1976 precession, equatorial -> world matrix
  engine/            terrain.js (CDLOD, trail surface map), decode.js + loader_worker.js (block decoding),
                     sky.js + atmosphere.js (sky, LUT), sunshadow.js (horizon maps, shadow map), postfx.js,
                     lighting.js, runner.js, camera.js, course.js, landmarks.js, features.js, geo.js, export.js
  shared/            water, city lights, beacons, trees, buildings, footbridges, structure material, SF skyline
  segments/          seg01_headlands.js + seg01_bridge.js, seg02_rodeo.js … seg08_marinwood.js, index.js registry
tools/               build.mjs (esbuild), serve.mjs (CSP), shots.mjs, verify.mjs, ui_shots.mjs, pw.mjs (Playwright
                     loader), test_astro.mjs, registration.py, qa_track.py, qa_tiles.py, qa_img.py, wt.sh (git worktree setup)
```

**Terrain.** One instanced draw of 33×33 vertex patches, CDLOD (continuous distance-dependent level of detail)
quadtree with 14 levels (leaf 32 m, 1 m vertex spacing near the eye) and vertex morphing, so there are no cracks.
The vertex shader samples heights from three levels (near and mid texture arrays, one far texture) and blends
across block seams; `Terrain.heightAt` runs the same sampling on the CPU, so the runner, camera and landmarks sit
exactly on the rendered surface. The fragment shader adds procedural grass/flower/dirt/gravel/asphalt/rock detail
within 140 m, guided by a path-coverage mask (Overture paths + the course) and a 1 m trail
surface map around the runner (surface code, lateral offset and along-track distance; tread edges from a filtered
distance field; at stops the tread is drawn as one straight piece). Blocks are decoded in Web Workers into a fixed
number of slots (8 near, 6 mid), nearest first to weighted focus points (the runner,
points ahead along the course, 300 m behind, the camera); a slot whose block is no longer wanted is reused.
Normal and colour textures are kept on the GPU only: their storage is allocated once and each block is copied into
its layer as it arrives (`gpuPut` in `terrain.js`), then the decoded arrays are dropped. Heights stay on the CPU too,
for `heightAt`, and each near block keeps a 512² average of its imagery for the ground-bounce estimate (`albedoAt`).
Leaving three.js to hold a CPU copy of every layer cost about 280 MiB of page memory.

**Trail** (`pipeline/track.py`). The GPS is resampled to 2 m nodes and map-matched (Viterbi) to Overture paths and
roads within 30 m (never motorways, trunk roads or rail), with a GPS error of 3 m in the open and up to 9 m under
canopy; repeated passes over the same ground are kept on the same line. Matches are dropped where, on open ground,
the line stays more than 5 m from the GPS for more than 60 m (misdrawn map line), or where the map line is much
shorter than the distance run (switchbacks missing from the map); there the GPS shape is used, shifted to meet the
matched line at both ends. At each stop the GPS knot is replaced by a clean line (`hold_stops`): two smooth legs
to the standing point (median position while stopped) and a short straight shuffle, re-timed over up to 80 m so the
ground speed stays within 1.3× of the watch's; out-and-back stops turn at the standing point. Then the manual
position spans of `overrides.py`, `manual_south.py` and `manual_north.py` are applied, and km 0–10.4 is replaced by
the frozen, hand-checked line in `pipeline/approved/seg01_line.json` (blended into the automatic line over its last
60 m; `APPROVED_CORRECTIONS` lists the one place where the automatic line is used inside it). Heights come from the
DEM (GPS altitude is ignored; it differs from the DEM by between about +2 and +60 m, median per 10 km), more
strongly smoothed on steep side slopes. Elevation spans: Overture `is_bridge` → `deck`, `is_tunnel` → `linear`,
narrow dips 1–4 m deep and up to 30 m long → `fill` (small creek crossings), plus manual spans; inside a span the
runner follows the span profile, elsewhere `heightAt`. Single-track steeper than 33 % over at least 16 m becomes
steps (after km 10.4); manual surface spans come last. The line is burned into the near heightfield as a
cross-sloped bench of the surface width (road 5 m, fire road 3.6 m, single-track 1.3 m, steps 1.5 m, boardwalk
1.8 m).

**Vegetation** (`pipeline/forest.py`, `src/engine/features.js`, `src/shared/trees.js`). Ten tree species (coast
redwood, Douglas-fir, bay/tanoak, madrone, coast live oak, red alder, arroyo willow, eucalyptus, Monterey cypress,
Monterey pine) and five shrub/understory types (coastal scrub, chaparral, ceanothus, sword fern, huckleberry/hazel).
Trees are placed from the Meta/WRI 1 m canopy height model (CHM): every canopy-height maximum is kept as a stem and
the rest of the canopy is filled with jittered grids whose spacing follows canopy height (3.5–11 m); heights come
from the CHM, species from height, DEM slope, aspect, topographic position, distance to streams, NAIP (USDA aerial imagery) colour and
WorldCover. East of 122.545° W (the Headlands) only CHM maxima are used, with the planted windbreak species.
Sub-canopy trees are added under tall closed forest within 140 m of the course, shrubs within 60 m and understory
within 32 m. Beyond 170 m from the course interior canopy is thinned (keep probability (170 m / d)², crowns
widened); edge and ridge trees are always kept. Trail corridor: trunks at least 2.5 m from the centreline, and
foliage within 3.5 m of it kept at least 6 m above the corridor ground (lifted in the vertex shader from per-tree
trail records). Each block also stores a 128×128 canopy-cover grid and bakes an under-canopy floor colour into its
near colour. At runtime there is one InstancedMesh per species and level of detail for the whole scene (trees:
detailed ~250–700, mid ~40–90, far 6–20 triangles; shrubs: two levels), so at most 10 × 3 + 5 × 2 draw calls. The
partition is recomputed when the camera pose, snapped to 8 m and 1/16 turn, changes; a view cone culls cells beyond
40 m. Detailed trees reach at most 55 m and stop at 200 k triangles or their instance budget (320 per species); mid
trees stop at 200 k triangles, their instance budget (2,200 per species) or 900 m; beyond, out to 3.2 km, trees are thinned so that about 9,500 remain
(edge and ridge trees first); shrubs reach 150 m. These triangle, far-tree and shrub budgets are base values; the render settings multiply
them by 1.3 (`veg`). Only plants that can shadow the shadow-map frustum go to the shadow pass.

**Footbridges** (`src/shared/footbridges.js`) are built from course spans of kind `footbridge`: a plank deck on two
stringers along the course line (deck width from the span), posts about every 2 m and two rails a side, built
within 450 m of the runner. **Buildings** (`src/shared/buildings.js`) are Overture footprints per near block, set on
the lowest ground under them, with Overture height (or floors × 3.3 m, or an estimate from the area), Overture roof
shape where given (otherwise ridged gable/hip roofs on small near-rectangular footprints, flat on large ones), roof
colour from NAIP, windows lit at night and glazed by day; the historic Army posts of the Headlands are drawn as white
clapboard with red pitched roofs. Inland water is drawn as polygons at each lake's level.

**Light.** Physical units throughout: the sun in lux, the sky in cd/m² from a CPU single-scattering
atmosphere (Rayleigh, Mie, ozone with the Chappuis band in the red channel, Earth shadow) with a multiple-scattering
term and a twilight skylight fill (each air parcel lit isotropically by the sky irradiance, which gives the blue
Earth-shadow band and the Belt of Venus). It is computed into a 64×48 lookup table (LUT), quantised to 0.05° of
sun altitude so results are deterministic. Stars come from the Yale Bright Star catalogue (V ≤ 6, 5080 stars), with
extinction and blackbody colour, rotated by local sidereal time and precession.
*Shadows* (`src/engine/sunshadow.js`): terrain horizon maps, computed on the GPU by marching the streamed
heightfield toward the sun azimuth (0.5° bins, blended), in a fine region of 3 km and a coarse one of 24 km around
the runner; the sun is soft over its 0.53° disc, and a sky-visibility term from the same horizons darkens valleys.
They are on from 1° below the horizon. Trees, buildings, footbridges and the runner cast shadows through a three.js
sun shadow map centred ahead of the runner and texel-snapped; built-in materials are patched so the sun is also
gated by the terrain horizon. Each region keeps its three maps (two azimuth bins and sky visibility) as tiles of
one render target, so receiving shaders bind two horizon textures, not six.
*Canopy*: tree crowns hide 70 % of the sky from a point under full cover and pass on 6 % of the horizontal direct
sun as yellow-green diffuse light; cover comes from the blocks' canopy-cover grids.
*Exposure* is a function of scene illuminance with a perceptual key. The terrain-horizon sunlight and canopy cover
are averaged along ±120 m of course; under canopy the eye meters a log-average of open ground and shade (weight
0.85 × cover²). By day a local adaptation pass compresses luminance about the key (exponent 0.74; off at night and
in twilight). While the headlights are on, adaptation is set by the lit ground (0.25 cd/m²). The sky and
stars use a partially dark-adapted exposure so twilight and stars stay readable. The final pass desaturates dim
tones (mesopic vision) at night and in twilight; bright lights keep their colour; then the ACES filmic tone curve, sRGB encoding and
dither.
*Night look (styled on request, not measured):* before dawn the scene is lit as if by a full moon and the runner
carries headlights like a car's low beams. The real moon that morning was a two-day-old crescent, below the horizon
until after sunrise, and a real trail lamp lights a small pool, so both are deliberate departures from the "as it
was" rule the rest of the lighting follows. The moonlight is a key light from the south-west (2.8 lux on a facing
surface, no shadows, no disc in the sky) plus 1.2 lux of fill on top of the 0.5 lux night fill, and a faint blue lift
of the sky: about ten times true full-moon light, because the exposure adapted to the headlights would show the real
0.25 lux as black. The headlights are a fan about ±35° wide and ±17° tall with a brighter core on the axis, falling
off as r^−0.65 out to 220 m, so the ground far ahead is lit about as well as the ground a few steps away. The beam
is aimed along the slope of the trail and about 7° down, like a car's lights, not with the nod of the runner's head,
so the core lands some 12 m ahead on climbs and descents alike; there is no visible volumetric cone (clear air). The terrain, structure and water shaders evaluate the
beam themselves, and three.js materials get the same pattern through a patched spot light, in both camera modes.
Headlights fade out between a sun altitude of −5° and −2.5°, the moonlight between −8° and −2°
(`src/engine/lighting.js`).

*Render settings* (`RENDER` in `src/main.js`). There is one set, used on every device: no quality option, no
`?quality=` parameter and no automatic reduction, on request ("high all the time"). A device that cannot keep up
shows a lower frame rate, not a simpler or softer picture.

| | |
|---|---|
| sun shadow map | 4096² over 180 m (limited to the device's largest texture) |
| horizon maps (fine / coarse texels) | 1024² / 512² |
| MSAA (multisample anti-aliasing) | 4× |
| bloom levels | 5 |
| procedural ground detail | 140 m |
| vegetation `veg` factor | 1.3 |
| terrain | 8 near and 6 mid blocks loaded, mid colour at full resolution, finest mesh ring 100 m |
| resolution | the window's, at up to 2 device pixels per CSS pixel |

**Golden Gate Bridge** (`segments/seg01_bridge.js`). It is anchored on surveyed tower centres
(N 37.82551,−122.47931; S 37.81402,−122.47799: 1280 m main span). NAIP is not used for
alignment because relief displacement shifts the tower tops about 80 m east in the imagery. Modelled parts:
* towers 227 m above water, with stepped legs, portals, bracing and Art Deco fluting;
* deck with camber, stiffening truss, railings and sidewalks;
* main cables (sag 144 m) and suspenders every 15.24 m;
* north side span 343 m, pylon/anchorage, and the north approach viaduct (steel truss on steel
  bents founded on the terrain) to the Vista Point abutment;
* south side span and piers;
* roadway lamps with water reflections, red aviation lights, tower floodlighting, and shader-driven
  two-way traffic (a pure function of `t`).

The ghost bridge in NAIP is masked and inpainted on land, swept east by 0.6 m per m of height.

**Sir Francis Drake Boulevard bridge** (`segments/seg06_glen.js`, km 73.1–73.2): Overture centreline, deck
heights from the lidar ground at the two abutments, 13 m wide (asphalt in NAIP), a 1.2 m slab with 0.8 m parapets on plain two-column bents (the real pier positions are not in the data: the bents are evenly spaced and kept clear of the course).

## Data format (`data/out/`, copied to `dist/data/`)

| file | content |
|---|---|
| `manifest.json` | version, grid constants (`near`, `mid`, `far`), `height_enc`, block lists (near: `f` = has features; mid: `lights` = count), `built_km`, `landmarks` |
| `course.json` | track every 2 m (x, z dm, y cm; delta-encoded), `surf` string (`p` paved, `f` fire road, `s` single-track, `t` steps, `b` boardwalk), `names` `[d0, d1, trail]`, `spans` (`d0`, `d1`, `mode`, `kind`, `w`, `note`, `y0`, `y1`), 1 Hz streams (dist, hr, cad, vel, grade, moving; delta-encoded, `stream_scale`) |
| `stars.json` | `[ra°, dec°, V, B−V-derived K]` |
| `terrain/far.{h.png,c.jpg}` | one 163.84 km block, 1025² heights at 160 m, 2048² colour at 80 m |
| `terrain/mid_X_Z.{h.png,c.jpg,lights.json}` | 16.384 km blocks, 513² heights at 32 m, 2048² colour at 8 m; street lights as `{n, b64}` = base64 little-endian Int16 quads `[x·2, z·2 (block-centre relative), y·4, intensity \| warmth<<8]` (manifest `lights` = count, 0 = no file) |
| `terrain/near_X_Z.{h.png,c.jpg,m.png,f.json}` | 2.048 km blocks, 1025² heights at 2 m, 2048² colour at 1 m, path mask, features |
| `landmarks/*.json` | per-landmark data (`skyline_sf.json`: SF skyline footprints) |
| `ranges/*.json` | km ranges built so far (merged into `built_km`) |

Heights are 16-bit greyscale PNG with `h = v / 40 − 50` (2.5 cm steps, −50 … 1588 m). Block names use
the global grid index (`p02`/`m01` = +2/−1), so blocks built for any km range never collide. Each block is
built once and reused by every range that needs it.

Feature files (`f.json`, `v: 3`; the runtime still reads versions 1 and 2): `buildings` (footprint `p` in dm
relative to the block, base `y` and height `h` in dm, `roof`, roof/wall colours `rc`/`wc`, `name`, `cls`), `water`
(polygon in dm, level `y` in cm), and vegetation: `tz`/`sz` = base64 zlib-deflated planar arrays of trees (`tn`)
and shrubs (`sn`) sorted into 32 m cells (offsets in 1/8 m, packed height / crown radius, species code and flags:
forest edge, ridge, sub-canopy, trail record; ground height is taken from the terrain), `species` /
`shrub_species` code strings, `trail` corridor records, and `cc` = `ccn`² (128²) canopy cover bytes. The format
notes are at the top of `pipeline/forest.py`.

## How to add a segment

All eight segments exist; to extend or rework one:

1. Build its data: `python3 pipeline/build.py --km A B`. This adds near blocks within 520 m of the
   course and mid blocks within 12 km, and widens `built_km` in the manifest. Add any landmark data
   builders to `BUILDERS` in `pipeline/landmarks.py`.
2. Check the track (`python3 tools/qa_track.py`, `python3 tools/registration.py --km A B`, or the timeline
   profile). Add elevation, position or surface spans to `pipeline/manual_south.py` (km 10.4–57.4) or
   `pipeline/manual_north.py` (km 57.4–98.65), each with a note on what was seen; formats are documented in
   `pipeline/overrides.py`. Spans from Overture `is_bridge` / `is_tunnel` and gully fills are added
   automatically; km 0–10.4 is frozen in `pipeline/approved/seg01_line.json`.
3. Edit `src/segments/segNN_<name>.js`, exporting
   `segment = { id, name, km: [a, b], places: [{km: [a, b], name}], landmarks(ctx) { return [...] } }`.
   * Each landmark is `{ id, lat, lon (or world x, z), viewRange, create(ctx) -> Object3D, update?(obj, st) }`.
   * Landmarks are created lazily when within `viewRange` and disposed beyond 1.25× that.
   * Reuse `shared/` pieces: `structMaterial` for lit or floodlit structures, `buildBuildings`,
     `beacon`/`pattern` for navigation lights, `Water.addPolygon`, `lightPoints`.
4. Register it in `src/segments/index.js` and run `npm run build && node tools/shots.mjs --km <km list>`.

Only file types the artifact host serves may be emitted (`tools/build.mjs` fails otherwise): html, css, js, json, png, jpg, webp, mp4, webm, … — no .bin/.dat/.glb/.ktx2/.hdr/.exr.

Budgets: full course ≤ ~400 files / 150 MiB; each file ≤ 8 MiB (hard limit 32). Per frame (checked by
`verify.mjs`): ≤ 250 draw calls, ≤ 1.7 M triangles (the course peaks at 135 and 1.55 M, plus up to 0.65 M in the
shadow pass).

Graphics limits: every shader must fit what WebGL2 guarantees, not what the test machine offers: 16 texture
units per stage (32 combined), 224 fragment and 256 vertex uniform vectors, and no dependence on optional
extensions (float textures are sampled with nearest filtering only; iPhones have no `OES_texture_float_linear`).
Phones and most desktop drivers offer exactly 16 units per stage, while the software renderer used by the tools
offers 32, so a program over the limit links in every check here and then leaves its objects out on real hardware.
The terrain fragment shader is the tightest at 13 units. `verify.mjs` measures per-stage use of every program
(`webgl2_guaranteed_limits`) and fails anything over. On the page, a shader the driver rejects or a lost context
shows a notice, and the Help panel lists the driver, its limits and the message.

## Data sources

USGS 3DEP 1/3″ DEM and 1 m lidar DEMs (CA_NoCal_Wildfires_B5b_QL1_2018 for Marin,
CA_SanFrancisco_B23); AWS Terrain Tiles in Terrarium encoding (far block, and DEM no-data in mid blocks); USDA NAIP
imagery; Copernicus Sentinel-2 L2A (scenes of 2026-03-24, used to colour-match NAIP to race week); ESA WorldCover
2021; Meta/WRI global canopy height; Overture Maps release 2026-12-16.0 (transportation, buildings, water, places
and land features for HUD place names); Yale Bright Star Catalogue. Strava streams of the race (raw input,
`data/raw`).
