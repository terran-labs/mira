/**
 * The obsidian country's ground, as the Emberlings and Glasswings plan on it (#1093).
 *
 * Obsidian is a region of the Fire world, not a world of its own. On Fire the glass lies in veins
 * and plateaus across Martian rust, often far from the arrival pad, and the basalt tortoises and
 * their cinder moths already live there. So on Fire the pack and the gliders keep to the glass,
 * leave the pads, roads, bases and monoliths alone, and stay well away from the tortoises' warm
 * bank. On a world saved or linked with the old Obsidian look the whole world is glass, there are
 * no tortoises, and everything plans exactly as it always did.
 *
 * Planning here uses + - * / and sqrt only, as the planners do; what is glass comes from the
 * terrain's own region field (regions.ts).
 */
import type { TerrainData } from '../../terrain/generate'
import { builtKeepOut } from '../keepOut'
import type { CreatureGround } from '../pose'
import { GLASS_GROUND, allObsidianCountry, obsidianCountryAt } from '../regions'
import { isTortoiseWorld, tortoiseBank, type Point } from '../volcanicFauna/plan'

type Clear = (x: number, z: number, radius: number) => boolean

/** How far the arrival pad's own ground reaches: the pack plans nothing inside it. */
export const PAD_KEEP_OUT = 26
/** On Fire, what the pack leaves to the built world, metres from each edge (as the Ares animals do). */
export const GLASS_KEEP = { pad: PAD_KEEP_OUT, road: 9, base: 8, monolith: 6 } as const
/** Metres the pack keeps from the tortoises' walk: their moths circle within a few metres of it. */
export const BANK_KEEP = 30
/**
 * Metres a Glasswing roost keeps from the tortoises' walk. Near its roost a Glasswing flies low,
 * its clear air tapering to nothing over the flight core's 90 m (flight/plan.ts PERCH_TAPER), so a
 * roost this far off keeps it at full height over the moths.
 */
export const ROOST_BANK_KEEP = 100
/** Metres between the points at which the glass is looked up and remembered. */
const LATTICE = 1

export interface ObsidianCountry {
  /** Where the pack may stand and walk, as emberWorld's keep-out. */
  keepOut: Clear
  /** Where a Glasswing may roost. */
  roostClear?: Clear
  /** How far from the pad to look for the pack's home; undefined: the old rings round the pad only. */
  reach?: number
  /** The tortoises' warm bank on this world, when there is one. */
  bank?: [Point, Point]
  /** True where the place is black glass (always true on the old Obsidian look). */
  glass(x: number, z: number): boolean
}

/** Squared distance from a point to the segment a..b, in the plane. */
function toSegment2(x: number, z: number, a: Point, b: Point): number {
  const ux = b.x - a.x, uz = b.z - a.z, len2 = ux * ux + uz * uz
  let s = len2 > 0 ? ((x - a.x) * ux + (z - a.z) * uz) / len2 : 0
  s = s < 0 ? 0 : s > 1 ? 1 : s
  const dx = x - a.x - ux * s, dz = z - a.z - uz * s
  return dx * dx + dz * dz
}

/**
 * The obsidian country of a world. `padKeepOut` is how the old look keeps the pack off the arrival
 * pad (its own test, kept as it was); `clear` is the terrain's (trees, rocks); `lavaSea` is the lava
 * sea's resting level the tortoises plan with.
 */
export function obsidianCountryOf(data: TerrainData, land: CreatureGround, padKeepOut: Clear,
  clear: Clear | undefined, lavaSea: number): ObsidianCountry {
  const look = data.settings.look
  if (allObsidianCountry(look)) {
    return { keepOut: padKeepOut, roostClear: clear, glass: () => true }
  }
  const size = data.size
  // The glass is asked on a metre lattice and remembered: the pack's planner asks about every cell
  // of its grid, and a few points round each.
  const memo = new Map<number, boolean>()
  const glassAt = (x: number, z: number): boolean => {
    const i = Math.round(x / LATTICE), j = Math.round(z / LATTICE)
    const key = (i + 32768) * 65536 + (j + 32768)
    let is = memo.get(key)
    if (is === undefined) {
      is = obsidianCountryAt(look, i * LATTICE, j * LATTICE, size) > GLASS_GROUND
      memo.set(key, is)
    }
    return is
  }
  // A disc is on the glass when its middle and four points of its rim are.
  const onGlass = (x: number, z: number, r: number): boolean =>
    glassAt(x, z) && glassAt(x + r, z) && glassAt(x - r, z) && glassAt(x, z + r) && glassAt(x, z - r)
  const bank = isTortoiseWorld(data) ? tortoiseBank(data, land, lavaSea, clear) : undefined
  const away = (keep: number) => (x: number, z: number, r: number): boolean =>
    !bank || toSegment2(x, z, bank[0], bank[1]) >= (keep + r) * (keep + r)
  const awayPack = away(BANK_KEEP), awayRoost = away(ROOST_BANK_KEEP)
  const built = builtKeepOut(data, GLASS_KEEP)
  // Cheapest first: what is built and the bank are arithmetic, the glass is remembered, the terrain's own test last.
  const keepOut: Clear = (x, z, r) => built(x, z, r) && awayPack(x, z, r) && onGlass(x, z, r) && (clear?.(x, z, r) ?? true)
  const roostClear: Clear = (x, z, r) => built(x, z, r) && awayRoost(x, z, r) && onGlass(x, z, r) && (clear?.(x, z, r) ?? true)
  return { keepOut, roostClear, reach: size * .5, bank, glass: glassAt }
}
