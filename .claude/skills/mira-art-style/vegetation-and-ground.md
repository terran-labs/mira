# Plants, trees and rocks, and the ground they stand in

Open this for anything that grows, lies or is rooted. This is one of the owner's strongest wishes, so it gets a file of its own.

> As you're preparing the style guide, note that vegetation needs to blend as absolutely smoothly as possible into the surrounding terrain environment. I love it when vegetation glows, but I don't love it when the bark of glowing trees fails to match the terrain they are planted in.

## Where the code stands today

Checked in the code on 24 December 2026, twice, by two readers. It was not checked by looking at every plant in every world.

- **The blend exists and is good.** `src/world/terrain/vegBlend.ts` (`terrain.vegBlend`, #330) works on the principle that a root is the ground: at its foot a plant is exactly the terrain's colour and roughness, and its own colour arrives up a short curve. The plant sits on the slope, sinks a little and leaves a soft round shade.
- **Grass and low cover use it** (`groundcover.ts`). Seabed plants take the bed's colour, roughness and normal in their own code (`SeabedLife.ts`). Mars pebbles and cave rock read the ground's colour too.
- **Trees do not.** `trees.ts` fades the foot of every trunk to one brown, `0x493b2b`, on every world, under a fixed bark colour for each species.
- **Nor do** the conifers, the tropical, desert, glacial, Mire and fire plants, the star blooms, the succulent groves or the archipelago ferns. Their shaders never ask the ground its colour.

- **Three plant families glow all over.** The Glacial and Mire shaders start from the same cyan sheen, and the Desert's adds a constant floor of light to every part that carries sap (`biomeFloraMaterial.ts`, line 19).

That is the cause of the complaint about bark, and of the one about glow. The cure is mostly to use what is already there, and #1067 is doing it for trunks.

## The standard

### N15. Everything rooted uses the one ground blend

The owner decided the look: bark must match the terrain a tree is planted in. **The method is New in this guide, for the owner's approval.** Every trunk, root flare, large plant base and rock takes its colour and its value (how light or dark it is) from the terrain under it, read at the point where that vertex stands. Roughness and wetness carry across the same way. Bark never emits.

**This is the standard, not yet the game.** Trunks are being built to it in #1067 (`fix/1067-trunk-foot-ground-blend`). Until that lands, do not copy an existing tree's foot and assume it is right. Extend `vegBlend.ts` and `groundColour` in `src/world/terrain/material.ts`. Do not write a second blend.

- The band grows with the plant: a few centimetres on grass, about one trunk width on a tree, up to the widest point on a boulder.
- The foot follows the ground. Vertices close to it move to the terrain's height, so no edge floats on the downhill side (the "skirt" in Call of Duty).
- Read it per vertex and carry it to the pixels, as the grass does. That keeps the cost in the vertex shader.
- A far version keeps its ground colour, stored once for each plant if the shader is too simple to read it. A blend that vanishes at a distance is a pop.

### N16. The species gives the grain, the world gives the hue

**New in this guide, for the owner's approval.** Bark, stem, moss, litter and rock on a world come from one palette drawn from that world's ground. A pale glacier grows pale, cold bark. Black basalt grows dark, scorched bark. Tint the whole trunk toward a broad, blurred read of its ground, then lay the species' own pattern over it. Family resemblance comes from the pattern, not from carrying the same brown to every planet. What settles on a world settles on its plants and rocks too, by the way a surface faces: frost on the glacier, ash by the volcano, silt in the Mire. Choose leaf colour against that world's sky and ground, at noon and at night.

Test: hide the leaves and the glow. The bare trunk should look as if it grew there.

### N17. Model the foot

**New in this guide, for the owner's approval.** A trunk is not a pole in a lawn. Its foot flares into roots that run into the soil and disappear. Litter gathers on the uphill side. Moss, small plants, grit or snow stand round it, thickest at the trunk. A boulder has soil banked against it and a damp line. No straight line shows where anything meets the ground.

### N18. Groves with open ground between them

The owner decided the look: "You should also do a better job of distributing things into groves with open space in between. This looks like a forest painted with a splatter brush" (#1056). **The method is New in this guide, for the owner's approval:**

- One density value runs from open ground, through a sparse edge and a dense edge, to the inner grove. Slope, water, roads and exposure shape it.
- Undergrowth follows the reverse, so it fills clearings and edges.
- Big things bring their small things: a tree brings its saplings, ferns and fallen branches, a boulder its stones, a stream its pebbles. This happens when the world is built and costs nothing in a frame.
- The same value paints the ground, so a grove stands on forest floor and still reads as a grove past the last drawn tree.
- The heart of a grove is old and crowded, the rim young and thin. Leave views through it, and room to drive.

Alpine leaves most of its ground open (#762).

### N19. One wind, one wake

**New in this guide, for the owner's approval.** Everything that sways reads the same gust pattern, so a gust crosses a field and then the trees. Everything a vehicle can push reads one map of what passed. A few motions, reused with different timing, strength and direction, are enough. Grass has its own gusts and a map of tracks (`groundcover.ts`), sea plants have a wake (`seaWake.ts`), and tropical trees sway on a formula of their own. The older trees do not sway at all (`trees.ts`). Branches turn about the points where they join: twigs follow the branch, branches the trunk. We generate the tree, so we know every one of those points. This is the largest gap in motion today.

Plants bend on joints and keep their thickness. "This giant sea vegetable is flattening itself like a sheet of paper, which looks ridiculous" (#710).

### N20. Distant trees keep their fullness

**New in this guide, for the owner's approval.** To make a far version, drop leaves in a fixed random order and enlarge the ones that stay, so the crown covers the same area (Pixar, 2007). It is worked out when the tree is generated and costs nothing in a frame. A tree must never go bald as you drive away. Round the crown's normals as if it were one soft mass and darken its inside, both stored in the vertices, so that it does not sparkle. Beyond the last shape, use a baked picture from many angles, as the conifers do. Small plants shrink into the ground at the limit of their range; they do not vanish.

### N21. Mostly familiar, partly strange

**New in this guide, for the owner's approval.** In any view most plants look like something a hiker would half recognise, and a few are plainly from another world. The strange ones need the plain ones round them, as Avatar's makers did with ferns. Give a species one odd thing, on a body that could live, with a reason in its world for having it.

## Glow in plants

Bark never emits. Tips, veins, buds and gills do, and their light falls on the bark and soil beside them. The full rule is N14 in [materials-and-textures.md](materials-and-textures.md). The glacier fix (`fix/1056-glacial-groves`, not yet merged) is the first plant shader written that way.

## By night

A plant takes the same night as the ground it stands on (`sky.starlightBrightness`, #715). If the plants read brighter than the land with their glow switched off, their material is wrong. Do not repair it by brightening the ground.

## Rock

Rocks follow N15 and N17, and the stone rules in [materials-and-textures.md](materials-and-textures.md). They sit in the ground, not on it: sunk by about a fifth (a starting figure), heavier end down, grit and damp at the base. The same stone as the nearest cliff.

## Checks before you show it

1. One plant, close, from the side, on the steepest slope it grows on. No gap, no line, no floating root.
2. The same species on two worlds, side by side. Its bark belongs to each.
3. By day, and at night with the glow off, then on.
4. From the air: groves and clearings, not an even scatter.
5. From far to near at driving speed: no change of colour at the foot as versions switch.
