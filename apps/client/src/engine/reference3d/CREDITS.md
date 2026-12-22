# 3D Assets & Scene Library Credits (CC0 1.0 Public Domain)

Everything 3D bundled with **Lumina Drift** is **CC0 1.0 Universal (Public Domain Dedication)**: either an existing CC0 model listed below or original geometry made in code.

---

## 1. Built-in Models (`apps/client/public/figures/*.bin`)
Existing CC0 1.0 works, converted by `apps/client/scripts/figures/build.cjs` (fewer triangles, one small texture, joints renamed to ours).

- **Anime characters and the anime head** — VRoid Studio beta sample models (pixiv). Each file's own licence field says CC0 with commercial use allowed. Copies used: https://github.com/madjin/vrm-samples (`vroid/beta`).
  - `anime_girl_standard` Sendagaya Shino · `anime_girl_petite` and `anime_head` Sendagaya Shibu · `anime_girl_tall` Vita
  - `anime_boy_standard` Sakurada Fumiriya · `anime_boy_lean` HairSample_Male · `anime_chibi_2head` HairSample_Female · `anime_chibi_3head` Vivi (the chibi proportions are ours)
- **Female and male bodies, posable hand** — Quaternius, *Universal Base Characters [Standard]*, CC0 1.0: https://quaternius.com/packs/universalbasecharacters.html
- **Props and statues** — Poly Haven, CC0 1.0: https://polyhaven.com/models. Maker's marks on the camera and the laptop are painted over.
  - `katana` antique_katana_01 (Tal Swicegood) · `camera_prop` Camera_01 (Rajil Jose Macatangay) · `guitar` Ukulele_01 (Joseph Burgan) · `laptop` classic_laptop (Arrangemonk)
  - `bench` painted_wooden_bench, `table` painted_wooden_table, `sofa` sofa_02 (Kirill Sannikov) · `street_lamp` street_lamp_01 (Josh Dean) · `school_desk` SchoolDesk_01 and SchoolChair_01 (Ethan Place)
  - `bar_stool` metal_stool_02, `bookshelf` wooden_bookshelf_worn (Ulan Cabanilla) · `chair` dining_chair_02 (James Ray Cock) · `bed` vintage_day_bed (Aron Łyczek)
  - `marble_bust` marble_bust_01, `horse_statue` horse_statue_01 (Rico Cilliers) · `lion_head` lion_head (Tina) · `cat_statue` concrete_cat_statue (Rico Cilliers, Riley Queen)

## 2. Built-in Procedural Models (`apps/client/src/engine/reference3d/`)
Original geometry made in code for Lumina Drift, CC0 1.0: the block figure, planar head, the remaining props and the geometric primitives. Simple versions of the bodies, hand and props above also exist in code and stand in while a model file loads. The posable cat, car, school bag and umbrella (`cat.bin`, `car.bin`, `school_bag.bin`, `umbrella.bin`) are also made in code, by `apps/client/scripts/figures/own.cjs`.

## 3. Built-in Architectural Scenes (`apps/client/src/engine/reference3d/sceneLibrary.ts`)
- **License**: CC0 1.0 Universal (Public Domain Dedication) — Original procedural modular layouts (1m = 1 unit scale).
- **Included Scenes** (all with decomposable furniture nodes and automatic camera-side wall culling):
  - Japanese Classroom (`jp_classroom`)
  - Modern Bedroom & Study (`modern_bedroom`)
  - City Corner & Outdoor Stairs (`city_corner_stairs`)
  - Cafe Bar Counter (`cafe_counter`)
  - Fantasy Archway & Sanctuary Stairs (`fantasy_arch_stairs`)
  - School Rooftop & Wire Fence (`rooftop_fence`)

## 4. Online CC0 3D Scene Catalog (`apps/client/public/cc0-scenes/index.json`)
The optional on-demand online catalog enforces `license === "CC0-1.0"` and verifies SHA-256 digests before caching assets locally. Referenced open CC0 repositories include:
- **Poly Haven** — https://polyhaven.com/ (CC0 1.0 Universal)
- **Kenney Assets** — https://kenney.nl/assets (CC0 1.0 Universal)
- **Quaternius** — https://quaternius.com/ (CC0 1.0 Universal)

---

### Full License Text Reference
Creative Commons CC0 1.0 Universal (Public Domain Dedication):
https://creativecommons.org/publicdomain/zero/1.0/
