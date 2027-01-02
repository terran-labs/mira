/** Pure seabed life site planner extracted from SeabedLife.ts. */
import { BENTHIC_STRIDE, worldReefLayoutSteps, type BenthicLayout } from './benthic'
import { reefCatalog, SceneryCatalog } from './sceneryCatalog'
import { structuralOccupancy } from './sceneryOccupancy'
import { PARROTFISH, REEF_FISH, SIZE_SPREAD, reefFormation } from './reefFish'
import { placeThermalVents, ventBed, type ThermalVent } from './thermalVents'
import { thermalVents, waterKelpMorph } from '../../../shared/previewParams'
import { levelNumber, qualityLevel } from '../../core/quality'
import { drain, type SliceStep } from '../../core/sliced'
import { wrapCoord, wrapDelta, wrapDistance } from '../../../shared/wrap'
import { seaLevel, seaSettled } from '../seaLevel'
import type { TerrainData } from './generate'
import { fbm, hash2, smoothstep as smoothstepNum, subSeed } from './noise'
import { HeightSampler } from './sampler'
import { builtOn, keepPlants, laidOnceSteps, madeGround } from './madeGround'
import { seaFrozen } from './seaIce'
import { alpineRevision, hasMarsOceans, isLandlocked, worldSeaKind } from './settings'
import { waterBodiesOf } from '../water/waterBody'
import { sierraBasinFrame } from './glacialBasinFrame'
import { lavaSurfaceAt } from './lava'
import { alpineIceLine } from './alpineIce'
import { springCavePoolSurfaceAt } from './springCaveLayout'
import { inlandBodyClaims, waterBodiesForData } from '../water/waterProperties'
import { buildSunkenLayout } from './sunkenLayout'
import { nearCavern } from './caves/cavernLayout'
import { hasMarineEcosystem, isFreshwaterWorld } from './worldTraits'
import { isFeaturePermitted, resolveBiomeContext } from '../biomeCanon'
import { lakeDeepShade } from './lakeShade'

/** True when (x, z) lies inside an inland lake, perched pool, river, oasis, or spring cavern above sea level (#689). */
function isInlandWaterAt(data: TerrainData, x: number, z: number, sea: number): boolean {
  if (data.lava && lavaSurfaceAt(data.lava, x, z, sea) > sea) return true
  if (data.caves?.length && springCavePoolSurfaceAt(data.caves, x, z, sea) > sea) return true
  // #563: any recorded inland body standing above the sea (water/waterProperties.ts) also keeps sea life out.
  // An added exclusion only: it never lets marine life in where the tests above keep it out.
  return inlandBodyClaims(waterBodiesForData(data, sea), x, z, sea)
}

export { waterFrondBend, waterKelpDetail, waterKelpFade } from './biomeFloraParams'
import { waterFrondBend, waterKelpDetail, waterKelpFade } from './biomeFloraParams'

/**
 * Metres, inside water.kelpDetail, over which a kelp plant grows from its plain form into its
 * full one as the camera comes closer (#229). 0, the default, is the change at once described
 * above. Above 0, a plant taking its full form at the detail distance is drawn in exactly the
 * plain form's shape, shading and colour, and over these metres its blades arch and cup out of
 * the flat diamonds, its pods round out of the octahedra and its stipes thicken. It is the
 * full form's own vertices that move, in the vertex stage: no second draw, no transparency,
 * no stipple, and not one triangle more than the change at once draws.
 */
export { waterKelpMorph }

/**
 * With water.kelpMorph on, kelp has levels of detail by graphics level: the share of
 * water.kelpDetail within which a plant takes its full form (0: every plant plain, the cap
 * for a level that cannot afford the full form). Minimal and Low grow no sea life at all.
 */
export const KELP_LOD_REACH: readonly number[] = [0, 0, 0.6, 1, 1.3, 1.6]
/**
 * Metres past the detail distance a plant in its full form keeps it, so a plant at the
 * boundary does not change back and forth as the camera drifts. Across them the full form is
 * drawn wholly in the plain form's shape, so neither change can be seen.
 */
export const KELP_LOD_HOLD = 3

/** The detail distance and morph band in force: today's single distance while water.kelpMorph is 0. */
export function kelpLod(level: number = qualityLevel.value): { reach: number; band: number; hold: number } {
  const on = waterKelpMorph.value > 0
  const share = on ? KELP_LOD_REACH[levelNumber(level)] : 1
  const reach = Math.max(0, waterKelpDetail.value) * share
  return { reach, band: on ? Math.min(reach, waterKelpMorph.value) : 0, hold: on && reach > 0 ? KELP_LOD_HOLD : 0 }
}

const PATCHES = 12
const MAX_COBBLES = 1800
const MAX_SEAGRASS = 4200
const MAX_KELP = 2200
const MAX_SEAWEED = 2400
const MAX_LANTERNS = 1600
const MAX_SHOALS = 22
const MAX_FISH_PER_SHOAL = 18

/** Top of the tallest kelp crown pod as a multiple of plant `height` (see buildKelpBase). */
export const KELP_CROWN_TOP = 1.036

export interface SeabedCobbleItem {
  x: number
  y: number
  z: number
  yaw: number
  scaleXZ: number
  scaleY: number
  shade: number
  /** The level of the lake it lies in, where that is not the sea. */
  surface?: number
}

export interface SeabedGrassItem {
  x: number
  y: number
  z: number
  yaw: number
  phase: number
  scale: number
  r: number
  g: number
  b: number
  /** The level of the lake it grows in, where that is not the sea. */
  surface?: number
}

export interface SeabedKelpItem {
  x: number
  y: number
  z: number
  yaw: number
  phase: number
  height: number
  girth: number
  r: number
  g: number
  b: number
  glowR: number
  glowG: number
  glowB: number
}

export interface SeabedSeaweedItem {
  x: number
  y: number
  z: number
  yaw: number
  phase: number
  height: number
  scaleXZ: number
  r: number
  g: number
  b: number
  glowR: number
  glowG: number
  glowB: number
}

export interface SeabedFishItem {
  /** A named reef species only in the Tropic sea. */
  species?: number
  beat?: number
  cx: number
  cy: number
  cz: number
  radius: number
  speed: number
  phase: number
  bobAmp: number
  scale: number
  r: number
  g: number
  b: number
}

export interface SeabedLifeLayout {
  vents: ThermalVent[]
  cobbles: SeabedCobbleItem[]
  grass: SeabedGrassItem[]
  fish: SeabedFishItem[]
  kelp: SeabedKelpItem[]
  seaweed: SeabedSeaweedItem[]
  lanterns: SeabedSeaweedItem[]
}

const unit = (bits: number): number => (bits >>> 0) / 4294967296

function kelpPalette(look: number, t: number, accentPick: number): {
  r: number; g: number; b: number; glowR: number; glowG: number; glowB: number
} {
  if (look === 3) {
    // Archipelago: emerald and turquoise ribbons with aqua or coral-gold bladders.
    const warmBulb = accentPick > 0.72
    return {
      r: 0.14 + 0.16 * t,
      g: 0.62 + 0.24 * t,
      b: 0.54 + 0.20 * (1 - t),
      glowR: warmBulb ? 1.0 : 0.24,
      glowG: warmBulb ? 0.72 : 1.0,
      glowB: warmBulb ? 0.28 : 0.88,
    }
  }
  if (look === 8) {
    // Mire: alien plum-violet and chartreuse stalks with electric lime-mint bladders.
    return {
      r: 0.36 + 0.18 * t,
      g: 0.34 + 0.26 * (1 - t),
      b: 0.48 + 0.22 * t,
      glowR: accentPick > 0.65 ? 0.82 : 0.45,
      glowG: 1.0,
      glowB: accentPick > 0.65 ? 0.28 : 0.48,
    }
  }
  if (look === 6 || look === 1) {
    // Badlands and Desert: copper-crimson and ochre kelp with amber or sea-cyan bulbs.
    const cyanBulb = accentPick > 0.68
    return {
      r: 0.64 + 0.24 * t,
      g: 0.30 + 0.20 * (1 - t),
      b: 0.16 + 0.14 * t,
      glowR: cyanBulb ? 0.26 : 1.0,
      glowG: cyanBulb ? 0.94 : 0.66,
      glowB: cyanBulb ? 0.86 : 0.22,
    }
  }
  if (look === 2) {
    // Alpine cold seas: deep jade-spruce ribbons with glacial cyan glow.
    return {
      r: 0.16 + 0.12 * t,
      g: 0.50 + 0.20 * t,
      b: 0.36 + 0.14 * (1 - t),
      glowR: accentPick > 0.7 ? 0.52 : 0.36,
      glowG: 0.96,
      glowB: 1.0,
    }
  }
  if (look === 4) {
    // Ice Moon open water: frost-silver jade ribbons with diamond-cyan bladders.
    return {
      r: 0.26 + 0.14 * t,
      g: 0.62 + 0.22 * t,
      b: 0.68 + 0.20 * (1 - t),
      glowR: 0.56,
      glowG: 0.98,
      glowB: 1.0,
    }
  }
  if (look === 0 || look === 5 || look === 7) {
    // Obsidian / Volcanic / Moon water: dark indigo ribbons with magenta or electric-cyan bladders.
    const mag = accentPick > 0.55
    return {
      r: 0.28 + 0.18 * t,
      g: 0.24 + 0.18 * (1 - t),
      b: 0.48 + 0.24 * t,
      glowR: mag ? 1.0 : 0.34,
      glowG: mag ? 0.38 : 0.96,
      glowB: mag ? 0.88 : 1.0,
    }
  }
  return {
    r: 0.18 + 0.14 * t,
    g: 0.56 + 0.22 * t,
    b: 0.48 + 0.20 * (1 - t),
    glowR: 0.3,
    glowG: 0.95,
    glowB: 0.92,
  }
}

function seaweedPalette(look: number, t: number, huePick: number): {
  r: number; g: number; b: number; glowR: number; glowG: number; glowB: number
} {
  if (look === 3) {
    // Vivid reef bed: magenta fans, violet ribbons, saffron curls.
    if (huePick < 0.36) return { r: 0.86, g: 0.32 + 0.16 * t, b: 0.64, glowR: 1.0, glowG: 0.54, glowB: 0.82 }
    if (huePick < 0.70) return { r: 0.38, g: 0.82, b: 0.76 + 0.16 * t, glowR: 0.35, glowG: 1.0, glowB: 0.92 }
    return { r: 0.92, g: 0.68 + 0.14 * t, b: 0.28, glowR: 1.0, glowG: 0.86, glowB: 0.35 }
  }
  if (look === 8) {
    // Bioluminescent swamp growth.
    if (huePick < 0.5) return { r: 0.56, g: 0.32, b: 0.78 + 0.14 * t, glowR: 0.76, glowG: 0.52, glowB: 1.0 }
    return { r: 0.34, g: 0.78 + 0.14 * t, b: 0.42, glowR: 0.52, glowG: 1.0, glowB: 0.55 }
  }
  if (look === 2 || look === 4) {
    // Cold glacial ribbons & sapphire-mint lace fans.
    if (huePick < 0.5) return { r: 0.26, g: 0.66 + 0.18 * t, b: 0.86, glowR: 0.48, glowG: 0.94, glowB: 1.0 }
    return { r: 0.34, g: 0.84, b: 0.72 + 0.18 * t, glowR: 0.44, glowG: 1.0, glowB: 0.88 }
  }
  if (look === 6 || look === 1) {
    if (huePick < 0.5) return { r: 0.88, g: 0.38 + 0.14 * t, b: 0.34, glowR: 1.0, glowG: 0.56, glowB: 0.3 }
    return { r: 0.28, g: 0.74, b: 0.66 + 0.14 * t, glowR: 0.36, glowG: 1.0, glowB: 0.88 }
  }
  if (look === 0 || look === 5 || look === 7) {
    if (huePick < 0.5) return { r: 0.78, g: 0.28, b: 0.76 + 0.16 * t, glowR: 1.0, glowG: 0.42, glowB: 0.92 }
    return { r: 0.24, g: 0.68 + 0.16 * t, b: 0.88, glowR: 0.34, glowG: 0.96, glowB: 1.0 }
  }
  return {
    r: 0.30 + 0.22 * huePick,
    g: 0.68 + 0.20 * t,
    b: 0.58 + 0.24 * (1 - huePick),
    glowR: 0.34 + 0.3 * huePick,
    glowG: 0.95,
    glowB: 0.9,
  }
}

/** The seagrass shape's own colour at a blade's root and at its tip (buildSeagrassBase). */
export const SEAGRASS_ROOT_COLOUR: readonly [number, number, number] = [0.09, 0.26, 0.14]
export const SEAGRASS_TIP_COLOUR: readonly [number, number, number] = [0.28, 0.68, 0.44]

/**
 * The tint of a freshwater pondweed clump (#762, #1237): olive green, shaded with depth the way the
 * lake bed beside it is (lakeShade.ts), read at the middle of the clump. It multiplies the seagrass
 * shape's own colours, dark at the root and lighter to the tip, so the blades keep the reflectance of
 * a real submerged leaf: about a tenth of green light at the tip, a few hundredths of red and blue.
 *
 * Until #1237 it was three times this with no shade for depth. Two metres down in an older Alpine lake
 * the clumps stood out flat bright green against a bed that had darkened, as if no water lay over them.
 * `brightRoll` and `tintShift` are the clump's own rolls, 0 to 1; `height` is its height in metres.
 */
export function pondweedTint(brightRoll: number, tintShift: number, depth: number, height: number): { r: number; g: number; b: number } {
  const bright = 0.15 + 0.06 * brightRoll
  const [sr, sg, sb] = lakeDeepShade(Math.max(0, depth - 0.5 * height))
  return {
    r: bright * (0.48 + 0.20 * tintShift) * sr,
    g: bright * (0.86 + 0.18 * tintShift) * sg,
    b: bright * (0.30 + 0.14 * (1 - tintShift)) * sb,
  }
}

function lanternPalette(look: number, t: number, huePick: number): {
  r: number; g: number; b: number; glowR: number; glowG: number; glowB: number
} {
  if (look === 8) {
    if (huePick < 0.5) return { r: 0.44, g: 0.86, b: 0.56 + 0.18 * t, glowR: 0.58, glowG: 1.0, glowB: 0.46 }
    return { r: 0.72, g: 0.42, b: 0.94 + 0.06 * t, glowR: 0.88, glowG: 0.54, glowB: 1.0 }
  }
  if (look === 3) {
    if (huePick < 0.45) return { r: 0.34, g: 0.92, b: 0.88 + 0.12 * t, glowR: 0.36, glowG: 1.0, glowB: 0.96 }
    if (huePick < 0.78) return { r: 0.96, g: 0.48 + 0.18 * t, b: 0.76, glowR: 1.0, glowG: 0.64, glowB: 0.88 }
    return { r: 0.96, g: 0.82 + 0.12 * t, b: 0.42, glowR: 1.0, glowG: 0.9, glowB: 0.45 }
  }
  if (look === 2 || look === 4) {
    return { r: 0.42, g: 0.86 + 0.1 * t, b: 1.0, glowR: 0.56, glowG: 0.96, glowB: 1.0 }
  }
  if (look === 6 || look === 1) {
    if (huePick < 0.6) return { r: 0.94, g: 0.64 + 0.16 * t, b: 0.28, glowR: 1.0, glowG: 0.82, glowB: 0.38 }
    return { r: 0.36, g: 0.88, b: 0.82 + 0.12 * t, glowR: 0.44, glowG: 1.0, glowB: 0.94 }
  }
  return { r: 0.78, g: 0.36 + 0.2 * t, b: 0.94, glowR: 0.96, glowG: 0.46, glowB: 1.0 }
}

/** The tallest kelp that keeps its crown under the swell's troughs in water this deep, m. */
const kelpRoom = (depth: number): number => Math.min((depth - (1.35 + 0.55 * smoothstepNum(4.0, 6.5, depth))) / KELP_CROWN_TOP, depth - 1.35)

/** The ground each kind of thing on the bed takes, m. */
const BED_ROOM: { [K in Exclude<keyof SeabedLifeLayout, 'fish'>]: (thing: SeabedLifeLayout[K][number]) => number } = {
  cobbles: c => c.scaleXZ, grass: g => g.scale, kelp: k => k.girth * SceneryCatalog.kelp.radius, seaweed: w => w.scaleXZ, lanterns: l => l.scaleXZ, vents: () => 4,
}

/** The list a bed's things were laid in, and what became of each on ground somebody has shaped: null where it is gone. */
export const laidAs = new WeakMap<readonly unknown[], { laid: readonly { x: number; z: number }[]; now: readonly unknown[] }>()

/**
 * What grows on the bed as the world was made, as a bed somebody has shaped now carries it (#542).
 * Nothing moves where the bed did not. Elsewhere a thing follows its own ground, no taller than the
 * water over it, and goes where the bed came out of its depth, turned too steep, or rose into a shoal.
 */
function standingLife(now: HeightSampler, sea: number, laid: SeabedLifeLayout): SeabedLifeLayout {
  const made = madeGround(now), n = { x: 0, y: 1, z: 0 }
  const keep = <T extends { x: number; z: number }>(list: T[], room: (item: T) => number, as: (item: T) => T | null): T[] => {
    const each = list.map(item => (builtOn(now.data, item.x, item.z, room(item)) ? null : as(item))), out = each.filter(item => item !== null)
    if (out.length < list.length) laidAs.set(out, { laid: list, now: each })
    return out
  }
  /** Things rooted `least` to `most` metres down on a bed of at least `up`, then fitted to the depth. */
  const rooted = <T extends { x: number; y: number; z: number; surface?: number }>(list: T[], room: (item: T) => number, least: number, most: number, up: number, fit: (item: T, depth: number) => T | null = item => item) =>
    keep(list, room, item => {
      const y = now.heightAt(item.x, item.z), depth = (item.surface ?? sea) - y
      if (y === made.heightAt(item.x, item.z)) return item
      if (depth < least || depth > most || now.normalAt(item.x, item.z, n).y <= up) return null
      return fit({ ...item, y }, depth)
    })
  const shorter = <T extends { height: number }>(most: (depth: number) => number, least: number) => (item: T, depth: number): T | null => {
    const height = Math.min(item.height, most(depth))
    return height < least ? null : { ...item, height }
  }
  const swims = (f: SeabedFishItem): boolean => {
    for (const [x, z] of [[f.cx, f.cz], [f.cx + f.radius, f.cz], [f.cx - f.radius, f.cz], [f.cx, f.cz + f.radius], [f.cx, f.cz - f.radius]] as const) {
      const bed = now.heightAt(x, z)
      if (bed !== made.heightAt(x, z) && bed > f.cy - 0.3) return false
    }
    return true
  }
  return {
    cobbles: rooted(laid.cobbles, BED_ROOM.cobbles, 1.1, 9.5, 0.55),
    grass: rooted(laid.grass, BED_ROOM.grass, 0.82, 16, 0.55),
    seaweed: rooted(laid.seaweed, BED_ROOM.seaweed, 1.2, 24, 0.52, shorter(depth => depth - 0.6, 0.65)),
    kelp: rooted(laid.kelp, BED_ROOM.kelp, 3.2, 34, 0.5, shorter(kelpRoom, 2.1)),
    lanterns: rooted(laid.lanterns, BED_ROOM.lanterns, 1.4, 30, 0.52, shorter(depth => depth - 0.7, 0.85)),
    fish: laid.fish.filter(swims),
    vents: keep(laid.vents, BED_ROOM.vents, vent => {
      if (now.heightAt(vent.x, vent.z) === made.heightAt(vent.x, vent.z)) return vent
      const y = ventBed(now, sea, vent.x, vent.z, vent.height, n)
      return y === null ? null : { ...vent, y }
    }),
  }
}

/** What the whale sharks and the sea's animals plan round. */
export interface SeabedSites {
  readonly kelp: readonly Readonly<SeabedKelpItem>[]
  readonly vents: readonly Readonly<ThermalVent>[]
  /** Tropic only. Footprints of the low growth and loose stones, packed as x, z, radius. */
  readonly patches?: Float32Array
}

// Keep only the three numbers a search for bare sand needs. The reef and
// kelp already have their own lists. The planting grid can go out of scope.
function sandPatches({ grass, cobbles, seaweed, lanterns }: SeabedLifeLayout) {
  const discs = new Float32Array(3 * (grass.length + cobbles.length + seaweed.length + lanterns.length))
  let at = 0
  function add(x: number, z: number, scale: number, entry: { radius: number; clearance: number }) {
    discs[at++] = x
    discs[at++] = z
    discs[at++] = scale * entry.radius + entry.clearance
  }
  for (const p of grass) add(p.x, p.z, p.scale, SceneryCatalog.seagrass)
  for (const p of cobbles) add(p.x, p.z, p.scaleXZ, SceneryCatalog.cobble)
  for (const p of seaweed) add(p.x, p.z, p.scaleXZ, SceneryCatalog.seaweed)
  for (const p of lanterns) add(p.x, p.z, p.scaleXZ, SceneryCatalog.lantern)
  return discs
}
/** The kelp and vents of each living sea laid out so far, by its reef, which is one for a world, a sea level and its settings. */
const seabedSites = new WeakMap<BenthicLayout, SeabedSites>()

/**
 * Where a living sea's kelp and vents stand. The layout behind them walks the whole world, and `SeabedLife` has
 * made it already when it planted this sea, so it is made again only for a sea nobody has planted (#1113).
 * The Tropic planner can also query the finished footprints without planting the whole sea a second time.
 */
export function* worldSeabedSitesSteps(data: TerrainData, sea: number): Generator<SliceStep, SeabedSites> {
  // On shaped ground the lists are the made world's as the bed now carries them, which is quick to ask again (#542).
  if (data.made) {
    const life = yield* buildSeabedLifeLayoutSteps(data, sea, 1, false, true)
    return { kelp: life.kelp, vents: life.vents, patches: Math.round(data.settings.look) === 3 ? sandPatches(life) : undefined }
  }
  const reef = yield* worldReefLayoutSteps(data, sea)
  const cached = seabedSites.get(reef)
  if (cached) return cached
  const layout = yield* buildSeabedLifeLayoutSteps(data, sea, 1, false, true)
  // The cold path must return the same sand footprints as a planted sea.
  return seabedSites.get(reef) ?? layout
}

export function worldSeabedSites(data: TerrainData, sea: number): SeabedSites {
  return drain(worldSeabedSitesSteps(data, sea))
}

/**
 * Deterministic layout for shallow cobbles (`depth` 1.1..9.5 m), seagrass meadows
 * (`depth` 0.8..16 m), towering alien kelp forests (`depth` 3.2..34 m), exotic seaweeds
 * (`depth` 1.2..24 m), and submerged fish shoals (`depth >= 2.4 m`).
 * Empty on dry, lava, or frozen seas.
 */
export function buildSeabedLifeLayout(
  data: TerrainData,
  sea: number,
  seaKind: number,
  frozen: boolean,
  ventsOn = false,
): SeabedLifeLayout {
  return drain(buildSeabedLifeLayoutSteps(data, sea, seaKind, frozen, ventsOn))
}

/** The layout of the world as it was made, which every stroke in it starts from: laid once, and kept. */
export const laidLifeSteps = (now: HeightSampler, made: TerrainData, sea: number, seaKind: number, frozen: boolean, ventsOn: boolean) =>
  laidOnceSteps(now, `seabed ${sea} ${seaKind} ${frozen} ${ventsOn}`, () => buildSeabedLifeLayoutSteps(made, sea, seaKind, frozen, ventsOn))

/** `buildSeabedLifeLayout`, a few rows of the sea at a time. */
export function* buildSeabedLifeLayoutSteps(
  data: TerrainData, sea: number, seaKind: number, frozen: boolean, ventsOn = false,
): Generator<SliceStep, SeabedLifeLayout> {
  const made = data.made
  if (made) {
    const now = new HeightSampler(data)
    return standingLife(now, sea, yield* laidLifeSteps(now, made, sea, seaKind, frozen, ventsOn))
  }
  const cobbles: SeabedCobbleItem[] = []
  const grass: SeabedGrassItem[] = []
  const fish: SeabedFishItem[] = []
  const kelp: SeabedKelpItem[] = []
  const seaweed: SeabedSeaweedItem[] = []
  const lanterns: SeabedSeaweedItem[] = []
  const ctx = resolveBiomeContext({ settings: data.settings, layout: data.layout, sea, seaKind, seaFrozen: frozen })
  const allowMarineFlora = isFeaturePermitted(ctx, 'flora:seabed-marine-flora')
  const allowMarineShoals = isFeaturePermitted(ctx, 'fauna:marine-shoals')
  const allowColdShoals = isFeaturePermitted(ctx, 'fauna:cold-water-shoals')
  const allowFreshFlora = isFeaturePermitted(ctx, 'flora:seabed-freshwater-flora')
  const allowFreshShoals = isFeaturePermitted(ctx, 'fauna:freshwater-shoals')
  const allowVents = ventsOn && isFeaturePermitted(ctx, 'geology:thermal-vents')
  if (
    (!allowMarineFlora && !allowMarineShoals && !allowColdShoals && !allowFreshFlora && !allowFreshShoals && !allowVents) ||
    data.settings.dry > 0 || hasMarsOceans(data.settings) || seaKind !== 1 || frozen || !Number.isFinite(sea)
  ) {
    return { cobbles, grass, fish, kelp, seaweed, lanterns, vents: [] }
  }

  const s = new HeightSampler(data)
  const wrecks = buildSunkenLayout(data, sea)
  const occupancy = structuralOccupancy(data, wrecks)
  const reefLayout = yield* worldReefLayoutSteps(data, sea, frozen), reef = reefLayout.instances
  for (let i = 0; i < reef.length; i += BENTHIC_STRIDE) {
    const entry = reefCatalog[reef[i + 5]]
    occupancy.register({ x: reef[i], z: reef[i + 2], radius: entry.radius * reef[i + 6], clearance: entry.clearance, category: 'reef' })
  }
  const mon = data.monument
  const n = { x: 0, y: 0, z: 0 }
  const half = data.size / 2
  const spacing = Math.max(11, data.size / 170)
  const cells = Math.floor(data.size / spacing)
  const seed = subSeed(data.seed, 91)
  const meadowSeed = subSeed(data.seed, 92)
  const kelpSeed = subSeed(data.seed, 94)
  const weedSeed = subSeed(data.seed, 95)
  const lanternSeed = subSeed(data.seed, 97)
  const look = Math.round(data.settings.look)
  const freshWater = isFreshwaterWorld(data)
  const freshMultiLake = freshWater && alpineRevision(data.settings) >= 2 && isLandlocked(data.settings)
  const tropical = look === 3
  const iceLook = look === 4

  const clearOfStructures = (x: number, z: number, extra: number): boolean => {
    if (mon) {
      const dx = wrapDelta(x, mon.x, data.size)
      const dz = wrapDelta(z, mon.z, data.size)
      const r = mon.radius + 4 + extra
      if (dx * dx + dz * dz < r * r) return false
    }
    for (const w of wrecks) {
      const dx = wrapDelta(x, w.x, data.size)
      const dz = wrapDelta(z, w.z, data.size)
      const r = w.radius + 2 + extra
      if (dx * dx + dz * dz < r * r) return false
    }
    return true
  }

  const grassLookScale = 0.72 * (iceLook ? 0.35 : 1)
  const weedLookScale = 0.56 * (iceLook ? 0.4 : look === 8 ? 1.35 : look === 2 ? 1.15 : 1)
  const kelpLookScale = 0.78 * (iceLook ? 0.35 : 1)
  const lanLookScale = 0.44 * (look === 3 ? 1.25 : look === 8 ? 1.6 : look === 2 ? 1.15 : iceLook ? 0.3 : 0.95)
  if (!freshMultiLake && (freshWater ? allowFreshFlora : allowMarineFlora)) for (let cz = 0; cz < cells; cz++) {
    if (cz % 8 === 0) yield
    for (let cx = 0; cx < cells; cx++) {
      const x = -half + (cx + 0.12 + 0.76 * unit(hash2(cx, cz, seed))) * spacing
      const z = -half + (cz + 0.12 + 0.76 * unit(hash2(cx, cz, seed + 13))) * spacing
      const y = s.heightAt(x, z)
      const depth = sea - y
      if (depth < 0.8 || depth > 34) continue
      if (isInlandWaterAt(data, x, z, sea)) continue
      if (nearCavern(data, x, z, 10)) continue
      const ny = s.normalAt(x, z, n).y
      const slopeDiff = 1 - ny
      if (slopeDiff >= 0.5) continue
      if (!clearOfStructures(x, z, 0)) continue

      // Shallow seagrass and cobbles (up to 16 m depth, gentler slope < 0.45)
      if (depth <= 16 && slopeDiff < 0.45) {
        const wantGrass = grass.length < MAX_SEAGRASS
        const wantCobble = cobbles.length < MAX_COBBLES && depth >= 1.1 && depth <= 9.5
        if (wantGrass || wantCobble) {
          const grassRoll = wantGrass ? unit(hash2(cx, cz, seed + 29)) : 1
          const cobbleRoll = wantCobble ? unit(hash2(cx, cz, seed + 47)) : 1
          const grassDepthMax = wantGrass ? grassLookScale * smoothstepNum(0.8, 2.0, depth) * (1 - 0.55 * smoothstepNum(10, 16, depth)) : 0
          const cobbleDepth = wantCobble ? smoothstepNum(9.5, 4.5, depth) : 0
          const canGrass = grassRoll < grassDepthMax
          const canCobble = cobbleRoll < 0.48 * cobbleDepth
          if (canGrass || canCobble) {
            const patch = fbm(x * 0.015, z * 0.015, meadowSeed, 2)
            if (canGrass && grassRoll < smoothstepNum(-0.18, 0.25, patch) * grassDepthMax) {
              const tintShift = unit(hash2(cx, cz, seed + 61))
              const brightRoll = unit(hash2(cx, cz, seed + 73))
              const baseBright = 0.78 + 0.36 * brightRoll
              const scale = 0.85 + 0.95 * unit(hash2(cx, cz, seed + 101))
              grass.push({
                x,
                y,
                z,
                yaw: unit(hash2(cx, cz, seed + 83)) * Math.PI * 2,
                phase: unit(hash2(cx, cz, seed + 97)) * Math.PI * 2,
                scale,
                // A revision 0 Alpine lake is the world's sea: its grass is the lake's pondweed (#1237).
                ...(freshWater ? pondweedTint(brightRoll, tintShift, depth, scale) : {
                  r: baseBright * (tropical ? 0.85 + 0.2 * tintShift : 0.75 + 0.15 * tintShift),
                  g: baseBright * (0.95 + 0.2 * tintShift),
                  b: baseBright * (tropical ? 0.85 + 0.25 * (1 - tintShift) : 0.8 + 0.18 * (1 - tintShift)),
                }),
              })
            }

            if (canCobble && cobbleRoll < (0.14 + 0.34 * smoothstepNum(0.0, 0.35, -patch)) * cobbleDepth) {
              cobbles.push({
                x,
                y,
                z,
                yaw: unit(hash2(cx, cz, seed + 113)) * Math.PI * 2,
                scaleXZ: 0.65 + 0.9 * unit(hash2(cx, cz, seed + 127)),
                scaleY: 0.5 + 0.55 * unit(hash2(cx, cz, seed + 139)),
                // #762: in the glacial lake the sea's pale cobbles read as white blobs a few metres
                // under clear water. Wet granite there is darker, close to the bed's own stones.
                shade: (freshWater ? 0.42 : 1) * (0.74 + 0.36 * unit(hash2(cx, cz, seed + 151))),
              })
            }
          }
        }
      }

      // The basin keeps low grass and cobbles. The remaining anchored species are marine.
      if (freshWater) continue

      // Exotic alien seaweeds (spiraling whips and scalloped lace fans, depth 1.2..24 m)
      if (seaweed.length < MAX_SEAWEED && depth >= 1.2 && depth <= 24 && slopeDiff < 0.48) {
        const weedRoll = unit(hash2(cx, cz, seed + 163))
        const weedMax = weedLookScale * smoothstepNum(1.2, 2.6, depth) * (1 - 0.5 * smoothstepNum(16, 24, depth))
        if (weedRoll < weedMax) {
          const weedGrove = fbm(x * 0.013, z * 0.013, weedSeed, 2)
          // Mire and Alpine shelves, once carpeted with mushrooms (#186), grow more weed instead.
          if (weedRoll < smoothstepNum(-0.22, 0.28, weedGrove) * weedMax) {
            const height = Math.min(depth - 0.6, 1.15 + 2.45 * unit(hash2(cx, cz, seed + 179)))
            if (height >= 0.65) {
              const pal = seaweedPalette(look, unit(hash2(cx, cz, seed + 191)), unit(hash2(cx, cz, seed + 197)))
              seaweed.push({
                x,
                y,
                z,
                yaw: unit(hash2(cx, cz, seed + 211)) * Math.PI * 2,
                phase: unit(hash2(cx, cz, seed + 223)) * Math.PI * 2,
                height,
                scaleXZ: 0.8 + 0.85 * unit(hash2(cx, cz, seed + 229)),
                ...pal,
              })
            }
          }
        }
      }

      // Towering alien kelp forests (ribbon stipes with glowing bladders, depth 3.2..34 m)
      if (kelp.length < MAX_KELP && depth >= 3.2 && depth <= 34) {
        const kelpRoll = unit(hash2(cx, cz, seed + 241))
        const kelpMax = kelpLookScale * smoothstepNum(3.2, 6.0, depth) * (1 - 0.4 * smoothstepNum(24, 34, depth))
        if (kelpRoll < kelpMax) {
          const grove = fbm(x * 0.0085, z * 0.0085, kelpSeed, 2)
          if (kelpRoll < smoothstepNum(-0.24, 0.16, grove) * kelpMax) {
            const kx = wrapCoord(x + (unit(hash2(cx, cz, seed + 251)) - 0.5) * spacing * 0.45, data.size)
            const kz = wrapCoord(z + (unit(hash2(cx, cz, seed + 257)) - 0.5) * spacing * 0.45, data.size)
            const ky = s.heightAt(kx, kz)
            const kDepth = sea - ky
            if (kDepth >= 3.2 && kDepth <= 34 && !nearCavern(data, kx, kz, 10) && clearOfStructures(kx, kz, 1)) {
              const groveWeight = smoothstepNum(-0.18, 0.32, grove)
              const rawH = 4.2 + 12.6 * (0.35 + 0.65 * groveWeight) * unit(hash2(cx, cz, seed + 269))
              // Keep open-water kelp crown pods (KELP_CROWN_TOP * height) cleanly below default 2.4 m
              // swell troughs (~1.2 m below mean sea) so upper orbs stay submerged and refracted, while
              // preserving shallow shoaled coastal kelp (height >= 2.1, y + height <= sea - 1.3; #700).
              const height = Math.min(kelpRoom(kDepth), rawH)
              const girth = 0.78 + 0.78 * unit(hash2(cx, cz, seed + 313))
              if (height >= 2.1 && clearOfStructures(kx, kz, girth) && !occupancy.overlaps(kx, kz, girth * SceneryCatalog.kelp.radius, SceneryCatalog.kelp.clearance)) {
                const pal = kelpPalette(look, unit(hash2(cx, cz, seed + 277)), unit(hash2(cx, cz, seed + 283)))
                occupancy.register({ x: kx, z: kz, radius: girth * SceneryCatalog.kelp.radius, clearance: SceneryCatalog.kelp.clearance, category: 'kelp' })
                kelp.push({
                  x: kx,
                  y: ky,
                  z: kz,
                  yaw: unit(hash2(cx, cz, seed + 293)) * Math.PI * 2,
                  phase: unit(hash2(cx, cz, seed + 307)) * Math.PI * 2,
                  height,
                  girth,
                  ...pal,
                })
              }
            }
          }
        }
      }

      // Luminous sea-pen & pearl-lantern plumes (depth 1.4..30 m)
      if (lanterns.length < MAX_LANTERNS && depth >= 1.4 && depth <= 30 && slopeDiff < 0.48) {
        const lanRoll = unit(hash2(cx, cz, seed + 367))
        const lanMax = lanLookScale * smoothstepNum(1.4, 3.2, depth) * (1 - 0.4 * smoothstepNum(20, 30, depth))
        if (lanRoll < (lanMax < 0.9 ? lanMax : 0.9)) {
          const lanPatch = fbm(x * 0.012 + 19, z * 0.012 - 11, lanternSeed, 2)
          const lanChance = Math.min(0.9, smoothstepNum(-0.2, 0.28, lanPatch) * lanMax)
          if (lanRoll < lanChance) {
            const height = Math.min(depth - 0.7, 0.95 + 3.25 * unit(hash2(cx, cz, seed + 373)))
            if (height >= 0.85) {
              const pal = lanternPalette(look, unit(hash2(cx, cz, seed + 397)), unit(hash2(cx, cz, seed + 401)))
              lanterns.push({
                x,
                y,
                z,
                yaw: unit(hash2(cx, cz, seed + 379)) * Math.PI * 2,
                phase: unit(hash2(cx, cz, seed + 383)) * Math.PI * 2,
                height,
                scaleXZ: 0.82 + 0.85 * unit(hash2(cx, cz, seed + 389)),
                ...pal,
              })
            }
          }
        }
      }
    }
  }

  // Freshwater lake pondweed / elodea ribbons (#762): dense lush green clusters along shallow-to-mid
  // cobble benches inside freshwater lakes, sharing the single seabed-grass draw.
  const freshLakeRev1 = freshWater && alpineRevision(data.settings) >= 1 && !freshMultiLake
  const multiLakes: Array<{ x: number; z: number; radius: number; waterY: number; primary: boolean }> = []
  if (freshMultiLake) {
    for (const lk of data.inlandLakes ?? []) {
      multiLakes.push({ x: lk.x, z: lk.z, radius: lk.radius, waterY: lk.surface, primary: lk.primary })
    }
    multiLakes.sort((a, b) => (a.primary === b.primary ? b.radius - a.radius : a.primary ? -1 : 1))
    for (const wb of waterBodiesOf(data, sea, seaKind)) {
      if (wb.salinity >= 0.1 || (wb.kind !== 'lake' && wb.kind !== 'tarn' && wb.kind !== 'pond')) continue
      if (!wb.center || !wb.radius || wb.radius < 20) continue
      const wx = wb.center.x, wz = wb.center.z, wr = wb.radius
      const dup = multiLakes.some(m => {
        const dx = wrapDelta(m.x, wx, data.size), dz = wrapDelta(m.z, wz, data.size)
        return dx * dx + dz * dz < 36 * 36
      })
      if (!dup) multiLakes.push({ x: wx, z: wz, radius: wr, waterY: wb.elevation, primary: false })
    }
    const pondSeed = subSeed(data.seed, 981)
    let totalPond = 0
    let totalCobbles = 0
    // A lake or tarn at or above the ice line is drawn as ice with snow drifted over it: no weed under it (#834).
    const iceLine = Math.fround(alpineIceLine(data))
    if (allowFreshFlora) for (let li = 0; li < multiLakes.length && totalPond < 1650; li++) {
      const lk = multiLakes[li]
      const waterY = lk.waterY
      const pondStep = lk.primary ? 3.5 : 4.3
      const perLakeGrassCap = lk.primary ? 520 : lk.radius >= 55 ? 320 : 140
      const perLakeCobbleCap = lk.primary ? 160 : lk.radius >= 55 ? 95 : 45
      const span = Math.min(half - 4, lk.radius + 20)
      const minX = lk.x - span, maxX = lk.x + span
      const minZ = lk.z - span, maxZ = lk.z + span
      const nxCells = Math.max(1, Math.floor((maxX - minX) / pondStep))
      const nzCells = Math.max(1, Math.floor((maxZ - minZ) / pondStep))
      const lkSeed = subSeed(pondSeed, li * 73 + 5)
      let addedPond = 0
      let addedCobbles = 0
      const maxRSq = (lk.radius + 18) * (lk.radius + 18)
      for (let pz = 0; pz < nzCells && addedPond < perLakeGrassCap && grass.length < MAX_SEAGRASS; pz++) {
        if (pz % 8 === 0) yield
        for (let px = 0; px < nxCells && addedPond < perLakeGrassCap && grass.length < MAX_SEAGRASS; px++) {
          const rx = unit(hash2(px, pz, lkSeed))
          const rz = unit(hash2(px, pz, lkSeed + 13))
          const x = wrapCoord(minX + (px + 0.12 + 0.76 * rx) * pondStep, data.size)
          const z = wrapCoord(minZ + (pz + 0.12 + 0.76 * rz) * pondStep, data.size)
          const dxL = wrapDelta(x, lk.x, data.size), dzL = wrapDelta(z, lk.z, data.size)
          if (dxL * dxL + dzL * dzL > maxRSq) continue
          const y = s.heightAt(x, z)
          const depth = waterY - y
          if (depth < 0.82 || depth > 11.5) continue
          // Weed grows only under the lake itself (#834). Ground below the lake's level but outside its
          // water is dry: an outlet's channel dropping away from the rim, or a hollow behind the bank,
          // where the clumps stood in the open (in snow, beside the frozen tarn of Alpine 894493).
          const underLake = dxL * dxL + dzL * dzL <= lk.radius * lk.radius && Math.fround(waterY) < iceLine
          if (nearCavern(data, x, z, 10)) continue
          const ny = s.normalAt(x, z, n).y
          if (1 - ny >= 0.44) continue
          if (!clearOfStructures(x, z, 0)) continue
          const clump = fbm(x * 0.038, z * 0.038, meadowSeed + 7, 2)
          const roll = unit(hash2(px, pz, lkSeed + 29))
          const depthWeight = smoothstepNum(0.82, 1.6, depth) * (1 - 0.55 * smoothstepNum(6.5, 11.5, depth))
          const chance = 0.86 * depthWeight * smoothstepNum(-0.30, 0.18, clump)
          if (roll < chance && totalPond < 1650) {
            if (!underLake) continue
            const tintShift = unit(hash2(px, pz, lkSeed + 41))
            const brightRoll = unit(hash2(px, pz, lkSeed + 53))
            const rawScale = 1.05 + 1.25 * unit(hash2(px, pz, lkSeed + 89))
            const safeScale = Math.min(rawScale, Math.max(0.42, (depth - 0.35) * 0.72))
            grass.push({
              x, y, z,
              yaw: unit(hash2(px, pz, lkSeed + 67)) * Math.PI * 2,
              phase: unit(hash2(px, pz, lkSeed + 79)) * Math.PI * 2,
              scale: safeScale,
              ...pondweedTint(brightRoll, tintShift, depth, safeScale),
              surface: waterY,
            })
            addedPond++
            totalPond++
          } else if (
            addedCobbles < perLakeCobbleCap && totalCobbles < 650 && cobbles.length < MAX_COBBLES
            && depth >= 1.1 && depth <= 8.5
          ) {
            const cobbleRoll = unit(hash2(px, pz, lkSeed + 109))
            const cobbleDepth = smoothstepNum(8.5, 4.0, depth)
            if (cobbleRoll < (0.14 + 0.30 * smoothstepNum(0.0, 0.35, -clump)) * cobbleDepth) {
              cobbles.push({
                x, y, z,
                yaw: unit(hash2(px, pz, lkSeed + 113)) * Math.PI * 2,
                scaleXZ: 0.65 + 0.9 * unit(hash2(px, pz, lkSeed + 127)),
                scaleY: 0.5 + 0.55 * unit(hash2(px, pz, lkSeed + 139)),
                shade: 0.42 * (0.74 + 0.36 * unit(hash2(px, pz, lkSeed + 151))),
                surface: waterY,
              })
              addedCobbles++
              totalCobbles++
            }
          }
        }
      }
    }
  } else if (freshLakeRev1 && allowFreshFlora) {
    const frame = sierraBasinFrame(data)
    const lk = frame.lake
    const pondSeed = subSeed(data.seed, 981)
    const pondStep = 3.2
    const maxFreshGrass = 1500
    const span = Math.min(half - 4, lk.radius + 24)
    const minX = lk.centre.x - span, maxX = lk.centre.x + span
    const minZ = lk.centre.z - span, maxZ = lk.centre.z + span
    const nxCells = Math.max(1, Math.floor((maxX - minX) / pondStep))
    const nzCells = Math.max(1, Math.floor((maxZ - minZ) / pondStep))
    let addedPond = 0
    for (let pz = 0; pz < nzCells && addedPond < maxFreshGrass && grass.length < MAX_SEAGRASS; pz++) {
      if (pz % 8 === 0) yield
      for (let px = 0; px < nxCells && addedPond < maxFreshGrass && grass.length < MAX_SEAGRASS; px++) {
        const rx = unit(hash2(px, pz, pondSeed))
        const rz = unit(hash2(px, pz, pondSeed + 13))
        const x = wrapCoord(minX + (px + 0.12 + 0.76 * rx) * pondStep, data.size)
        const z = wrapCoord(minZ + (pz + 0.12 + 0.76 * rz) * pondStep, data.size)
        const y = s.heightAt(x, z)
        const depth = sea - y
        if (depth < 0.82 || depth > 11.5) continue
        if (isInlandWaterAt(data, x, z, sea)) continue
        if (nearCavern(data, x, z, 10)) continue
        const ny = s.normalAt(x, z, n).y
        if (1 - ny >= 0.44) continue
        if (!clearOfStructures(x, z, 0)) continue
        const clump = fbm(x * 0.038, z * 0.038, meadowSeed + 7, 2)
        const roll = unit(hash2(px, pz, pondSeed + 29))
        const depthWeight = smoothstepNum(0.82, 1.6, depth) * (1 - 0.55 * smoothstepNum(6.5, 11.5, depth))
        const chance = 0.86 * depthWeight * smoothstepNum(-0.30, 0.18, clump)
        if (roll >= chance) continue
        const tintShift = unit(hash2(px, pz, pondSeed + 41))
        const brightRoll = unit(hash2(px, pz, pondSeed + 53))
        const scale = 1.05 + 1.25 * unit(hash2(px, pz, pondSeed + 89))
        grass.push({
          x,
          y,
          z,
          yaw: unit(hash2(px, pz, pondSeed + 67)) * Math.PI * 2,
          phase: unit(hash2(px, pz, pondSeed + 79)) * Math.PI * 2,
          scale,
          ...pondweedTint(brightRoll, tintShift, depth, scale),
        })
        addedPond++
      }
    }
  }

  // Fish shoals: freshwater lakes populate 3 distinct depth bands (shallow minnows, mid-water
  // rainbow/brook trout & golden char, deep lake trout); marine worlds keep their ocean shoals.
  yield
  const shoalSeed = subSeed(data.seed, 93)
  if (freshMultiLake && allowFreshShoals) {
    type FreshBand = 0 | 1 | 2
    const fShoals: { x: number; y: number; z: number; depth: number; r: number; band: FreshBand; species: number; waterY: number; lidClear: number }[] = []
    let totalShoals = 0
    const MAX_MULTI_SHOALS = 48
    const iceLine = Math.fround(alpineIceLine(data))
    // Fish beneath a frozen lake lid require real liquid volume and clearance below the ice (#1296 P1).
    const ICE_LID_CLEARANCE = 1.5
    for (let li = 0; li < multiLakes.length && totalShoals < MAX_MULTI_SHOALS; li++) {
      const lk = multiLakes[li]
      const waterY = lk.waterY
      const frozenLid = Math.fround(waterY) >= iceLine
      const lidClear = frozenLid ? ICE_LID_CLEARANCE : 0
      const lkShoalSeed = subSeed(shoalSeed, li * 89 + 7)
      const isLarge = lk.radius >= 55
      const bandSpecs: ReadonlyArray<{
        band: FreshBand
        dMin: number
        dMax: number
        minWater: number
        minDist: number
        cap: number
        tries: number
        salt: number
      }> = [
        { band: 0, dMin: 0.90, dMax: 3.6, minWater: 0.72, minDist: 11.0, cap: lk.primary ? 6 : isLarge ? 4 : 2, tries: 340, salt: 101 },
        { band: 1, dMin: 2.2, dMax: 9.2, minWater: 1.6, minDist: 13.5, cap: lk.primary ? 7 : isLarge ? 5 : 2, tries: 360, salt: 202 },
        { band: 2, dMin: 6.2, dMax: 24.0, minWater: 3.8, minDist: 18.0, cap: lk.primary ? 3 : isLarge ? 3 : 1, tries: 280, salt: 303 },
      ]
      for (const spec of bandSpecs) {
        let placedInBand = 0
        const minDSq = spec.minDist * spec.minDist
        for (let i = 0; i < spec.tries && placedInBand < spec.cap && totalShoals < MAX_MULTI_SHOALS; i++) {
          const r01 = (k: number) => unit(hash2(i, k + spec.salt, lkShoalSeed))
          const ang = r01(0) * Math.PI * 2
          const dist = Math.sqrt(r01(1)) * lk.radius * 0.96
          const x = wrapCoord(lk.x + Math.cos(ang) * dist, data.size)
          const z = wrapCoord(lk.z + Math.sin(ang) * dist, data.size)
          const bedY = s.heightAt(x, z)
          const depth = waterY - bedY
          if (depth < spec.dMin + lidClear || depth > spec.dMax) continue
          if (nearCavern(data, x, z, 10)) continue
          if (!clearOfStructures(x, z, 4)) continue
          const orbitR = spec.band === 0
            ? 1.6 + 1.0 * r01(2)
            : spec.band === 1
              ? 2.0 + 1.5 * r01(2)
              : 3.0 + 2.0 * r01(2)
          let safe = true
          let worstBed = bedY
          for (const [ox, oz] of [[orbitR, 0], [-orbitR, 0], [0, orbitR], [0, -orbitR]] as const) {
            const h = s.heightAt(x + ox, z + oz)
            if (waterY - h < spec.minWater + lidClear) { safe = false; break }
            if (h > worstBed) worstBed = h
          }
          if (!safe) continue
          let spaced = true
          for (const prev of fShoals) {
            const dx = wrapDelta(x, prev.x, data.size)
            const dz = wrapDelta(z, prev.z, data.size)
            if (dx * dx + dz * dz < minDSq) { spaced = false; break }
          }
          if (!spaced) continue
          const effDepth = waterY - worstBed
          const maxCy = waterY - Math.max(0.62, lidClear)
          let cy: number
          if (spec.band === 0) {
            cy = Math.min(waterY - Math.max(0.65, lidClear), worstBed + Math.max(0.28, (effDepth - lidClear) * (0.42 + 0.30 * r01(3))))
          } else if (spec.band === 1) {
            const hover = 0.85 + Math.min(2.6, Math.max(0, effDepth - lidClear - 1.3) * (0.28 + 0.52 * r01(3)))
            cy = Math.min(waterY - Math.max(1.05, lidClear), worstBed + hover)
          } else {
            const hover = 1.4 + Math.min(4.8, Math.max(0, effDepth - lidClear - 3.0) * (0.24 + 0.48 * r01(3)))
            cy = Math.min(waterY - Math.max(2.4, lidClear), worstBed + hover)
          }
          if (cy > maxCy || cy < worstBed + 0.30) continue
          fShoals.push({
            x, y: cy, z, depth: effDepth, r: orbitR, band: spec.band, species: placedInBand % 3, waterY, lidClear,
          })
          placedInBand++
          totalShoals++
        }
      }
    }

    for (let si = 0; si < fShoals.length; si++) {
      const sh = fShoals[si]
      const waterY = sh.waterY
      const dir = si % 2 === 0 ? 1 : -1
      const pace = sh.band === 0
        ? dir * (0.58 + 0.26 * unit(hash2(si, 11, shoalSeed)))
        : sh.band === 1
          ? dir * (0.34 + 0.18 * unit(hash2(si, 11, shoalSeed)))
          : dir * (0.20 + 0.12 * unit(hash2(si, 11, shoalSeed)))
      const lead = unit(hash2(si, 13, shoalSeed)) * Math.PI * 2
      const nFish = sh.band === 0
        ? 14 + Math.round(6 * unit(hash2(si, 7, shoalSeed)))
        : sh.band === 1
          ? 12 + Math.round(6 * unit(hash2(si, 7, shoalSeed)))
          : 8 + Math.round(4 * unit(hash2(si, 7, shoalSeed)))
      const topClear = Math.max(sh.band === 0 ? 0.56 : 0.85, sh.lidClear)
      const maxHeadroomUp = Math.max(0.05, (waterY - topClear - sh.y) * 0.55)
      const maxClearDown = Math.max(0.05, (sh.y - (waterY - sh.depth) - 0.28) * 0.55)
      const safeVert = Math.min(sh.band === 0 ? 0.18 : 0.42, maxHeadroomUp, maxClearDown)
      for (let fi = 0; fi < nFish; fi++) {
        const r01 = (k: number) => unit(hash2(si * 43 + fi, k, shoalSeed + 199))
        const angle = lead - dir * 2.4 * r01(0) ** 1.45
        const ringScale = sh.band === 0 ? 0.66 + 0.50 * r01(1) : 0.64 + 0.62 * r01(1)
        const radius = Math.max(1.06, sh.r * ringScale)
        const cyOff = (r01(2) - 0.5) * 2 * safeVert * 0.5
        const cy = Math.min(waterY - topClear, Math.max(waterY - sh.depth + 0.30, sh.y + cyOff))
        const bobAmp = Math.min(sh.band === 0 ? 0.08 : 0.24, Math.max(0.03, (waterY - 0.52 - cy) * 0.5))
        const hue = r01(3)
        let rCol: number, gCol: number, bCol: number, fScale: number
        if (sh.band === 0) {
          fScale = 0.24 + 0.14 * r01(5)
          rCol = 0.78 + 0.14 * hue
          gCol = 0.88 + 0.08 * hue
          bCol = 0.74 + 0.14 * (1 - hue)
        } else if (sh.band === 1) {
          fScale = 0.48 + 0.24 * r01(5)
          if (sh.species === 0) {
            rCol = 0.86 + 0.14 * hue
            gCol = 0.72 + 0.16 * (1 - hue)
            bCol = 0.80 + 0.16 * (1 - hue)
          } else if (sh.species === 1) {
            rCol = 0.68 + 0.26 * hue
            gCol = 0.78 + 0.10 * (1 - hue)
            bCol = 0.44 + 0.12 * (1 - hue)
          } else {
            rCol = 0.96 + 0.04 * hue
            gCol = 0.76 + 0.12 * hue
            bCol = 0.36 + 0.14 * (1 - hue)
          }
        } else {
          fScale = 0.82 + 0.36 * r01(5)
          rCol = 0.64 + 0.14 * hue
          gCol = 0.80 + 0.12 * hue
          bCol = 0.84 + 0.12 * (1 - hue)
        }
        fish.push({
          cx: sh.x,
          cy,
          cz: sh.z,
          radius,
          speed: pace,
          phase: angle,
          bobAmp,
          scale: fScale,
          r: rCol,
          g: gCol,
          b: bCol,
        })
      }
    }
  } else if (freshLakeRev1 && allowFreshShoals) {
    const frame = sierraBasinFrame(data)
    const lk = frame.lake
    const nearOrigin = frame.origin
    type FreshBand = 0 | 1 | 2 // 0 = shallow minnows, 1 = mid-water trout/char, 2 = deep lake trout
    const fShoals: { x: number; y: number; z: number; depth: number; r: number; band: FreshBand; species: number }[] = []
    const bandSpecs: ReadonlyArray<{
      band: FreshBand
      dMin: number
      dMax: number
      minWater: number
      minDist: number
      cap: number
      tries: number
      nearTries: number
      salt: number
    }> = [
      { band: 0, dMin: 0.95, dMax: 3.6, minWater: 0.78, minDist: 12.0, cap: 15, tries: 560, nearTries: 180, salt: 101 },
      { band: 1, dMin: 2.4, dMax: 9.2, minWater: 1.7, minDist: 15.0, cap: 18, tries: 620, nearTries: 200, salt: 202 },
      { band: 2, dMin: 6.8, dMax: 18.5, minWater: 4.2, minDist: 21.0, cap: 9, tries: 420, nearTries: 0, salt: 303 },
    ]
    for (const spec of bandSpecs) {
      let placedInBand = 0
      const minDSq = spec.minDist * spec.minDist
      for (let i = 0; i < spec.tries && placedInBand < spec.cap; i++) {
        const r01 = (k: number) => unit(hash2(i, k + spec.salt, shoalSeed))
        const ang = r01(0) * Math.PI * 2
        const nearFocus = i < spec.nearTries
        const maxR = nearFocus ? Math.min(72, lk.radius * 0.52) : lk.radius * 0.96
        const dist = Math.sqrt(r01(1)) * maxR
        const oxBase = nearFocus ? nearOrigin.x : lk.centre.x
        const ozBase = nearFocus ? nearOrigin.z : lk.centre.z
        const x = wrapCoord(oxBase + Math.cos(ang) * dist, data.size)
        const z = wrapCoord(ozBase + Math.sin(ang) * dist, data.size)
        const bedY = s.heightAt(x, z)
        const depth = sea - bedY
        if (depth < spec.dMin || depth > spec.dMax) continue
        if (isInlandWaterAt(data, x, z, sea)) continue
        if (nearCavern(data, x, z, 10)) continue
        if (!clearOfStructures(x, z, 4)) continue
        const orbitR = spec.band === 0
          ? 1.7 + 1.1 * r01(2)
          : spec.band === 1
            ? 2.1 + 1.6 * r01(2)
            : 3.2 + 2.2 * r01(2)
        let safe = true
        let worstBed = bedY
        for (const [ox, oz] of [[orbitR, 0], [-orbitR, 0], [0, orbitR], [0, -orbitR]] as const) {
          const h = s.heightAt(x + ox, z + oz)
          if (sea - h < spec.minWater || isInlandWaterAt(data, x + ox, z + oz, sea)) { safe = false; break }
          if (h > worstBed) worstBed = h
        }
        if (!safe) continue
        let spaced = true
        for (const prev of fShoals) {
          const dx = wrapDelta(x, prev.x, data.size)
          const dz = wrapDelta(z, prev.z, data.size)
          if (dx * dx + dz * dz < minDSq) { spaced = false; break }
        }
        if (!spaced) continue
        const effDepth = sea - worstBed
        let cy: number
        if (spec.band === 0) {
          // Sunlit shallow minnow clouds: keep comfortably below surface (cy <= sea - 0.65) and above cobbles.
          cy = Math.min(sea - 0.65, worstBed + Math.max(0.28, effDepth * (0.42 + 0.30 * r01(3))))
        } else if (spec.band === 1) {
          // Mid-water trout & char cruising over sunken benches and logs.
          const hover = 0.85 + Math.min(2.6, (effDepth - 1.3) * (0.28 + 0.52 * r01(3)))
          cy = Math.min(sea - 1.05, worstBed + hover)
        } else {
          // Deep cold-water lake trout cruising deep emerald drop-offs.
          const hover = 1.4 + Math.min(4.2, (effDepth - 3.2) * (0.24 + 0.48 * r01(3)))
          cy = Math.min(sea - 2.4, worstBed + hover)
        }
        if (cy > sea - 0.62) continue
        fShoals.push({
          x, y: cy, z, depth: effDepth, r: orbitR, band: spec.band, species: placedInBand % 3,
        })
        placedInBand++
      }
    }

    for (let si = 0; si < fShoals.length; si++) {
      const sh = fShoals[si]
      const dir = si % 2 === 0 ? 1 : -1
      const pace = sh.band === 0
        ? dir * (0.58 + 0.26 * unit(hash2(si, 11, shoalSeed)))
        : sh.band === 1
          ? dir * (0.34 + 0.18 * unit(hash2(si, 11, shoalSeed)))
          : dir * (0.20 + 0.12 * unit(hash2(si, 11, shoalSeed)))
      const lead = unit(hash2(si, 13, shoalSeed)) * Math.PI * 2
      const nFish = sh.band === 0
        ? 16 + Math.round(6 * unit(hash2(si, 7, shoalSeed)))
        : sh.band === 1
          ? 14 + Math.round(6 * unit(hash2(si, 7, shoalSeed)))
          : 8 + Math.round(4 * unit(hash2(si, 7, shoalSeed)))
      const topClear = sh.band === 0 ? 0.56 : 0.85
      const maxHeadroomUp = Math.max(0.05, (sea - topClear - sh.y) * 0.55)
      const maxClearDown = Math.max(0.05, (sh.y - (sea - sh.depth) - 0.28) * 0.55)
      const safeVert = Math.min(sh.band === 0 ? 0.18 : 0.42, maxHeadroomUp, maxClearDown)
      for (let fi = 0; fi < nFish; fi++) {
        const r01 = (k: number) => unit(hash2(si * 43 + fi, k, shoalSeed + 199))
        const angle = lead - dir * 2.4 * r01(0) ** 1.45
        const ringScale = sh.band === 0 ? 0.66 + 0.50 * r01(1) : 0.64 + 0.62 * r01(1)
        const radius = Math.max(1.06, sh.r * ringScale)
        const cyOff = (r01(2) - 0.5) * 2 * safeVert * 0.5
        const cy = Math.min(sea - topClear, Math.max(sea - sh.depth + 0.30, sh.y + cyOff))
        const bobAmp = Math.min(sh.band === 0 ? 0.08 : 0.24, Math.max(0.03, (sea - 0.52 - cy) * 0.5))
        const hue = r01(3)
        let rCol: number, gCol: number, bCol: number, fScale: number
        if (sh.band === 0) {
          // Sunlit silver-olive minnows.
          fScale = 0.24 + 0.14 * r01(5)
          rCol = 0.78 + 0.14 * hue
          gCol = 0.88 + 0.08 * hue
          bCol = 0.74 + 0.14 * (1 - hue)
        } else if (sh.band === 1) {
          // Mid-water trout & char: 0 = rainbow trout, 1 = brook trout, 2 = golden char.
          fScale = 0.48 + 0.24 * r01(5)
          if (sh.species === 0) {
            // Rainbow trout: iridescent rose-silver flank.
            rCol = 0.86 + 0.14 * hue
            gCol = 0.72 + 0.16 * (1 - hue)
            bCol = 0.80 + 0.16 * (1 - hue)
          } else if (sh.species === 1) {
            // Brook trout: speckled olive-amber.
            rCol = 0.68 + 0.26 * hue
            gCol = 0.78 + 0.10 * (1 - hue)
            bCol = 0.44 + 0.12 * (1 - hue)
          } else {
            // Golden char: warm sunlit gold-amber.
            rCol = 0.96 + 0.04 * hue
            gCol = 0.76 + 0.12 * hue
            bCol = 0.36 + 0.14 * (1 - hue)
          }
        } else {
          // Deep cold-water lake trout: larger stately silver-emerald-slate.
          fScale = 0.82 + 0.36 * r01(5)
          rCol = 0.64 + 0.14 * hue
          gCol = 0.80 + 0.12 * hue
          bCol = 0.84 + 0.12 * (1 - hue)
        }
        fish.push({
          cx: sh.x,
          cy,
          cz: sh.z,
          radius,
          speed: pace,
          phase: angle,
          bobAmp,
          scale: fScale,
          r: rCol,
          g: gCol,
          b: bCol,
        })
      }
    }
  } else if (freshWater ? allowFreshShoals : (allowMarineShoals || allowColdShoals)) {
    // Marine worlds: prioritize shallow-to-mid coastal lagoons (depth 2.4..14 m), then fill out to 26 m.
    const shoals: { x: number; y: number; z: number; depth: number; r: number }[] = []
    const minDistSq = 85 * 85
    for (const [dMin, dMax] of [[2.4, 14], [14, 26]] as const) {
      for (let i = 0; i < 420 && shoals.length < MAX_SHOALS; i++) {
        const r01 = (k: number) => unit(hash2(i, k + (dMin > 10 ? 17 : 0), shoalSeed))
        const x = -half + (0.08 + 0.84 * r01(0)) * data.size
        const z = -half + (0.08 + 0.84 * r01(1)) * data.size
        const bedY = s.heightAt(x, z)
        const depth = sea - bedY
        if (depth < dMin || depth > dMax) continue
        if (isInlandWaterAt(data, x, z, sea)) continue
        if (nearCavern(data, x, z, 10)) continue
        if (!clearOfStructures(x, z, 6)) continue
        const orbitR = 1.9 + 2.4 * r01(2)
        let safe = true
        let worstBed = bedY
        for (const [ox, oz] of [[orbitR, 0], [-orbitR, 0], [0, orbitR], [0, -orbitR]] as const) {
          const h = s.heightAt(x + ox, z + oz)
          if (sea - h < 2.0 || isInlandWaterAt(data, x + ox, z + oz, sea)) { safe = false; break }
          if (h > worstBed) worstBed = h
        }
        if (!safe) continue
        let spaced = true
        for (const prev of shoals) {
          const dx = wrapDelta(x, prev.x, data.size)
          const dz = wrapDelta(z, prev.z, data.size)
          if (dx * dx + dz * dz < minDistSq) { spaced = false; break }
        }
        if (!spaced) continue
        const hover = 1.1 + Math.min(3.1, (sea - worstBed - 2.0) * (0.3 + 0.65 * r01(3)))
        const cy = Math.min(sea - 1.15, worstBed + hover)
        if (cy > sea - 0.95) continue
        shoals.push({ x, y: cy, z, depth: sea - worstBed, r: orbitR })
      }
    }

    const reef = isFeaturePermitted(ctx, 'fauna:tropic-sea')
    for (let si = 0; si < shoals.length; si++) {
      const sh = shoals[si]
      const dir = si % 2 === 0 ? 1 : -1
      // One pace for the whole school, so it stays a school: fish that each kept their own would
      // spread round the loop within a minute. Each fish varies its pace in the shader, in bounds.
      const pace = dir * (0.34 + 0.26 * unit(hash2(si, 11, shoalSeed)))
      const lead = unit(hash2(si, 13, shoalSeed)) * Math.PI * 2
      const species = reef ? (si + (shoalSeed >>> 0)) % REEF_FISH.length : undefined
      const loose = species === PARROTFISH
      const count = (loose ? 5 : 14) + Math.round((loose ? 2 : 4) * unit(hash2(si, 7, shoalSeed)))
      const nFish = Math.min(MAX_FISH_PER_SHOAL, count)
      const formation = species === undefined ? undefined : reefFormation(species, nFish, sh.r)
      const maxHeadroomUp = Math.max(0.1, (sea - 0.9 - sh.y) * 0.65)
      const maxClearDown = Math.max(0.1, (sh.y - (sea - sh.depth) - 0.5) * 0.65)
      const safeVert = Math.min(0.45, maxHeadroomUp, maxClearDown)
      for (let fi = 0; fi < nFish; fi++) {
        const r01 = (k: number) => unit(hash2(si * 31 + fi, k, shoalSeed + 99))
        const seat = formation?.(fi, r01(0), r01(1))
        const angle = lead - dir * (seat?.lag ?? 2.3 * r01(0) ** 1.5)
        const cyOff = (r01(2) - 0.5) * 2 * safeVert * (seat ? .92 : .55)
        const cy = Math.min(sea - 0.95, Math.max(sea - sh.depth + 0.6, sh.y + cyOff))
        const bobAmp = Math.min(0.28, Math.max(0.04, (sea - 0.9 - cy) * 0.5))
        const hue = r01(3)
        const rCol = tropical ? (hue < 0.35 ? 1.0 : hue < 0.7 ? 0.55 : 0.92) : 0.72 + 0.22 * hue
        const gCol = tropical ? (hue < 0.35 ? 0.72 : hue < 0.7 ? 0.95 : 0.9) : 0.85 + 0.14 * hue
        const bCol = tropical ? (hue < 0.35 ? 0.28 : hue < 0.7 ? 1.0 : 0.5) : 0.98
        fish.push({
          cx: sh.x,
          cy,
          cz: sh.z,
          radius: seat?.radius ?? sh.r * (0.62 + 0.65 * r01(1)),
          speed: pace,
          phase: angle,
          bobAmp,
          ...(species === undefined ? {} : { species, beat: (lead + fi*2.399963) % (2*Math.PI) }),
          scale: species === undefined ? 0.55 + 0.4 * r01(5)
            : REEF_FISH[species].scale * (1 + SIZE_SPREAD * (2*r01(5)-1)),
          r: reef ? .91 + .09 * hue : rCol,
          g: reef ? .94 + .06 * hue : gCol,
          b: reef ? 1 - .07 * hue : bCol,
        })
      }
    }
  }

  yield
  // Decide lower priority plants after every kelp root has reserved its ground.
  const reserve = (x: number, z: number, scale: number, category: 'cobble' | 'seaweed' | 'lantern' | 'seagrass') => {
    const entry = SceneryCatalog[category]
    const radius = scale * entry.radius
    if (occupancy.overlaps(x, z, radius, entry.clearance)) return false
    occupancy.register({ x, z, radius, clearance: entry.clearance, category })
    return true
  }
  const layout: SeabedLifeLayout = {
    kelp, fish,
    cobbles: cobbles.filter(p => reserve(p.x, p.z, p.scaleXZ, 'cobble')),
    seaweed: seaweed.filter(p => reserve(p.x, p.z, p.scaleXZ, 'seaweed')),
    lanterns: lanterns.filter(p => reserve(p.x, p.z, p.scaleXZ, 'lantern')),
    grass: grass.filter(p => reserve(p.x, p.z, p.scale, 'seagrass')),
    vents: allowVents ? placeThermalVents(data, s, sea, occupancy) : [],
  }
  if (ventsOn) {
    if (tropical) yield
    seabedSites.set(reefLayout, { kelp, vents: layout.vents, patches: tropical ? sandPatches(layout) : undefined })
  }
  for (const [name, room] of Object.entries(BED_ROOM)) keepPlants(data, name, layout[name as keyof typeof BED_ROOM], room as (thing: { x: number; z: number }) => number)
  return layout
}

export { PATCHES, MAX_COBBLES, MAX_SEAGRASS, MAX_KELP, MAX_SEAWEED, MAX_LANTERNS, MAX_SHOALS, MAX_FISH_PER_SHOAL, standingLife }
