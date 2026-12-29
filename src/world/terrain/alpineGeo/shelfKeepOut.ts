/**
 * Whether a footprint touches a granite shelf or its approach (#820, alpineGeo/shelves.ts). Solid
 * scenery (cliffs, outcrops, boulders, erratics, trees) keeps off them, so a shelf and its approach
 * stay drivable. Worlds without shelves have no mask and nothing changes for them.
 */
export interface ShelfMaskWorld {
  size: number
  cell: number
  resolution: number
  graniteShelfClear?: Uint8Array
}

export function onGraniteShelf(world: ShelfMaskWorld, x: number, z: number, radius: number): boolean {
  const mask = world.graniteShelfClear
  if (!mask) return false
  const { size, cell, resolution: res } = world
  const half = size / 2, span = res - 1
  if (!(span > 0) || !(cell > 0) || !Number.isFinite(x) || !Number.isFinite(z)) return false
  const r = Math.max(0, radius), reach = r + cell * 0.71, reach2 = reach * reach
  const i0 = Math.floor((x - reach + half) / cell), i1 = Math.ceil((x + reach + half) / cell)
  const j0 = Math.floor((z - reach + half) / cell), j1 = Math.ceil((z + reach + half) / cell)
  for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
    const dx = i * cell - half - x, dz = j * cell - half - z
    if (dx * dx + dz * dz > reach2) continue
    if (mask[(((j % span) + span) % span) * res + ((i % span) + span) % span]) return true
  }
  return false
}
