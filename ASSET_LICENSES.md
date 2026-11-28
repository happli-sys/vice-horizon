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

## Blender Studio — Human Base Meshes 1.4.1

- Source: https://download.blender.org/demo/asset-bundles/human-base-meshes/
- License: CC0 1.0
- The realistic male/female body, hands, feet, eyes and head topology were used as
  the base for eight rigged game character variants.
- Derived game-ready GLBs: `public/assets/characters/*.glb`
- Reproducible build script: `tools/build_characters.py`

## Quaternius — Universal Animation Library

- Source: https://quaternius.com/packs/universalanimationlibrary.html
- License: CC0 1.0
- Used for: professional humanoid idle, walk, jog, sprint, pistol aim/reload/shoot, hit and death animations.
- Source asset: `tools/source/universal-animation-library.glb`
- Retargeted runtime assets: `public/assets/characters/*.glb`
- Retargeting script: `tools/retarget_ual_animations.py`
- The animation data is retargeted onto Blender Studio human meshes; Quaternius character meshes are not shipped.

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
- Poly Pizza and Quaternius were also inspected for CC0 vehicles and characters.
  Their workshop-style models were not used where they would have reduced the
  realistic silhouette/detail of the current road and character assets.
