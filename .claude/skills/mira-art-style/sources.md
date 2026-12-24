# Where these techniques come from

Open this when you want to know why a rule is here or read the original. Gathered on 24 December 2026 to learn from the best looking games there are. We take methods, never designs, assets or models.

**Read** means the source itself was read. **In part** means only an abstract or a quoted passage was available, so the claim is reported and not proven. Nothing here has been timed in Mira.

## Outside

| Technique | Used in | Source | How far read |
|---|---|---|---|
| The base of a rock or plant moves to the terrain and takes its colour by height ("skirts") | N15 | [Call of Duty, large scale terrain, SIGGRAPH 2023](https://advances.realtimerendering.com/s2023/Etienne%28ATVI%29-Large%20Scale%20Terrain%20Rendering%20with%20notes%20%28Advances%202023%29.pdf) | Read |
| A whole object tinted from a blurred read of its ground | N16 | The same talk, "Clutter Tinting" and "Mesh Tinting" | Read |
| Wetness and porosity shared by every surface | N13 | [Uncharted 4, SIGGRAPH 2016](https://www.advances.realtimerendering.com/other/2016/naughty_dog/NaughtyDog_TechArt_Final.pdf), slides 60 to 66 | Read |
| One gust pattern; vehicles write into one map that plants read | N19 | The same slides, 85 to 101, and [Ghost of Tsushima's effects](https://blog.playstation.com/2021/01/12/how-stunning-visual-effects-bring-ghost-of-tsushima-to-life/) | Read |
| A trunk's foot modelled apart from the trunk | N17 | [UNIGINE vegetation](https://developer.unigine.com/docs/future/content/tutorials/vegetation) | In part |
| Soft edges where trunk meets ground, by comparing depth. Left out: it reads depth for every pixel | N17 | [CryEngine](https://www.cryengine.com/docs/static/engines/cryengine-5/categories/23756816/pages/36340007) | Read |
| One density value from clearing to inner forest, undergrowth on its reverse | N18 | [Horizon Zero Dawn, GDC 2017](https://www.guerrilla-games.com/media/News/Files/GDC2017_VanMuijden_GPUBasedProceduralPlacementInHorizonZeroDawn.pdf) | Read |
| One source per region for the colour of plants, rock and lichen | N16 | The same slides, "ecotopes" | Read |
| Big objects bring their small ones, by radius | N18 | [Snowdrop and Pandora's landscape](https://www.massive.se/blog/games-technology/snowdrop/crafting-pandoras-breathtaking-landscape-with-snowdrop/) | Read |
| Drop leaves in a random order, enlarge the rest | N20 | [Pixar, Stochastic Simplification, 2007](https://graphics.pixar.com/library/StochasticSimplification/paper.pdf) | In part |
| Glow only in the glowing parts, pools painted on the ground, no light in each plant | N14 | [I Was a Teenage Exocolonist](https://northwaygames.com/?p=5850) | Read |
| Real glowing fungi light at the gill edges and joints only | N14 | [Panellus stipticus](https://en.wikipedia.org/wiki/Panellus_stipticus) | Read, second hand |
| Glow set against the lit ground at night | N14 | [Far Cry 5, SIGGRAPH 2018](https://www.advances.realtimerendering.com/s2018/The%20Challenges%20of%20Rendering%20an%20Open%20World%20in%20Far%20Cry%205%20%28With%20Notes%29.pdf) | Read |
| Branches turn about stored joints, slow bend apart from leaf flutter | N19 | Uncharted 4, as above, and [Crysis](https://developer.nvidia.com/gpugems/gpugems3/part-iii-rendering/chapter-16-vegetation-procedural-animation-and-shading-crysis) | Read |
| Density paints the ground, so a forest does not end at its last drawn tree | N18 | [Serious Sam 4, GDC 2019](https://gpuopen.com/gdc-presentations/2019/gdc-2019-agtd2-4-million-acres-serious-sam-4.pdf) | Read |
| Far trees as pictures from many angles | N20 | [Impostor Baker, Unreal Engine](https://dev.epicgames.com/documentation/en-us/unreal-engine/impostor-baker-plugin-in-unreal-engine) | Read |
| Head first, then the neck; attention as a score; footholds refused before the step | N6, N8, N10 | [The Last Guardian's animation talk](https://www.slideshare.net/gendesign/ss-82621799) | A fan translation |
| Heel and toe; a gait as a few numbers | N6 | [Rune Skovbo Johansen's thesis](https://runevision.com/thesis/rune_skovbo_johansen_thesis.pdf) | In part |
| Damped springs in their exact form | N7 | [Daniel Holden](https://theorangeduck.com/page/spring-roll-call) | Read |
| Bigger animals move to a slower beat | N7 | [Spore](https://chrishecker.com/Real-time_Motion_Retargeting_to_Highly_Varied_User-Created_Morphologies) | In part |
| A soft coat from shading alone | N12 | Uncharted 4's moss, as above, slides 43 to 58 | Read |
| Shells and strips of fur, near only | N12 | [Fur, 2001](https://www.hhoppe.com/fur.pdf), [a phone demo](https://blog.imaginationtech.com/soft-kitty-overview-latest-opengl-es-3-0-tech-demo-imagination/) | In part; read |
| A tail that catches its owner's balance | N10 | [Gecko tails](https://pmc.ncbi.nlm.nih.gov/articles/PMC2393739). Taken for the tail only, not the sprawled walk | Read |

## How Avatar's world was made

The bar, so worth knowing. Lessons, not looks.

| Lesson | Used in | Source |
|---|---|---|
| Mostly familiar plants with the strange ones between | N21 | [Joe Letteri](https://vfxvoice.com/?p=13136837), [the films' botanist](https://scienceline.org/?p=6079) |
| Glow has a cause and fades, modelled on plankton | N14 | [Marine life in The Way of Water](https://nerdist.com/article/avatar-way-of-water-real-science-marine-biology-vfx-artists-bioluminescence-coral-james-cameron/) |
| Glowing spots light the skin round them | N14 | [fxguide](https://www.fxguide.com/?p=637347) |
| Eight plant motions, varied by timing, direction and strength, moved a whole field | N19 | [Weta, the plants paper](https://www.wetafx.co.nz/assets/Uploads/PDFs/plantsPaper.pdf) |
| One map of the world's state read by plants and ground alike | N13 | [Massive](https://www.massive.se/?p=18348) |
| Plants chosen for how they react to the player | N19 | [Ubisoft](https://news.ubisoft.com/en-us/article/4mxJw2JeW5kmSkLjOYYNjw/) |
| Plants must take light bounced from the ground, and night needs a floor you can see by. Its ray tracing does not fit a phone | budget | [Snowdrop's ray tracing](https://massive.se/article/snowdrops-ray-tracing-shines-a-light-on-pandora) |

**Keep away from its designs.** Cyan and violet glow over everything, ground that lights under each footstep, orange spirals that snap shut, drifting jellyfish seeds, rows of glowing dots on skin, floating mountains, a willow of glowing strands, six-legged animals. Mira's Glacial and Mire plants start from the same cyan today, and that should change with N14.

**Do not cite the films as proof that generated plants are enough,** or that they are not. What we have measured ourselves is in [generate-or-load.md](generate-or-load.md). One account says Weta grew them by rule, another that much was finished by hand. The lesson we take is that somebody looks at every species.

## Looked at and left out

| Technique | Why not |
|---|---|
| Animals that scatter from the wind you make (Ghost of Tsushima) | Animals here never show fear. They may look up, lean or step aside |
| Motion matching and learned animation | Both need a library of recorded motion, and we ship none |
| Ray traced bounce light; simulated muscle | Far beyond a phone |
| Softening an edge by comparing depth, or by dithered depth | A depth read on every pixel. The vertex blend does the same job |
| Trees with every leaf modelled at any distance | Needs an engine we do not use |
| A sprawling lizard walk for Rey | He is upright |

## Our own work

| Lesson | Where |
|---|---|
| When a prepared mesh won, and when it lost | [generate-or-load.md](generate-or-load.md) (#585, #762, #783) |
| A root is the ground | `src/world/terrain/vegBlend.ts` (#330) |
| Planted footfalls from a seed and a clock | `src/world/creatures/pose.ts` |
| Form, coat and ages of a goat | `exp/820-goat-family-c` at `6a642acb6` |
| A seam that closes because two bones share it | `src/vehicles/rey/sculpt.ts` (#905) |
| A body that waves for almost nothing | `src/world/water/AbyssalFauna.ts` (#707) |
| Smooth, weathered stone from code | `src/world/terrain/graniteBoulders/weathered.ts` (#821) |
| Trunks that take their ground's colour | `fix/1067-trunk-foot-ground-blend` (#1067), being built |
| Glow in tips, veins or cores only | `fix/1056-glacial-groves` at `a9c581681`, not merged |
