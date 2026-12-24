# Proof: what to show, and how to check yourself

Open this before you offer anything. A builder finishing is not acceptance: the coordinator reviews the diff and the frames, and the owner decides the look.

## Frames

| Show | Why |
|---|---|
| Eye level by day, at dusk and at night | Colours and glow fail at different hours |
| Desktop and phone size, both | Most players hold a phone |
| Before and after from the same pose, seed, hour and level | Otherwise the comparison proves nothing |
| Wide, then close | The world first, the craft second |
| Side, front, back and above for a new body | A model that only works from one side is a picture |
| Near, middle and far versions from one camera | Shows what each switch loses |
| The whole family together | Shows individuals, and the group's cost |
| One creature beside a manta in the same light | The owner's own yardstick (#707) |

Then a clip of each behaviour, on the ground it lives on, slope included.

The first time you make a new type of entity, say in one line why it is generated or prepared, with the test behind it if you ran one ([generate-or-load.md](generate-or-load.md)).

**N24. The rig sheet.** Owner approved, 24 December 2026 (#1065). For anything with a skeleton, show it shorn, with no coat, beard or cloth, in one plain colour, in six poses: standing; neck fully down; head turned back over the shoulder; the longest stride; one leg folded as far as it goes; standing across a slope. Beside each, the same pose with the bones drawn. Coat hides faults, so the coat comes off.

**N25. The ground sheet.** Owner approved, 24 December 2026 (#1065). For anything rooted, show its foot close up on its steepest slope, the same species on two worlds, and the plant at night with its glow off and on. Add a sheet of a dozen seeds. Generated is not finished: somebody looks at every species and keeps the seeds worth shipping.

## Nothing starts on the first frame

Everything in a shot is already living in the scene when recording begins. Nothing looks dropped in (`AGENTS.md`). This holds for every clip and still, animals included:

- Run the scene before recording until everything is in the state the shot shows.
- Parked things have been at rest for at least a second. Moving things are at a steady pace, with dust, wake and trails already there.
- Check it in the numbers, not by eye: speed, vertical speed and throttle over the first second.
- A camera locked to a moving thing can make it look still. Say so when you send the clip.

## Numbers

For each graphics level that draws it: triangles and vertices near, middle and far; bones; draws; materials; bytes added; frame cost before and after, with device and thermal state, or "not measured".

## Tests

Test what a player would call a bug, never a look or a tuned number (`AGENTS.md`). Run typecheck and the affected tests while working, and the full suite once on the tip you hand over.

**N26. Three tests for a rig.** Owner approved, 24 December 2026 (#1065).
1. In every version, each vertex's weights add up to one and name bones that exist.
2. Through every behaviour, no planted foot moves and no position is ever non-finite.
3. No joint is left stiff: along the neck, spine and limb roots, neighbouring vertices never jump from one bone to another at full weight.

## The self-check

Answer yes to all of these before you offer the work. If you cannot answer, look again.

**Form**
1. Can I name it, its age and its mood from the silhouette?
2. Is every natural surface free of flat facets, up close and in the far version?
3. Shorn and grey, does it still look good?

**Skeleton and movement**
4. Is it one skin, with only hard parts on a single bone?
5. Does the neck bend in a curve in the grazing and looking-back poses?
6. Do planted feet stay put, on a slope, through a turn and a change of gait?
7. Can I see it shift its weight?
8. Is it curious and never afraid?

**Belonging**
9. Does everything rooted take its colour, roughness and damp from the ground at its foot?
10. With leaves and glow hidden, does the bark look as if it grew on this world?
11. Is the glow small, local, slow and answering something?
12. Is there open ground between the groves?

**Cost and safety**
13. Are near, middle and far separate, inside their limits, with no visible switch?
14. Is every pipeline built under the cover, and every see-through mesh placed against the water?
15. Do I have a phone number, or have I written "not measured"?

**Showing it**
16. Is everything already alive on the first frame?
17. Are before and after matched?
18. Would I put it next to the mantas?

## Handing over

Send the coordinator the branch and its tip, frames and clips, the numbers, what is new, what you could not verify and what you would do next. Say whether it is proposed, built, tested or live. The coordinator posts to GitHub unless you were named the editor. Evidence is attached there and is never committed to the repository.
