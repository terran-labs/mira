---
name: mira-art-style
description: How anything a player sees in Mira is made and judged. Load before modeling, rigging, animating, texturing, shading, lighting or reviewing any creature, character, vehicle, plant, rock, structure, water, sky or effect, and before capturing frames for approval. Sets the bar, lists what must never ship and names the reference file for each job.
---

# Making things for Mira

## The bar, in the owner's words

> If I could devote an unlimited budget to this, I would want Mira's visuals to look every bit as good as Avatar, but with our own completely unique personality. Given that we have a finite budget, I'm trusting you to do the absolute best we can with what we have.

Avatar is the bar for quality. It is never a design to copy: no blue people, no banshees, no floating mountains. What we take from it is the standard:

- a dense living world, where every view holds something growing, moving or resting;
- plants and animals that belong to their ground, in colour, wetness and shape;
- glow as part of the ecology: small, local, slow, and answering what touches it;
- creatures with weight and intent, whose skin moves over a body.

What makes it Mira: small round planets, each with its own rock, light and palette. Animals that are gentle, clever and a little funny. Machines among them that never hurt them. The owner's words for the style are "whimsical, photorealistic, performant on low-end hardware and artistic as we possibly can given these constraints" (#707). All of it is generated in code, and all of it runs on a phone.

## Read this file every time, then open what the job needs

Paths are in this folder.

| Job | Open |
|---|---|
| Any animal, person or character: form, skeleton, skin | [creatures-and-rigging.md](creatures-and-rigging.md) |
| Anything that walks, looks, breathes or flies | [animation.md](animation.md) |
| Fur, skin, stone, bark, glow, transparency, fire and smoke | [materials-and-textures.md](materials-and-textures.md) |
| Plants, trees, rocks, and where anything meets the ground | [vegetation-and-ground.md](vegetation-and-ground.md) |
| What it may cost, and what to spend first | [performance-on-phones.md](performance-on-phones.md) |
| Before you show anyone | [proof-and-review.md](proof-and-review.md) |
| Why a technique is here, with links | [sources.md](sources.md) |

Then read the section for your subject in [docs/ART-STYLE.md](../../../docs/ART-STYLE.md), which holds the owner's rulings world by world, and [docs/PERFORMANCE-STANDARDS.md](../../../docs/PERFORMANCE-STANDARDS.md). Vehicles also follow `src/vehicles/PATTERN.md`; world code follows `src/world/AGENTS.md`.

**How rules are marked.** A plain rule is one the owner decided, the code enforces or a measurement shows, with its source beside it. A rule numbered N1, N2 and so on is **New in this guide, for the owner's approval**.

## Rules that always hold

1. **Generate it.** Meshes, textures and motion are made at run time from code and a seed. No model files, no downloaded meshes, no shipped bitmaps, unless the owner approves that file by name (`AGENTS.md`).
2. **Nature has no facets.** Rock, plants, animals and hills are smooth, weathered and irregular. The owner, on faceted boulders: "never ever use poly art style for anything" (#821). Sharp planes and crisp bevels belong to monoliths, ramps, bridges and machines.
3. **Nothing suffers and nothing threatens.** "Animals should never show fear" (`src/world/creatures/plan.ts`). They notice, get curious, step aside. Looks are "super playful and explorational ... Not militant or violent or evil looking" (#542).
4. **One skin over a real skeleton (N1).** The owner asked for "proper rigging" that does not "just articulate joints in relation to each other" (#1065). No land animal in the game has this yet. The shared layer for it is being built on `feat/1065-creature-skin`; use that one.
5. **Planted feet do not move.** A foot stands on one fixed point of the world until it lifts (`src/world/creatures/pose.ts`).
6. **Plants, roots and rocks belong to the ground they stand in.** "Vegetation needs to blend as absolutely smoothly as possible into the surrounding terrain environment." Grass does this today. Trees do not yet (#1067).
7. **Glow is small and local.** Tips, veins, a core. Never the whole surface (#1056).
8. **Every transparent mesh declares its place in the water order** in the same change (`src/world/AGENTS.md`; held by `tests/water/transparent-water-sort-736.test.ts`).
9. **Nothing is built in view.** Materials and pipelines are made under the loading cover (`tools/gl-error-probe.mjs`).
10. **Separate levels of detail**, switched whole by distance. Never one mesh thinned.
11. **Fire, smoke, heat and energy are soft volume.** No teardrop sprites, hard cutouts, solid cones or discs, no full-screen flash. A structure's glow fits the structure's shape (`docs/ART-STYLE.md` section 7).
12. **Three previews before a merge** for any rework of lava, fire or smoke, cockpit geometry or a vehicle's transformation.
13. **Everything shares the same air.** Fog and haze come from `src/world/weather/atmosphere.ts` at every level ([distance rules](../../../AGENTS.md#distance-fog-and-occlusion)).

## What good looks like

| Look at | Learn this | Do not learn this |
|---|---|---|
| Mountain goats, family C ("C looks magnificent", #1065) | Form, coat, proportion, ages, face, resting behaviour | Its rig. The neck is one stiff piece and the head another; the long coat hides the joins |
| Manta rays ("Our mantas are the gold standard", #707) | One continuous body, a wave through it, restrained light, almost no cost | Leaving lit animals unlit |
| Rey's boot and shin (#905) | Skin weights shared by two bones, so a seam closes as it bends | The rest of that body, still mostly one bone a part |
| Rey's tail and linen cape ("tail looks excellent", #459) | One tapered form, cloth that hangs with weight | Rewriting a mesh on the CPU for a crowd |
| Weathered granite boulders (#821) | Big rounded mass, joints, lichen, grit at the foot | |
| Grass and seabed plants (`terrain.vegBlend`, #330) | The root is the ground's own colour and roughness | |

## What must never ship

- A neck, limb or tail that reads as a tube pushed into a body. "The first mountain goats had some serious issues with their necks" (#1065).
- Hair or wool drawn as hard flat plates.
- A tree with bark from another planet. "I don't love it when the bark of glowing trees fails to match the terrain they are planted in."
- A plant that glows all over, or plants scattered evenly: "This looks like a forest painted with a splatter brush" (#1056).
- A plant or limb that flattens: "like a sheet of paper, which looks ridiculous" (#710).
- Structures or caves stamped from a template (#819).
- Anything that hovers, sinks, slides, pops or shows its first second of start-up on camera.

## Before you hand over

Answer the self-check in [proof-and-review.md](proof-and-review.md). If any answer is no, the work is not ready. If a cost was not measured, write "not measured".
