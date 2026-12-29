/** Legacy comparison shots ask for arbitrary pairs, sometimes on both sides of the stone.
 * Never use this fixture for a real journey. The drive tools use the game's own neighbours. */
export function pictureOnly(recipe, arch = window.mira.worldArch) {
  const seed = { volcanic: 982014, desert: 558900, alpine: 373048, archipelago: 8526, ice: 526290, moon: 594610, swamp: 562949 }[recipe]
  if (!seed) throw new Error(`No reference planet for ${recipe}`)
  const dest = { recipe, seed }
  for (const front of [true, false]) {
    arch.destinations[front ? 0 : 1] = dest
    arch.viewFor(front).setDestination(dest)
  }
  return dest
}
