# Biome Canon Registry

Last reviewed: 2026-12-25

Every optional geological feature, flora layer, fauna family, people, weather effect, and liquid habitat in Mira is governed by the deny-by-default registry in `src/world/biomeCanon.ts` (#1296).

## Core rules

1. **Deny by default.** `BIOME_CANON` is an exhaustive TypeScript record keyed by all ten stored recipe IDs (`shared/recipes.ts`). An omitted feature ID is denied. Unknown looks return `null` and receive zero optional features.
2. **Permission plus physical suitability.** A generator must hold both canonical permission (`isFeaturePermitted`) and local physical suitability (`localHabitatSuitability`): body class, liquid vs frozen phase, temperature, salinity, depth, vertical clearance, and altitude vs `alpineIceLine`.
3. **Distinct habitats stay distinct.**
   - Open water in sea-ice leads (`ice-lead`) keeps liquid physics for vehicles and cold lead residents, while denying warm or temperate ocean fauna and living coral.
   - Non-living seafloor rock (`geology:benthic-rock`) stays separate from living coral colonies (`geology:benthic-coral`), so Glacial and custom frozen seas never grow living reef.
   - Geothermal discs (`geology:hot-springs`) stay separate from river sources, and drowned or frozen springs/falls never appear as liquid Search targets or liquid waterfall audio.
   - Sealed space-base interiors are managed separately from native outdoors.
4. **Parent world vs merged region.** Stored look 5 (`obsidian`) belongs to `volcanic` (Fire) and stored look 6 (`badlands`) belongs to `ares` (Mars) for display names and links, while keeping independent canon rows so Mars never inherits legacy Badlands water or wildlife.
5. **CI enforcement.** `tests/world/biome-canon.test.ts` runs both an instrumented consultation check and a deny-all policy check across all generators, plus a two-way check between `CAST` (`src/world/creatures/cast.ts`) and `CANON_CAST_FEATURES`.

## Stored recipe matrix

| Look | Recipe ID | World (Region) | Central landform | Grotto variant | Native sea | Key residents & flora |
| :-- | :-- | :-- | :-- | :-- | :-- | :-- |
| 0 | `volcanic` | Fire | `volcano` | `none` | Lava | Fire flora, basalt tortoises, cinder moths, Chime, molten chambers |
| 1 | `desert` | Desert | `summit` | `none` | Warm water | Desert flora, fennec fox, jerboa, warm ocean & desert reef |
| 2 | `alpine` | Alpine | `summit` | `woodland` (legacy only; off on fresh Sierra) | Water / landlocked lakes | Fresh Sierra: conifers, deer, beaver, otter, turtle, loon, raptors, freshwater shoals & pondweed. Legacy Alpine keeps its ocean. |
| 3 | `archipelago` | Tropic | `summit` | `woodland` | Warm water | Tropic canopy & lagoon flora, cascade ferns, living reef, octopus, eels, puffers, whale sharks, jellies/mantas, beach crabs, sky floor |
| 4 | `ice` | Glacial | `summit` | `frost-crystal` | Frozen water + leads | Yeti family & camp, polar bears, Weddell seals, penguins, arctic foxes, narwhals, silver cold-water shoals, native luminous glacial flora, rock seabed only |
| 5 | `obsidian` | Fire (obsidian country) | `volcano` | `none` | Lava | Volcanic ground flora, molten chambers, glass country reserved (`#1093`) |
| 6 | `badlands` | Mars (badlands) | `summit` | `none` | Water (legacy) | Prairie dogs, burrowing owl, legacy water/fords/reef preserved pending migration |
| 7 | `moon` | Moon | `crater` | `none` | None (dry) | Lifeless; burrows only, zero lava or shimmer |
| 8 | `swamp` | Mire | `summit` | `woodland` | Warm water | Mire groves, succulents, star blooms, capybaras, herons, frogs, Waft, warm ocean |
| 9 | `ares` | Mars | `volcano` | `none` | Barren water (`marsOceans`) | Lifeless outdoors; basalt float rocks, dust devils, shield volcano without active lava |

## Review checklist for new biome enhancements

Suggested one-line addition for `AGENTS.md`:
> Every new geological, flora, fauna, weather, or Search feature must register a `BiomeCanonFeatureId` in `src/world/biomeCanon.ts`, pass `tests/world/biome-canon.test.ts` (including deny-all consultation), and state its habitat, allowed/forbidden worlds, legacy behavior, searchability, cleanup path, and positive/negative controls in `docs/biome-canon.md`.

When adding or changing any biome feature, specify:
- **Habitat & physical suitability:** body class, phase, temperature, salinity, depth, clearance, elevation.
- **Allowed and forbidden worlds:** explicit entries in `BIOME_CANON` (empty = denied).
- **Legacy behavior:** how existing saves/revisions behave (e.g. legacy Alpine oceans, legacy Badlands water).
- **Searchability & audio:** what Search and audio expose, and how frozen/drowned states suppress or relabel them.
- **Cleanup path:** how world/sea/ice transitions clear homes, instances, colliders, and caches.
- **Controls:** one positive control and one negative control in `tests/world/biome-canon.test.ts`.
