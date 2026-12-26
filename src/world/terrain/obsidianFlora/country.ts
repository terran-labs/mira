/**
 * Where obsidian country is (issue #1093). Obsidian is a region of the Fire world: its veins and
 * plateaus of black glass. A world saved or linked with the old Obsidian look is glass from edge to edge.
 *
 * The one seam between these plants and the terrain's regions: `obsidianCountry` (../regionalGeology) says
 * where the glass is, here as for the animals and the sounds.
 */
import * as T from 'three/webgpu'
import type { TerrainData } from '../generate'
import { paletteFor } from '../palettes'
import { LOOK_KALRAITH, LOOK_OBSIDIAN, obsidianCountry } from '../regionalGeology'

/** Regional habitat only. The soil test in sites.ts decides where a plant can root within it. */
export const WELL_INSIDE = 0.8

/** Match the foot to the ash in a pocket within the glass province. */
export function soilTone(onFire = true): T.Color {
  const soil = paletteFor(onFire ? LOOK_KALRAITH : LOOK_OBSIDIAN)
  return new T.Color(soil.groundDark).lerp(new T.Color(soil.groundLight), 0.5)
}

/** Metres from the edge of the glass at which its growth has reached full strength. */
const EDGE = 26
const ROUND = [[1, 0], [-1, 0], [0, 1], [0, -1], [0.7071, 0.7071], [-0.7071, 0.7071], [0.7071, -0.7071], [-0.7071, -0.7071]] as const

/**
 * How richly plants grow here: 1 deep in the glass, about a quarter at its edge. The glass itself ends
 * within a few metres, so this looks at the ground all round.
 */
export function glassRichness(look: number, x: number, z: number, size: number): number {
  if (look === LOOK_OBSIDIAN) return 1
  let sum = 0
  for (const [dx, dz] of ROUND) sum += obsidianCountry(look, x + dx * EDGE, z + dz * EDGE, size)
  return Math.max(0, (sum / ROUND.length - 0.33) / 0.67)
}

/** Does this world have any obsidian country to plant? Looks at a coarse grid, so it is cheap enough to ask at boot. */
export function hasGlassCountry(data: TerrainData): boolean {
  const { size } = data, look = Math.round(data.settings.look), n = 24
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++)
    if (obsidianCountry(look, ((i + 0.5) / n - 0.5) * size, ((j + 0.5) / n - 0.5) * size, size) > WELL_INSIDE) return true
  return false
}
