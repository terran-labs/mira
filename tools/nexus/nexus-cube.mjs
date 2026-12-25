// Did a --cube run hold a whole reflection cube refresh in every frame of every arm? One rule for both readers of
// a cost.json: nexus-cost.mjs, which would call the figures a worst case, and nexus-noise.mjs, which would set limits by them.
export const VISITS = 2 // the rig measures each level twice in an arm

/** Each visit of a level holds the arm's counts so far, so an arm's largest is its total. */
export function cubeCount(runs, levels) {
  let frames = 0, captured = 0, whole = runs.length > 0
  for (const run of runs) {
    const visits = levels.flatMap((level) => run.seen?.[level] ?? []).sort((a, b) => a.frames - b.frames)
    const seen = visits.at(-1)?.frames ?? 0, held = Math.max(0, ...visits.map((v) => v.captured))
    frames += seen
    captured += held
    // A visit that added no frame was not counted, and then the arm's total says nothing about that level.
    if (visits.length < levels.length * VISITS || visits.some((v, i) => !(v.frames > (visits[i - 1]?.frames ?? 0))) || held < seen) whole = false
  }
  return { frames, captured, whole }
}
