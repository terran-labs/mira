# Generate it at run time, or load a prepared mesh

Open this before you model a new type of anything: the first goat, the first bird, the first bridge. It is the modeler's job to find out which route gives the better result and to recommend one. Owner's direction, 24 December 2026 (#1065).

A **generated** mesh is built by our code on the player's device. A **prepared** mesh is made earlier, on our machines, and the player downloads the result.

## Where to start

**Start by generating.** It arrives in the first download as a few kilobytes of code, a player can change it with a seed or a slider, and there is no second file to keep in step with the design. That is the starting point for each new type of entity. It is not a ban on the other route. If a prepared mesh looks clearly better where players will see it, say so and show it.

Two things do not move:

- **Any mesh we load is made by us,** by our own scripts or our own hands. No downloaded, bought or scanned mesh, ever, and none used as a base to sculpt over or bake from.
- **The owner decides.** You run the test and recommend. A new model file ships only after the owner approves that type by name, because it changes the build rules in `AGENTS.md`.

## Vehicles are already decided

**Generated vehicles stay generated except for Cyber (#1833)** (owner, 24 December 2026, #1065). Players are to build their own vehicles from scratch one day, and customise the ones we have. A vehicle made from parameters can take part in that. A prepared file cannot.

- The head to head below does not apply to these vehicles. Do not recommend a loaded mesh for one.
- Put the effort into the shared vehicle skin system (`src/vehicles/skins/`) and its parameters wherever you can, so that the next vehicle, and later a player's own, gains from it too.
- Omega keeps its five approved parts. Cyber has approval for a prepared body, staged outside the build until visual review.

## What each route buys and what it costs

| | Generated on the device | Prepared and loaded |
|---|---|---|
| **Look** | Whatever code can shape in the time the loading cover allows, on a phone's processor | Hours of work a phone could never do: a sculpt of millions of triangles reduced to thousands, shade and fine relief baked from it, combed hair, skin weights solved and then corrected by eye |
| **Bytes** | Code only. The generator for Omega's first body was 12.8 KB compressed (#585) | Our truck files run at 9 to 24 KB for each 1,000 triangles, before any skin weights or pictures |
| **When it is asked for** | Never. It is already there | When the player first needs it, under cover. A slow or failed download needs an answer |
| **First frame** | Costs processor time, which grows with ambition. A worker thread can take it off the main one | Costs waiting on the network, then unpacking |
| **Frame cost** | The same triangles cost the same | The same, unless baked relief lets you draw fewer |
| **Memory** | The mesh, plus any texture painted at load | The mesh, plus its pictures. For scale, Alpine's phone texture pack takes 1.33 MB (#762) |
| **Player changes it** | Any parameter: seed, age, build, horn length | Colour, dirt and wetness as usual. Shape only through bone lengths and the alternate shapes you ship, and each of those adds bytes |
| **Variety** | Every individual can differ | One file is one individual. A herd needs several, or shape targets |
| **Levels of detail** | Made together from the same numbers | Each level is shipped. A tool with time to spare can make better far versions |
| **When the design changes** | Edit a number and reload | Run the script again, look again, ship again, and keep the attachment points in code in step |
| **Rights** | Ours | Ours only if we made it. The script that made it is checked in, so that it can be made again |

**The file is not what makes a mesh better. The extra work is.** The same shape looks the same by either route. So ask first what your generator lacks. If it lacks *time*, a worker thread or a leaner method may be enough. If it lacks a *method* (sculpting, solving weights, baking), a prepared mesh may be the answer.

## Three routes in between

Try these before you choose an end.

1. **Our generator, run early.** The same code runs on our machine with a far larger budget and ships its result as compact data. We keep the seed and the design in one place and gain the offline work. Shape is then fixed for each file.
2. **Generated body, small loaded layer.** The mesh stays generated. Only what code does badly is loaded: baked relief and shade, or corrections to the skin. Alpine rock works this way today, with a generated shape and a loaded surface. Compressed pictures need a decoder of about 585 KB, which only Alpine downloads now.
3. **Generated on the first visit, then kept on the device.** The first visit pays in full and later ones do not. A browser may delete it at any time. Nothing in Mira does this today, so whoever tries it builds the storage as well.

Data hidden inside a script is still a loaded mesh. Count its bytes and ask the same permission.

## What we have measured

| Subject | Result | What it teaches |
|---|---|---|
| **Four fir crowns, the same shapes both ways** (#762) | The file was 193 KB. Growing them took 1.55 ms on a Mac. Checking the file and building the same meshes took 5.41 ms, plus the download | A file must buy a better shape. The same shape from a file is only slower |
| **Generated fir against a premade spruce** (#762, 19 December) | Spruce: 8.2 MB and 41,432 triangles for one tree. Fir: no download, 9,590 near. The fir read better at 400 m, was close at 40 m, and was still thinner up close | Ours won on distance, bytes and loading. The decision log records an overall win; the note made at the time still gives the spruce the close view, with four times the triangles |
| **Public conifer models, cut down automatically** (#762) | 122,000 to 4.18 million triangles before cutting. Their leaf cards fell apart | Cutting down a film model is not a fair test of a prepared mesh. One made for our budget has never been tried |
| **Omega's body, first version** (#585, #610) | Generated matched the file's outline to 99.9 per cent. On a 10 Mbit line it was ready in 249 ms against 753. Without the network it took more processor time: 55 ms against 32 | On the same shape, generating wins on a slow connection |
| **Omega's body, a more ambitious version** (#783) | Generated: stacked boxes for seats, over its triangle limit at 43,455, 2.06 s to build on a Mac, and rejected. Prepared from our own Blender scripts: five files, 476 KB, about 92 KB compressed for one truck, about 30,800 triangles, no clear change in GPU time on a Pixel 11 Pro | For a real object with subtle curves, seen close, the prepared mesh won clearly |
| **Alpine rock surface** (#762) | Twenty rounds of generated shading still looked softer than the target. A loaded texture pack (477 KB on phones) looked sharper and saved 2.9 to 3.9 ms of GPU time on a Pixel 11 Pro | Loading can also be the faster route, when it replaces work done on every pixel |
| **Alpine cliffs** (#762, #807) | A prepared kit and generated outcrops were both chosen. Two days later the cliffs were generated again, and the unused kit shipped, 618 KB, until #957 removed it | Settle on one route, and delete the loser in the same change |

## What nobody knows yet

- **Whether a prepared animal beats a generated one.** No animal has been made both ways. The first head to head is the mountain goat. Until it is done, do not claim an answer in either direction.
- What a prepared mesh with a skeleton costs to download, unpack and draw here. None has ever been loaded, and our truck files carry no skin.
- Memory, for either route, on any phone.
- Anything on an iPhone.
- What mounting a prepared truck costs in the middle of play (#1025).

## Running your own head to head

You do not need permission to run the test. You do need the coordinator to give you a machine and a time limit. One is enough for each new type: a goat's answer covers other hoofed animals unless you see a reason it should not.

**Make it fair, or do not report it.**

1. **Same subject, same limits.** One reference, one pose, one material, and the triangle limits in [performance-on-phones.md](performance-on-phones.md) for both. The spruce had four times the triangles, so its close view proves little.
2. **Both done properly.** About the same time on each, by someone who wants each to win. Say how long each took.
3. **Matched frames.** Same light, hour, seed and camera, at desktop and phone size, at three distances: a portrait, the ordinary distance a driver sees it from, and far. Add a clip of it moving. A still hides a bad shoulder.
4. **Judged blind.** Label them A and B and swap the order between pairs. Somebody who built neither chooses.
5. **Numbers for both,** with the tools and conditions in `docs/PERFORMANCE-STANDARDS.md` section 8: bytes downloaded and when; time to first frame (`tools/startup-profile.mjs`, with a slow connection as well as a fast one); time to build or unpack; frame cost on a phone (`tools/device-bench.mjs`) and on desktop (`tools/quality-frame-cost.mjs`); memory for meshes and pictures. Write "not measured" where that is the truth.
6. **A dozen individuals** by each route, and what the dozen cost.
7. **One change of design,** such as longer horns, made on both. Report how long each took.

**What should tip it**

| Result | Recommend |
|---|---|
| The prepared one is plainly better at the ordinary distance, in phone frames, to somebody judging blind, and it fits the budget | Load it |
| It is better only in a close portrait on a desktop | Generate, and try a small loaded layer |
| Nobody can tell, or they disagree | Generate |
| It is better, but every animal in the herd is now the same one | Generate the body and load the detail, or show what enough variety would cost |
| It looks the same and saves real frame time on a phone | Load it, and show the measurement |
| It is better, but a player on a slow connection waits longer to start | Take both to the owner with the wait in seconds |

**Hand in** one page to the coordinator: the recommendation in the first sentence, the matched frames and clip, the numbers side by side, what you could not measure, and what would change your mind. The coordinator takes it to the owner.

## If loading wins

Today's build allows very little, on purpose. The gate stops a release that breaks any of these:

- The whole deployed build stays within 23.5 MiB, and 10 MiB compressed.
- Only Omega and Cyber have approval. Use texture-free Meshopt GLBs up to 250 KiB gzip and 400 KiB raw each, 1.2 MiB total. Follow `src/vehicles/AGENTS.md` for delivery and Studio inspection.
- The only packed textures allowed are the two Alpine terrain packs (`tools/check-shipped-assets.mjs`).
- The start page names no model file, and the lobby asks for none (`tools/runtime-assets-check.mjs`).

So an animal file fails the gate today, and it should. Keep it on the study branch. Once the owner has said yes to that type by name, one change does all of this: adds the type to the gate with its own size limit, records the decision in `ops/DECISIONS.md`, checks in the script that makes the file, fetches and mounts it under the loading cover and never in view, keeps something decent on screen if the download fails, and deletes the route that lost.
