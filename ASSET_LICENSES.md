# Asset sources and licenses

This project uses open data and open assets. No Rockstar/GTA assets are included.

## OpenStreetMap — South Beach streets, building footprints and parks

- Source: https://www.openstreetmap.org/
- Extracted with the Overpass API from the South Beach, Miami Beach area.
- License: Open Data Commons Open Database License (ODbL) 1.0
- Copyright: © OpenStreetMap contributors
- Data file: `public/data/south-beach-osm.json`
- The game keeps the attribution visible in the pause panel and in the start-screen footer.

## Poly Haven — PBR surface textures

- Source: https://polyhaven.com/
- License: CC0 1.0
- Used assets:
  - Aerial Asphalt 01 (road wear, cracks and aggregate)
  - Worn Patterned Pavers
  - White Stucco 02
  - Exterior Wall Cladding 03
  - Aerial Beach 01
  - Aerial Grass Rock
  - Denim Fabric 05 normal map
  - Cotton Jersey normal map
  - Brown Leather normal map
  - The Sky Is On Fire 1K HDR environment
- Runtime texture files: `public/assets/textures/` and `public/assets/textures/road/`.
- Runtime HDR file: `public/assets/hdri/the_sky_is_on_fire_1k.hdr`.
- Character normal maps used during Blender authoring are in `tools/textures/`.

Specific Poly Haven asset pages:

- https://polyhaven.com/a/aerial_asphalt_01
- https://polyhaven.com/a/the_sky_is_on_fire

## Quaternius — Ultimate Modular Men

- Source: https://quaternius.com/packs/ultimatemodularcharacters.html
- License: CC0 1.0
- Used for the playable protagonist wardrobe and all background NPCs: six
  modular looks with embedded idle, walk, run, gun, punch, hit and death
  animations.
- Runtime assets: `public/assets/characters/player/*.glb`
- Preview renders: `public/assets/characters/player/previews/*.png`
- The game maps the pack's humanoid action names onto its existing locomotion
  state machine, recolors accent clothing materials at runtime, and merges each
  body-region primitive set into a single vertex-colored skinned mesh.

## Quaternius — Universal Animation Library

- Source: https://quaternius.com/packs/universalanimationlibrary.html
- License: CC0 1.0
- Retained for legacy NPC animation and as a reference animation source.
- Source asset: `tools/source/universal-animation-library.glb`
- Retargeting script: `tools/retarget_ual_animations.py`

## Open-source code

- Three.js — MIT
- Vite — MIT
- three-player-controller — MIT; used as an architecture reference for animation state, locomotion blending and two-bone foot IK planning (https://github.com/hh-hang/three-player-controller)
- ComfyUI-Fisher-Pose-3D — MIT; its Pose Studio joint-drag, two-bone IK and orbit-framing ideas were adapted for the in-game Pose / Camera Studio. No ComfyUI nodes, Python inference code or third-party character assets are bundled (https://github.com/han-kinn/ComfyUI-Fisher-Pose-3D)
- Meshopt / glTF-Transform components bundled with Blender — MIT-compatible
  open-source implementations.
- Bayhaven (Fablestar Games) — MIT; studied as a design and performance reference for
  a browser open-world crime game. No Bayhaven source code or art assets are copied
  into this project (https://github.com/fablestar/bayhaven).
- Mist-Locked Gate / `guizang-game-skill` — not used as a source or asset dependency.
  The public demo and AGPL repository were reviewed only for workflow and visual
  direction; its art, audio, text and code are not redistributed here.

## Research notes

- `world-explorer` (MIT) was evaluated as a real-world streaming-city reference.
  It was not vendored; this project keeps the game deterministic and lightweight
  with a local OSM extract instead.
- Quaternius was selected for the playable protagonist because its modular
  outfits, shared rig and embedded animation set support a deterministic
  in-game wardrobe without introducing third-party runtime services.
