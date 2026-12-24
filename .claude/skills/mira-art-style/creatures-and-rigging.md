# Creatures and characters: form, skeleton, skin

Open this before you model or rig anything alive. Movement is in [animation.md](animation.md), coats and eyes in [materials-and-textures.md](materials-and-textures.md).

## What the owner asked for

> C looks magnificent. We need to ensure that all the creatures we're building have proper rigging and don't just articulate joints in relation to each other. The first mountain goats had some serious issues with their necks.

> I want AAA style animations: terrain footfalls, inverse kinematics, all of it.

Both are from #1065. The first sentence approves a look. The second says what that look still lacks.

## Where the code stands today

Read this before you copy anything. It was checked in the code on 24 December 2026, at `a11675d4d` for the trunk and `6a642acb6` for goat family C.

- **No land animal is smoothly skinned.** `src/world/creatures/worldFauna/batch.ts` draws each one as a `SkinnedMesh` with a skeleton, but `merge()` gives every vertex one bone at full weight (lines 79 to 83). Each animal is a set of stiff pieces that overlap.
- **Goat family C is built the same way.** Its neck is one stiff piece turning at the withers, its head another turning at the poll, each leg four stiff pieces. It looks solved because the pieces overlap further and long hair covers the joins. C is the example for form, coat and proportion. It is not the example for rigging.
- **The shared rig layer is being built once,** on `feat/1065-creature-skin`: the rest pose, the shared skin, the neck, spine and tail chain, and hooves that meet the slope. Use it. Do not start a second one, and do not edit `batch.ts`, `sculpt.ts`, `rig.ts` or `pose.ts` without asking its builder.
- **The machinery for a real skin already exists.** Every vertex already carries four bone slots and four weights, and three's shader already sums all four for every vertex (`Skinning.js`, `getSkinnedPosition`). Blended weights need no new shader, draw call, pipeline or vertex buffer.
- **The bones are already paid for.** Every deer and every goat has 24 today, one for each stiff piece (counted from the generators). A rabbit with 18 parts and a chipmunk with 12 are already padded to 24. A full skeleton for a hoofed animal is 31.
- **Legs and feet are good.** Two-bone inverse kinematics, a cannon and planted footfalls (`rig.ts`, `pose.ts`). Keep them.
- **Rey** (`src/vehicles/rey/`) has 12 joints. Only the seam between boot and shin shares weights (#905). There are no neck, spine, wrist, finger, jaw or eyelid joints.
- **Sea animals bend in the vertex shader** as one welded body: whale sharks (`src/world/water/whaleSharks/shape.ts`), mantas (`src/world/water/AbyssalFauna.ts`). That is right for a body that only waves. They need no skeleton. Dolphins and whales built from stiff parts would be better and cheaper this way.

## Form comes first

**N5. New in this guide, for the owner's approval.** Work in this order, and do not start a step until the one before it reads correctly from 10 m, 3 m and 1 m, in plain grey, from the side, front, back and above:

1. **Silhouette.** You can name the animal, its age and its mood from the black outline.
2. **Mass.** Ribcage, pelvis and skull are three solid volumes. Everything else hangs from them. The heavy end looks heavy.
3. **Proportion.** Take limb lengths, neck angle and head size from real animals of that kind, then push one thing for character. Say in the handover what you pushed.
4. **Joins.** The neck grows out of the chest and shoulders, the thigh out of the haunch, the ear out of the skull. No ring, tube or step at any join.
5. **Coat, then face.** The coat follows the body under it. The face comes last and gets the most care: people look there first.

What family C did that worked, all visible in `mountainGoat.ts` and `goatFleece.ts` at `6a642acb6`:

- **The neck is deep and starts inside the shoulder.** Its largest radius is 0.26 m, against 0.205 m on the first goats, so there is no visible tube. The head sits forward and low, with the poll at (0.325, 0.165) from the withers, not (0.215, 0.275).
- **Brisket, skirt and crest are part of one body skin,** not three extra shapes laid over it.
- **Ages differ in proportion, not only in size.** A kid has a head 1.26 times and a muzzle 0.7 times the adult's, a low hump and almost no horn.
- **The coat has weather in it.** Warm wool, oat and umber, not white. Hair is scattered by surface area, combed down and back, parted over the withers and carried across the elbow, with darker roots and paler tips.
- **The face is specific.** Level pupils, lids that close, a jaw on its own joint so chewing moves the beard and not the nose, ears that listen separately.

Hooves are split, hard and slightly worn. Horns grow from the skull with a thick base and growth rings. Paws have separate toes. Nothing ends in a cone or a ball.

Build bodies with `loft()` in `src/world/creatures/worldFauna/sculpt.ts`. It sweeps oval sections along a line, welds its seam and makes the near, middle and far versions together. Put rings where the outline bends.

## The rigging standard

### N1. One skin over a real skeleton

**New in this guide, for the owner's approval.** The body is one continuous skin from haunch to poll, and the limbs belong to it. When a joint turns, the skin beside it stretches and folds.

- Stiff parts on a single bone are allowed only where the real thing is hard: horn, antler, hoof, claw, beak, tooth, eyeball, shell.
- Hiding a join under hair, a collar or a shadow is not a rig.
- Two overlapping closed shapes that turn against each other are not a rig, however good a still frame looks.

### N2. The skeleton

**New in this guide, for the owner's approval.** Bones sit where the animal's joints are, in a true parent chain.

| Hoofed or pawed animal | Bones | Person or upright creature | Bones |
|---|---|---|---|
| Pelvis | 1 | Pelvis | 1 |
| Spine: loin, chest | 2 | Spine | 3 |
| Neck: base, middle, upper | 3 | Neck | 2 |
| Head, jaw, eyelids | 3 | Head, jaw, eyelids | 3 |
| Ears | 2 | Collarbones | 2 |
| Tail | 2 | Arm: upper, forearm, hand, twice | 6 |
| Foreleg: shoulder blade, upper, forearm, cannon, hoof, twice | 10 | Fingers, one curl each, three to a hand | 6 |
| Hind leg: thigh, gaskin, cannon, hoof, twice | 8 | Leg: thigh, shin, foot, toes, twice | 8 |
| **Total** | **31** | **Total** | **31** |

- **The ceiling is 32 bones for any animal that shares a batch,** until the rig layer's own measurement says otherwise.
- The code pads every skeleton in a batch to the largest one, so that they share one pipeline (`batch.ts`, lines 124 to 134, #762). One animal with 60 bones makes a chipmunk pay for 60.
- A long tail or neck may take a bone from the ears or toes. A creature that truly needs more gets its own batch and a measured reason. The octopus, at 43, is one.
- Going from 24 to 32 adds 512 bytes of matrices for each animal drawn. **The frame cost on a phone has not been measured.** The rig builder has been asked to measure 24, 32, 48 and 64 bones on a desktop Mac. The phone still has to be measured after that.
- The skeleton is the same at every distance. Only the skin over it gets simpler.
- Wings are not covered yet. A folding wing needs its own layout, agreed before the first bird is rebuilt.

### N3. Weights and the rest pose

**New in this guide, for the owner's approval.**

- **At a hinge** (elbow, knee, hock) two bones share the skin. The blend starts about one limb radius before the joint and ends about one after it.
- **Where three or more meet** (neck into chest, shoulder, hip, tail root) up to four bones share it.
- **Along the neck and spine** weight passes smoothly from bone to bone, so a turn is a curve and never a corner.
- Weights on a vertex add up to one. No vertex near a joint is left at full weight on one bone.
- Put at least three rings across a joint that bends, and five across one that folds past 90 degrees. Without them the fold pinches.
- Far shapes may drop to two bones, then one. The shader costs the same; this only saves build work.
- Weights come from the generator: `loft()` already knows how far along its line each ring sits, so it can write the weights as it writes the ring. Nobody paints them.

**The rest pose.** Today each piece is modelled in its own bone's space, so its bind matrices are identity and there is no rest pose to undo. A shared skin is modelled in the animal's own space, standing square, and each bone stores the inverse of where it stood. In code, for whoever builds or reviews the layer:

1. `sculpt.ts`: let a loft take a chain of bones with their positions along it, and return `skinIndex` and `skinWeight`.
2. `batch.ts` `merge()`: carry those through instead of writing `1`. `build()`: give the skeleton real inverse bind matrices in place of `IDENTITY`.
3. Everything that places a vertex by its first bone alone must sum all four: `fitEllipsoid()` in `batch.ts`, the ground shade, `tests/world/creatures-shield.test.ts` and the `creatures-model` tests on the cast branch.
4. `sync()` hides a part by shrinking its bone to nothing. On a shared skin that would drag its neighbours in, so hide only stiff parts that way.
5. Keep the bind mode, the padding, the warm-up copies and `matrixWorldAutoUpdate = false`. Each one fixed a real fault (#762, #833).

### N4. The first build is a goat

**New in this guide, for the owner's approval.** Family C's shapes are approved, so only the joining changes and any difference on screen is the rig. It is done when:

- the neck goes from grazing to looking back over the shoulder with no crease, ring or gap, shown shorn as well as in full coat;
- the goat still matches the approved family C frames when it stands still;
- bones, triangles and frame cost are reported at each distance on a phone, against family C as it is now.

Every animal that uses the shared layer waits until the owner has seen the goat: deer, bears, Yeti and the rest. Four builders should not learn the same lesson four times on the same code. **Rey does not wait.** His rig is separate code in `src/vehicles/rey/`, so he can be rebuilt alongside.

## Levels of detail

Near, middle and far are separate shapes made together, switched whole by distance. Numbers are in [performance-on-phones.md](performance-on-phones.md). What survives longest, as part of N5: outline, then coat pattern, leg shape, ears and horns, face. A far animal is still the same animal standing the same way.

## Everyone in a family is somebody

The owner ruled this for mushrooms ("more boring than seeing no mushrooms at all", #283) and flowers (#313). Holding animals to it is part of N5: vary age, build, coat, scars and habits from the seed. A herd whose members differ only in scale is one animal copied. The whole family shares one material and one skeleton layout: difference is carried by numbers, never by another material (`docs/ART-STYLE.md` section 5, the grottos).
