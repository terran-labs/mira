/**
 * Where obsidian country is (issue #1093). Obsidian is a region of the Fire world: its veins and
 * plateaus of black glass. A world saved or linked with the old Obsidian look is glass from edge to edge.
 *
 * The one seam between these plants and the terrain's regions. When `obsidianCountry` lands in
 * ../regionalGeology (fix/1093-merged-worlds), `glassCountry` becomes that function and nothing
 * else here changes.
 */
import * as T from 'three/webgpu'
import type { TerrainData } from '../generate'
import { paletteFor } from '../palettes'
import { KALRAITH_GLASS_COVER, KALRAITH_OBSIDIAN_COLORS, LOOK_KALRAITH, kalraithObsidianZone } from '../regionalGeology'

/** The look the old Obsidian world was saved with. */
export const LOOK_OLD_GLASS = 5

/** How far this place is inside obsidian country, 0 to 1. */
export function glassCountry(look: number, x: number, z: number, size: number): number {
  if (look === LOOK_OLD_GLASS) return 1
  return look === LOOK_KALRAITH ? kalraithObsidianZone(x, z, size) : 0
}

/**
 * Plants stand only where the ground is more glass than this. Below it Fire's red soil shows through the
 * glass (material.ts), and the copper ferns are lost against it.
 */
export const WELL_INSIDE = 0.8

/**
 * The mean colour of the glass underfoot, mixed from the ground shader's own colours in its own shares
 * (`obsGround` in ../material.ts, well inside a vein). What a plant's foot fades into. On Fire the red
 * soil shows through the glass a little, which is what turns it from slate to wine.
 */
export function glassTone(onFire = true): T.Color {
  const { groundDark, groundLight, rockDark } = KALRAITH_OBSIDIAN_COLORS
  const glass = new T.Color(groundDark).lerp(new T.Color(groundLight), 0.5).lerp(new T.Color(rockDark), 0.42)
  if (!onFire) return glass
  const soil = paletteFor(LOOK_KALRAITH)
  return glass.lerp(new T.Color(soil.groundDark).lerp(new T.Color(soil.groundLight), 0.5), 1 - KALRAITH_GLASS_COVER)
}

/** Metres from the edge of the glass at which its growth has reached full strength. */
const EDGE = 26
const ROUND = [[1, 0], [-1, 0], [0, 1], [0, -1], [0.7071, 0.7071], [-0.7071, 0.7071], [0.7071, -0.7071], [-0.7071, -0.7071]] as const

/**
 * How richly plants grow here: 1 deep in the glass, about a quarter at its edge. The glass itself ends
 * within a few metres, so this looks at the ground all round.
 */
export function glassRichness(look: number, x: number, z: number, size: number): number {
  if (look === LOOK_OLD_GLASS) return 1
  let sum = 0
  for (const [dx, dz] of ROUND) sum += glassCountry(look, x + dx * EDGE, z + dz * EDGE, size)
  return Math.max(0, (sum / ROUND.length - 0.33) / 0.67)
}

/** Does this world have any obsidian country to plant? Looks at a coarse grid, so it is cheap enough to ask at boot. */
export function hasGlassCountry(data: TerrainData): boolean {
  const { size } = data, look = Math.round(data.settings.look), n = 24
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++)
    if (glassCountry(look, ((i + 0.5) / n - 0.5) * size, ((j + 0.5) / n - 0.5) * size, size) > WELL_INSIDE) return true
  return false
}
