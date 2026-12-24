# Where these techniques come from

Open this when you want to know why a rule is here or read the original. Gathered on 24 December 2026 at the owner's request, to learn from "the best looking games out there". We take methods, never designs, assets or models.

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
| Drop leaves in a random order, enlarge the rest | N20 | [Pixar, Stochastic Simplification, 2007](https://graphics.pixar.com/library/StochasticSimplification/paper.pdf) | Read |
| The head chooses where it points, then the neck is solved to reach it | N10 | The Last Guardian's "Lion Dance Method", as reported by our research pass; link to follow with the full report | In part |
| A tail that catches its owner's balance | N10 | [Gecko tails](https://pmc.ncbi.nlm.nih.gov/articles/PMC2393739). Taken for the tail only, not the sprawled walk | In part |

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

## Our own work

| Lesson | Where |
|---|---|
| A root is the ground | `src/world/terrain/vegBlend.ts` (#330) |
| Planted footfalls from a seed and a clock | `src/world/creatures/pose.ts` |
| Form, coat and ages of a goat | `exp/820-goat-family-c` at `6a642acb6` |
| A seam that closes because two bones share it | `src/vehicles/rey/sculpt.ts` (#905) |
| A body that waves for almost nothing | `src/world/water/AbyssalFauna.ts` (#707) |
| Smooth, weathered stone from code | `src/world/terrain/graniteBoulders/weathered.ts` (#821) |
| Trunks that take their ground's colour | `fix/1067-trunk-foot-ground-blend` (#1067), being built |
| Glow in tips, veins or cores only | `fix/1056-glacial-groves` at `a9c581681`, not merged |
