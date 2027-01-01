/**
 * Issue 725: how much dust a point on the ground gives off, and in what colour. The one lookup
 * every vehicle dust source uses (wheels, tank tracks, hover cushions and jet wash, landings), so
 * no vehicle or world is special.
 *
 * The owner (15 December 2026): "each terrain surface needs to emit more or less dust in addition
 * to being colored perfectly ... The floor of the cave should be clean, hard rock, so there should
 * be no dust whatsoever. This dust is also not matching the color of the rock surface."
 *
 * What the ground is made of comes from `terrain.surfaceAt`, which reads the heightfield only.
 * Two cases it cannot see are decided here, from the emission point's height:
 *  - inside a cave (`terrain.isInsideCavernAt`): caverns, tunnels, volcano chambers and sea caves
 *    are floored with clean rock drawn over the carved heightfield. Their amount is `cave`.
 *  - on something that is not the ground: a deck, a structure, a bridge, an arch or cave rock, found
 *    as an emission point standing more than DECK_LIFT above the heightfield. Their amount is `deck`.
 * Ground within a little of the water's surface is wet and gives a pale spray (`wet`).
 *
 * Amounts are relative to dry soil, one registry entry per surface (fx.dustAmount.*), so the
 * owner can tune the table live. 0 gives none at all. `fx.dustScale` (the cloud size he chose,
 * 1.35) stays on top in the particle shader. The colour is the ground's drawn palette colour at
 * that point (groundTone.ts), toned only a little, so dust reads as the ground it rose from.
 *
 * Outside Fire the emitters already sample these inputs. `surfaceAt` and `heightAt`
 * are the reads they made before; the cave test is a bounds check per cavern.
 */
import { defineParam } from '../../../shared/params'
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, groups } from '../../core/physics'
import type { SurfaceKind } from '../../world/terrain/surface'
import { SURFACE_KINDS } from '../../world/terrain/surface'
import { terrainMarsRealism } from '../../../shared/previewParams'
import { marsRealismActive } from '../../world/terrain/marsRegolith'
import { DUSTS, dustStyleFor, type DustStyle } from './treads'
import { fireDustGround, terrainDustColour, tone, type RGB } from './groundTone'
import type { TerrainData } from '../../world/terrain/generate'
import { terrainTriangle, ROCK_NOISE } from '../../world/terrain/rockCover'
import { kalraithObsidianZone, LOOK_KALRAITH, volcanicSoilShare } from '../../world/terrain/regionalGeology'
import { smoothstep } from '../../world/terrain/noise'
import { shaderF16Enabled } from '../../core/shaderF16'
import { shaderNoise3 } from '../../world/terrain/snowCover'
import { seamShift } from '../../world/terrain/seamShift'

/** The surfaces the lookup knows: the terrain's kinds, plus caves, decks and wet ground. */
export type DustSurface = SurfaceKind | 'cave' | 'deck' | 'wet'

/**
 * Dust given off by each surface, relative to dry soil. Loose dry ground gives a lot; clean hard
 * rock, cave floors, ice and decks give none; wet and packed ground very little.
 */
export const DUST_AMOUNTS: Readonly<Record<DustSurface, number>> = {
  sand: 0.95,
  regolith: 0.9,
  dust: 0.8,
  track: 0.75,
  snow: 0.45,
  grass: 0.08,
  glass: 0.12,
  mud: 0.08,
  road: 0.03,
  ice: 0,
  rock: 0,
  cave: 0,
  deck: 0,
  wet: 0.04,
}

const LABELS: Readonly<Record<DustSurface, string>> = {
  sand: 'Dust from sand', regolith: 'Dust from lunar regolith', dust: 'Dust from dry soil and ash',
  track: 'Dust from dirt tracks', snow: 'Spray from snow', grass: 'Dust from grass', glass: 'Dust from obsidian glass',
  mud: 'Dust from mud', road: 'Dust from made roads', ice: 'Dust from ice', rock: 'Dust from bare rock',
  cave: 'Dust from cave floors', deck: 'Dust from decks and structures', wet: 'Spray from wet ground',
}

export const DUST_SURFACES: readonly DustSurface[] = [...SURFACE_KINDS, 'cave', 'deck', 'wet']

/** The registry table, one entry per surface: `fx.dustAmount.<surface>`. */
export const dustAmountParams: Readonly<Record<DustSurface, { readonly value: number }>> = Object.fromEntries(
  DUST_SURFACES.map(s => [s, defineParam<number>({
    id: `fx.dustAmount.${s}`,
    label: LABELS[s],
    group: 'Effects',
    scope: 'client',
    default: DUST_AMOUNTS[s],
    min: 0,
    max: 3,
    step: 0.05,
  })]),
) as unknown as Record<DustSurface, { readonly value: number }>

/** Live amount for a surface: the registry value, never negative or non-finite. */
export function dustAmount(surface: DustSurface): number {
  const v = Number(dustAmountParams[surface].value)
  return Number.isFinite(v) && v > 0 ? v : 0
}

/**
 * Metres an emission point may stand above the heightfield and still be on the ground. Wheel
 * contacts sit on the heightfield to within its triangle error; a deck or a structure is higher.
 */
export const DECK_LIFT = 0.35

/** Pale spray thrown off wet ground (linear RGB). */
export const SPRAY_RGB: Readonly<RGB> = [0.72, 0.78, 0.84]

/** The terrain calls the lookup makes, all optional but `heightAt` so test stand-ins stay small. */
export interface DustTerrain {
  heightAt(x: number, z: number): number
  readonly size: number
  readonly data?: TerrainData
  fireCavityAt?(x: number, z: number): number
  surfaceAt?(x: number, z: number): SurfaceKind
  lookIndex?(): number
  alpineRevision?(): number
  isInsideCavernAt?(x: number, y: number, z: number): boolean
  /** Caverns of every kind and spring hoods (#724); preferred over `isInsideCavernAt` where present. */
  isInsideEnclosureAt?(x: number, y: number, z: number): boolean
  liquidHeightAt?(x: number, z: number): number
  liquidKindAt?(x: number, z: number): 'lava' | 'water' | null
}

const fields = new WeakMap<TerrainData, ReturnType<typeof terrainTriangle>>()

/** Fire's glass can run through an ash field. Match applyBank's loose soil and damp
 * hollows at the contact, using the existing bake and the renderer's noise. */
function fireGround(data: TerrainData, x: number, y: number, z: number, cavity: number, useF16: boolean, out: RGB) {
  if (cavity < -.1) return fireDustGround(0, 0, out)
  let field = fields.get(data)
  if (!field) {
    field = terrainTriangle(data)
    fields.set(data, field)
  }
  const { slope, basalt } = field(x, z)
  const weathered = volcanicSoilShare(y, 1 - slope, basalt, kalraithObsidianZone(x, z, data.size))
  if (!weathered) return fireDustGround(0, 0, out)
  const px = x + seamShift.value.x, pz = z + seamShift.value.y
  const { broad, mid, fine } = ROCK_NOISE
  const m = shaderNoise3(px * mid, y * mid, pz * mid, useF16)
  const f = shaderNoise3(px * fine, y * fine, pz * fine, useF16)
  const soil = weathered * smoothstep(-.035, .085, cavity + m * .045 + f * .018)
  if (!soil) return fireDustGround(0, 0, out)
  const b = shaderNoise3(px * broad, y * broad, pz * broad, useF16)
  const damp = b * .64 + m * .72 + f * .3 + Math.min(.35, Math.max(0, cavity)) * .55
  return fireDustGround(soil, smoothstep(.15, .37, damp), out)
}

/** What `dustSourceAt` found. Reused: read it before the next call. */
export interface DustSource {
  /** The surface it decided on. */
  surface: DustSurface
  /** The terrain's own kind at the point (for styles that need it). */
  kind: SurfaceKind
  /** Dust relative to dry soil; 0 means emit none. */
  amount: number
  /** Linear RGB of the dust. */
  readonly rgb: RGB
  /** Life, size and rise of the dust from this ground. */
  style: DustStyle
}

const scratch: DustSource = { surface: 'dust', kind: 'dust', amount: 0, rgb: [0, 0, 0], style: DUSTS.dust }

/**
 * The dust a point gives off. `y` is the height the dust rises from: a wheel's contact point, or
 * the surface found under a hovering or landing craft. Writes into and returns `out`; allocates nothing.
 */
export function dustSourceAt(terrain: DustTerrain, x: number, y: number, z: number, out: DustSource = scratch,
  renderer?: { hasFeature?(name: string): boolean }, contactKind?: SurfaceKind): DustSource {
  const look = terrain.lookIndex?.() ?? 0
  const alpineRev = terrain.alpineRevision?.() ?? 0
  const marsReal = marsRealismActive(look, terrainMarsRealism.value)
  const kind = contactKind ?? terrain.surfaceAt?.(x, z) ?? 'dust'
  out.kind = kind
  const ground = terrain.heightAt(x, z)
  // Inside a cave, or standing on something that is not the ground: clean hard rock or a deck.
  let surface: DustSurface | undefined
  if (terrain.isInsideEnclosureAt ? terrain.isInsideEnclosureAt(x, y, z) : terrain.isInsideCavernAt?.(x, y, z)) surface = 'cave'
  else if (y - ground > DECK_LIFT) surface = 'deck'
  if (surface) {
    out.surface = surface
    out.amount = dustAmount(surface)
    out.style = DUSTS.rock
    terrainDustColour(look, 'rock', x, z, terrain.size, DUSTS.rock, false, out.rgb)
    return out
  }
  // Ground within a little of the water's surface is wet: spray, not dust. Lava shores are rock.
  if (kind !== 'rock' && (!terrain.liquidKindAt || terrain.liquidKindAt(x, z) === 'water')
    && (terrain.liquidHeightAt?.(x, z) ?? -Infinity) > ground - 0.6) {
    out.surface = 'wet'
    out.amount = dustAmount('wet')
    out.style = DUSTS[kind] ?? DUSTS.dust
    out.rgb[0] = SPRAY_RGB[0]; out.rgb[1] = SPRAY_RGB[1]; out.rgb[2] = SPRAY_RGB[2]
    return out
  }
  const style = dustStyleFor(look, kind, marsReal)
  out.surface = kind
  out.style = style
  // Mars's realism plume keeps its share over ordinary dry soil on top of the owner's table.
  const plain = DUSTS[kind]
  out.amount = dustAmount(kind) * (style !== plain && plain && plain.amount > 0 ? style.amount / plain.amount : 1)
  if (look === LOOK_KALRAITH && (kind === 'glass' || kind === 'dust') && terrain.data && terrain.fireCavityAt) {
    const useF16 = shaderF16Enabled.value && renderer?.hasFeature?.('shader-f16') === true
    tone(fireGround(terrain.data, x, ground, z, terrain.fireCavityAt(x, z), useF16, out.rgb), style, out.rgb)
  } else {
    terrainDustColour(look, kind, x, z, terrain.size, style, marsReal, out.rgb, alpineRev)
  }
  return out
}

const DECK_GROUPS = groups(GROUP_ALL, GROUP_TERRAIN)
const NOT_HEIGHTFIELD = (c: RAPIER.Collider): boolean => c.shapeType() !== RAPIER.ShapeType.HeightField
const deckRay = { origin: { x: 0, y: 0, z: 0 }, dir: { x: 0, y: -1, z: 0 } }

/**
 * Height of the first solid that is not the terrain's heightfield (a deck, a structure, an arch,
 * cave rock) straight below (x, y, z) within `depth` metres, or -Infinity. For emitters that are
 * not touching anything themselves: a hovering craft's wash and a landing's puff. One ray, made
 * only when such an emitter is due.
 */
export function deckBelow(world: RAPIER.World | undefined | null, x: number, y: number, z: number, depth: number, excludeBody?: RAPIER.RigidBody): number {
  if (!world || typeof world.castRay !== 'function' || !(depth > 0)) return -Infinity
  deckRay.origin.x = x; deckRay.origin.y = y; deckRay.origin.z = z
  const hit = world.castRay(deckRay as unknown as RAPIER.Ray, depth, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, DECK_GROUPS, undefined, excludeBody, NOT_HEIGHTFIELD)
  return hit ? y - hit.timeOfImpact : -Infinity
}
