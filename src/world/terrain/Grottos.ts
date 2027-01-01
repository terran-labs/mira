import { SpringFlora, mushroomShapes, type FloraWheels } from './springFlora'
import { nearCavern } from './caves/cavernLayout'
import { glacialDetailMask } from '../sky/glacialOrbitNodes'
import { mushroomSpringUpgrade, scenerySpringPhysics } from '../../../shared/previewParams'
import { smallMushroom } from './mushroomContact'
import { applyContact, vehicleContact, newLean, recover, type Lean } from './sceneryContact'
import { mushroomBendNode } from './mushroomBendNode'
import { forestOccupancy } from './forest'
import { structuralOccupancy, SceneryOccupancy, type Footprint } from './sceneryOccupancy'
import { SceneryCatalog } from './sceneryCatalog'
import { mushroomStack, seatFamilySteps, type PlantSpace } from './plantSpace'
import { drain, type SliceStep } from '../../core/sliced'
import { canopySpace } from './plantOrder'
import { grottoVariantFor, resolveBiomeContext } from '../biomeCanon'
/**
 * Mushroom grottos on land (#37; the owner, 3 December 2026: keep the procedural mushroom
 * designs for above-ground grottos, strictly on land).
 *
 * A grotto is a find, not ground cover: a handful of seeded stands a world, each a dozen or
 * so large mushrooms on flat dry ground away from the roads and the landmark. By day they
 * are earthy, or frosted on Glacial. After dark their gills breathe light,
 * each cap on its own clock.
 *
 * A treatment of zero disables grottos. Fresh glacial lakes exclude them even if
 * a host carries a mushroom setting from another biome.
 * There are three formations:
 *
 *   Elder grove   one towering umbrella cap with its family round it.
 *   Fairy ring    slender bell caps standing in a ring with a clear middle.
 *   Table stand   broad low table caps, tiered, a place to drive under.
 *
 * No two grottos of a world are the same find (#283; the owner, 4 December 2026: the same
 * colours of mushroom in grotto after grotto are more boring than none). `world.grottos` 1
 * deals the three formations round a world's sites in an order of the world's own, so three
 * sites in a row are three formations; 2, 3 and 4 hold every site to one formation (fairy
 * rings, table stands, elder groves) for looking at it alone. In every setting each site is
 * its own species (`grottoSpecies.ts`): its own paint, light, marking and build, dealt from
 * eight in an order of the world's own, so a species comes round again only at the ninth
 * site, and then in another formation. Within a stand the young are paler and fresher than
 * the elders.
 *
 * Drawing: each mushroom in one of four levels of detail, picked by its distance from the
 * camera for its size (see LOD_REACH); an instanced mesh for each shape and level a grotto
 * uses, hidden beyond the draw distance, all with the one opaque material and no extra pass.
 * A species is not a material: it is a few colours and numbers each of a stand's meshes
 * carries, which the one material reads as it draws that mesh.
 * They cast no shadow (see `rebuild`); a stalk meets the ground with a buried skirt, darker
 * toward its foot. Nothing here is transparent, so there is nothing to register with the
 * water's draw order. The big stems have a capsule each to drive into; the young are driven through.
 */
import { worldGrottos } from '../../../shared/previewParams'
import * as THREE from 'three/webgpu'
import {
  Fn, If, abs, atan, attribute, float, instanceIndex, max, mix, normalViewGeometry, normalWorld, positionGeometry, positionLocal, renderGroup, sin, smoothstep,
  time, uniform, vec2, vec3, vec4, wgslFn, positionWorld,
} from 'three/tsl'
import { enableF16, fastNoise3, useShaderF16 } from '../../core/shaderF16'
import { skipInNormalsPrePass } from '../../core/prePassSkip'
import { defineParam } from '../../../shared/params'
import { wrapDelta } from '../../../shared/wrap'
import { effectiveSubsystemCeiling } from '../../core/captureLimits'
import type { System } from '../../core/Game'
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, groups } from '../../core/physics'
import { qualityLevel, resolvedQualityProfile } from '../../core/quality'
import { retire } from '../../core/retire'
import { applyCurve, horizonState, markStaticCurveTree } from '../curve'
import { seaLevel, seaSettled } from '../seaLevel'
import { solidGeometry } from './BenthicReef'
import { glacialFieldPhases, sampleGlacialField } from './glacialFields'
import { glacialGroundColour } from './glacialGround'
import { iceGills, iceSurface } from './grottoFrost'
import { nightVisNode } from './bioGlow'
import type { TerrainData } from './generate'
import { GROTTO_BUILD, GROTTO_HEIGHT, GROTTO_LODS, GROTTO_STYLES, GROTTO_VARIANTS, buildGrottoShroom, buildGrottoContactShape, grottoStemRadius, type GrottoContactProfile } from './grottoShapes'
import { GROTTO_SPECIES, grottoSpeciesFor, shuffled } from './grottoSpecies'
import { sameValue } from './groundTiles'
import { laidOnceSteps, madeGround, standing, type WaterIn } from './madeGround'
import { hash2 } from './noise'
import { ROAD_FLAT_HALF } from './roadConstants'
import type { HeightSampler } from './sampler'
import { clearMushroomTrips, triggerMushroomTrip } from './sanctuaryVisit'

const W = { group: 'World', scope: 'world' as const }
export { worldGrottos }
export const worldGrottoSeed = defineParam({ ...W, id: 'world.grottoSeed', label: 'Grotto seed (0 is the world\'s own)', default: 0, min: 0, max: 999, step: 1 })
/** 0 two grottos a world, 1 about twelve. */
export const worldGrottoDensity = defineParam({ ...W, id: 'world.grottoDensity', label: 'Grottos a world (0 two, 1 about twelve)', default: 0.5, min: 0, max: 1, step: 0.05 })

/** How bright the gills, rims and freckles are after dark. A uniform: changing it builds nothing. */
export const grottoGlow = defineParam({ id: 'grotto.glow', label: 'Grotto glow after dark', group: 'World', scope: 'client', default: 1, min: 0, max: 3, step: 0.05 })

/** A mushroom at or above this scale (4.2 m tall) has a stem a vehicle runs into. */
export const SOLID_SCALE = 1.4
/** Share of a grotto's young mushrooms drawn at each graphics level; the solid ones are always drawn. */
const QUALITY_SHARE = [0, 0.35, 0.6, 0.8, 1, 1] as const
/** Gills round a cap. A whole number, so the seam closes. */
const GILLS = 72
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any
const hermite = (x: N, lo: number, invSpan: number): N => smoothstep(lo, lo + 1 / invSpan, x)
const fall = (lo: number, hi: number, x: N): N => float(1).sub(hermite(x, lo, 1 / (hi - lo)))

/** Metres a grotto's middle keeps from each thing that has its own ground. */
export const GROTTO_CLEAR = { architectures: 110, arches: 70, caves: 70, spawns: 70, routeAnchors: 50, monument: 90, road: 16 } as const

export interface GrottoPlant {
  x: number; y: number; z: number; scale: number; yaw: number; variant: number; tone: number
  /** A young mushroom's place among its stand's young as planted, before any removal (issue 1016). Absent on the grown. */
  youngRank?: number
}
/** `style` is the formation (0 elder grove, 1 fairy ring, 2 table stand); `species` an index into GROTTO_SPECIES. */
export interface GrottoSite {
  x: number; z: number; style: number; species: number; plants: GrottoPlant[]
  /** Its place in the world's list as laid, whichever of the others still stand. */
  index: number
  /** Mushrooms and young mushrooms the layout planted here, before any was removed for cutting through another kind (issue 1016). */
  planned?: number
  youngPlanned?: number
}

/** The formation every site is held to at `world.grottos` 2 to 4; at 1 they are mixed. */
const FORMATION_OF_TREATMENT: Record<number, number> = { 2: 1, 3: 2, 4: 0 }

const unit = (h: number, shift: number): number => ((h >>> shift) & 1023) / 1023
const GROTTO_RING8_COS = Float64Array.from({ length: 8 }, (_, i) => Math.cos((i / 8) * Math.PI * 2))
const GROTTO_RING8_SIN = Float64Array.from({ length: 8 }, (_, i) => Math.sin((i / 8) * Math.PI * 2))
const TABLE_SCALES = [2.5, 1.9, 1.5] as const

/**
 * Where a world's grottos stand. Deterministic for a world, seed, treatment and density.
 * `liquidTop(x, z)` is the liquid's surface there (the sea where there is no lake or river)
 * and `wet(x, z)` whether liquid lies there: no mushroom is planted in liquid or within
 * 1.2 m above its line.
 */
export function buildGrottoLayout(...args: Parameters<typeof grottoLayoutSteps>): GrottoSite[] {
  return drain(grottoLayoutSteps(...args))
}

export function* grottoLayoutSteps(
  data: TerrainData, heightAt: (x: number, z: number) => number, slopeAt: (x: number, z: number) => number,
  liquidTop: (x: number, z: number) => number, wet: (x: number, z: number) => boolean,
  treatment: number, seed: number, density: number,
  /** A mushroom that cuts through a taller plant first looks for room within its stand. */
  higher?: PlantSpace,
): Generator<SliceStep, GrottoSite[]> {
  const sites: GrottoSite[] = []
  if (!(treatment >= 1)) return sites
  // Biome Canon (#1296): frost-crystal ice fungi on Glacial; woodland stands on Mire, Tropic & legacy Alpine only.
  if (grottoVariantFor(resolveBiomeContext({ settings: data.settings })) === 'none') return sites
  const structures = structuralOccupancy(data)
  const trees = forestOccupancy(data)
  const want = Math.round(2 + 10 * Math.max(0, Math.min(1, density)))
  const base = (data.seed * 131 + 977 + Math.round(seed) * 7919) | 0
  // The order this world deals its formations and its species in: its own for each planet as
  // well as each seed, so two planets of one seed do not open on the same find.
  const held = FORMATION_OF_TREATMENT[Math.round(treatment)], planet = Math.round(data.settings.look) * 0x9e37
  const formations = shuffled(GROTTO_STYLES, base ^ planet ^ 0x51ed), species = shuffled(GROTTO_SPECIES.length, base ^ planet ^ 0x2f6b)
  const half = data.size / 2
  const wrap = (d: number): number => d - data.size * Math.round(d / data.size)
  const dry = (x: number, z: number, y: number): boolean => !wet(x, z) && y > liquidTop(x, z) + 1.2
  const roadAt = (x: number, z: number): number => {
    const ix = Math.max(0, Math.min(data.resolution - 1, Math.round((x + half) / data.cell)))
    const iz = Math.max(0, Math.min(data.resolution - 1, Math.round((z + half) / data.cell)))
    return data.roadDist[iz * data.resolution + ix]
  }
  for (let k = 0; k < 900 && sites.length < want; k++) {
    if (k % 48 === 0) yield
    const h = hash2(k, 61, base), g = hash2(k, 67, base)
    const x = (unit(h, 0) - 0.5) * data.size * 0.96, z = (unit(h, 11) - 0.5) * data.size * 0.96
    const y = heightAt(x, z)
    // Flat dry ground with room round it, off the roads, clear of the landmark and of the last grotto.
    if (!dry(x, z, y) || slopeAt(x, z) > 0.1 || roadAt(x, z) < 16) continue
    let open = true
    for (let i = 0; i < 8 && open; i++) {
      const ca = GROTTO_RING8_COS[i], sa = GROTTO_RING8_SIN[i]
      const qx = x + ca * 9, qz = z + sa * 9, qy = heightAt(qx, qz)
      if (!dry(qx, qz, qy) || Math.abs(qy - y) >= 1.6) { open = false; break }
      // and a little further out, where the grown ones of a grove stand.
      const ox = x + ca * 12, oz = z + sa * 12
      if (!dry(ox, oz, heightAt(ox, oz))) open = false
    }
    if (!open) continue
    const m = data.monument
    if (m) {
      const mdx = wrap(x - m.x), mdz = wrap(z - m.z)
      if (mdx * mdx + mdz * mdz < 90 * 90) continue
    }
    // Clear of everything built or grown that has its own ground: ramps and monoliths, arches,
    // spring caves, and the pads players arrive on.
    const near = (list: readonly { x: number; z: number }[] | undefined, by: number): boolean => {
      if (!list) return false
      const bySq = by * by
      for (let i = 0; i < list.length; i++) {
        const dx = wrap(x - list[i].x), dz = wrap(z - list[i].z)
        if (dx * dx + dz * dz < bySq) return true
      }
      return false
    }
    if (near(data.architectures, GROTTO_CLEAR.architectures) || near(data.arches, GROTTO_CLEAR.arches) || near(data.caves, GROTTO_CLEAR.caves)
      || near(data.layout.spawns, GROTTO_CLEAR.spawns) || near(data.layout.routeAnchors, GROTTO_CLEAR.routeAnchors)) continue
    if (nearCavern(data, x, z, 30)) continue
    let tooCloseSite = false
    for (let i = 0; i < sites.length; i++) {
      const dx = wrap(x - sites[i].x), dz = wrap(z - sites[i].z)
      if (dx * dx + dz * dz < 140 * 140) { tooCloseSite = true; break }
    }
    if (tooCloseSite) continue
    // By the sites already planted: three in a row are three formations, eight in a row eight
    // species, and the ninth, which repeats the first's species, is in another formation.
    const style = held ?? formations[sites.length % GROTTO_STYLES]
    const kind = species[sites.length % GROTTO_SPECIES.length], girth = GROTTO_SPECIES[kind].girth
    const plants: GrottoPlant[] = []
    const put = (px: number, pz: number, scale: number, n: number): void => {
      const py = heightAt(px, pz)
      if (!dry(px, pz, py)) return
      const radius = SceneryCatalog.mushroom.radius * scale * girth
      if (trees.overlaps(px, pz, radius, SceneryCatalog.mushroom.clearance) || structures.overlaps(px, pz, radius)) return
      // Clear of its neighbours by the sum of their stems and a little, so no two grow through each other.
      for (let i = 0; i < plants.length; i++) {
        const p = plants[i]
        const dx = p.x - px, dz = p.z - pz, minR = 0.5 * (p.scale + scale) * girth + 0.4
        if (dx * dx + dz * dz < minR * minR) return
      }
      const hh = hash2(n, k + 3, g)
      plants.push({ x: px, y: py, z: pz, scale, yaw: unit(hh, 0) * Math.PI * 2, variant: (hh >>> 12) % GROTTO_VARIANTS, tone: unit(hh, 20) })
    }
    const r = (n: number, shift = 0): number => unit(hash2(n, k + 7, g), shift)
    if (style === 0) {
      // The elder; two or three grown ones standing well out from it, spread round it, so
      // there is room to drive in under the elder's cap and out the other side between them;
      // and the young scattered out to nine metres.
      put(x, z, 2.4 + 0.8 * r(0), 0)
      const grown = 2 + Math.round(r(1)), young = 4 + Math.round(2 * r(2)), spin = r(3) * Math.PI * 2
      for (let i = 0; i < grown; i++) {
        const a = spin + (i + 0.3 * (r(10 + i) - 0.5)) / grown * Math.PI * 2, d = 8 + 3 * r(10 + i, 11)
        put(x + Math.cos(a) * d, z + Math.sin(a) * d, 1.2 + 0.6 * r(20 + i), 1 + i)
      }
      for (let i = 0; i < young; i++) { const a = r(30 + i) * Math.PI * 2, d = 3 + 6 * r(30 + i, 11); put(x + Math.cos(a) * d, z + Math.sin(a) * d, 0.35 + 0.45 * r(40 + i), 10 + i) }
    } else if (style === 1) {
      // A ring five to eight metres across, evenly spaced with a little wander, nothing in the middle.
      const radius = 5 + 3 * r(0), count = 9 + Math.round(4 * r(1)), turn = r(2) * Math.PI * 2
      for (let i = 0; i < count; i++) {
        const a = turn + (i + 0.5 * (r(10 + i) - 0.5)) / count * Math.PI * 2, d = radius * (0.94 + 0.12 * r(10 + i, 11))
        put(x + Math.cos(a) * d, z + Math.sin(a) * d, i % 4 === 0 ? 1.5 + 0.5 * r(20 + i) : 0.7 + 0.6 * r(20 + i), i)
      }
    } else {
      // Three tables of different heights standing close, their caps overlapping, and the small ones round them.
      const turn = r(0) * Math.PI * 2
      for (let i = 0; i < 3; i++) { const a = turn + i * 2.1, d = 2.6 + 1.2 * r(10 + i); put(x + Math.cos(a) * d, z + Math.sin(a) * d, TABLE_SCALES[i] * (0.92 + 0.16 * r(20 + i)), i) }
      const small = 4 + Math.round(2 * r(1))
      for (let i = 0; i < small; i++) { const a = r(30 + i) * Math.PI * 2, d = 5 + 4.5 * r(30 + i, 11); put(x + Math.cos(a) * d, z + Math.sin(a) * d, 0.4 + 0.5 * r(40 + i), 10 + i) }
    }
    if (plants.length >= 4) {
      let young = 0
      for (const p of plants) if (p.scale < SOLID_SCALE) p.youngRank = young++
      sites.push({ x, z, style, species: kind, plants, index: sites.length, planned: plants.length, youngPlanned: young })
    }
  }
  // Resolve clashes after planting so the stand count, species and original rolls stay fixed.
  if (higher?.count) {
    for (const site of sites) {
      const build = GROTTO_SPECIES[site.species], planted = site.plants
      const stackOf = (p: GrottoPlant) => mushroomStack(site.style, p, data.seed, build.girth, build.tall)
      let extent = 0
      for (const p of planted) extent = Math.max(extent, Math.hypot(wrap(p.x - site.x), wrap(p.z - site.z)))
      site.plants = yield* seatFamilySteps(planted, higher, stackOf,
        (plant, px, pz) => {
          const py = heightAt(px, pz)
          if (!dry(px, pz, py) || Math.hypot(wrap(px - site.x), wrap(pz - site.z)) > extent) return null
          const radius = SceneryCatalog.mushroom.radius * plant.scale * build.girth
          if (trees.overlaps(px, pz, radius, SceneryCatalog.mushroom.clearance) || structures.overlaps(px, pz, radius)) return null
          return { ...plant, x: px, y: py, z: pz }
        },
        // `put`'s own distance between two stems.
        (plant, px, pz, other) => {
          const dx = wrap(other.x - px), dz = wrap(other.z - pz), minR = 0.5 * (other.scale + plant.scale) * build.girth + 0.4
          return dx * dx + dz * dz < minR * minR
        },
        2 * extent)
    }
  }
  return sites
}

/** The grottos as shaped ground now carries them: each mushroom rides up, sinks or goes on its own. */
export function standingGrottos(now: HeightSampler, water: WaterIn, laid: GrottoSite[]): GrottoSite[] {
  const out = laid.flatMap((site, i) => {
    const girth = GROTTO_SPECIES[site.species].girth
    const plants = standing(now, `grotto ${i}`, water, site.plants, p => ({
      radius: SceneryCatalog.mushroom.radius * p.scale * girth, up: 0.9, dry: 1.2, road: ROAD_FLAT_HALF + SceneryCatalog.mushroom.radius * p.scale * girth, trees: SceneryCatalog.mushroom.clearance,
    }))
    return plants.length ? [{ ...site, plants }] : []
  })
  return now.data.made ? out : laid
}

/**
 * Levels of detail (the owner, 4 December 2026): each mushroom is drawn in one of GROTTO_LODS
 * shapes, picked by how far it is from the camera for its size. LOD_REACH[i] is the distance,
 * in metres for a mushroom of scale 1 (3 m tall), within which level i + 1 is drawn in place
 * of level i: an 8 m elder (scale 2.8) is in full detail within 39 m and at its lightest
 * beyond 310 m; a 1.5 m youngster is at its lightest beyond 55 m.
 */
const LOD_REACH = [110, 40, 14] as const
/** A mushroom steps to a finer level inside its distance less this share, and back to a coarser one outside it plus this share, so one at a boundary never flickers. */
const LOD_HYSTERESIS = 0.1
const LOD_REACH_SQ = [LOD_REACH[0] ** 2, LOD_REACH[1] ** 2, LOD_REACH[2] ** 2] as const
const LOD_REACH_LO_SQ = [
  (LOD_REACH[0] * (1 - LOD_HYSTERESIS)) ** 2,
  (LOD_REACH[1] * (1 - LOD_HYSTERESIS)) ** 2,
  (LOD_REACH[2] * (1 - LOD_HYSTERESIS)) ** 2,
] as const
const LOD_REACH_HI_SQ = [
  (LOD_REACH[0] * (1 + LOD_HYSTERESIS)) ** 2,
  (LOD_REACH[1] * (1 + LOD_HYSTERESIS)) ** 2,
  (LOD_REACH[2] * (1 + LOD_HYSTERESIS)) ** 2,
] as const
/** By graphics level: the finest level a device may draw, and how far its switch distances reach. */
const LOD_CAP = [1, 1, 2, 2, 3, 3] as const
const LOD_SCALE = [0.5, 0.6, 0.75, 0.9, 1, 1.2] as const
/** Lazy physics activation radius margin and stationary mover polling cadence (#151). */
const GROTTO_SYNC_STEP = 6
const GROTTO_PHYSICS_ACTIVATE_R = 160
/** Nearer than this a stand is solid at once; further out its shapes are made one at a time (#1511). */
const GROTTO_PHYSICS_AT_ONCE_R = 60
const GROTTO_MOVER_POLL_TICKS = 15

/**
 * A stand's species as the material reads it, held on each of the stand's meshes
 * (`userData.grotto`): its paints, its light, how its domes are marked (spots, rings, ribs,
 * freckles) and the pattern's numbers (where in the noise this stand's marks fall, rings a
 * metre, ribs round the cap).
 */
interface StandLook {
  stem: THREE.Color; cap: THREE.Color; rim: THREE.Color; gill: THREE.Color; glow: THREE.Color; mark: THREE.Color
  marking: THREE.Vector4
  pattern: THREE.Vector4
}

/** One grotto as drawn: a mesh for each shape and level of detail, and which level each mushroom is in now (-1 not drawn). */
interface Stand {
  site: GrottoSite
  standLook: StandLook
  roots?: { colour: THREE.Color; normal: THREE.Vector3 }[]
  /** How much wider and taller its species stands than the shapes as modelled. */
  girth: number
  tall: number
  variantRooms: number[]
  meshes: THREE.InstancedMesh[][]
  allMeshes: THREE.InstancedMesh[]
  builtMaxLod: number
  physicsBuilt: boolean
  level: Int8Array
  x: number
  z: number
  groundY: number
  minY: number
  maxY: number
  boundRadius: number
  youngTotal: number
  shown: boolean
  inFrustum: boolean
  graphics: number
  topAngle: number
  topAngleInvR: number
  horizBase: number
}

const grottoPaintF16 = wgslFn(`
fn grottoPaintF16(
  zoneIn: f32, markedIn: f32, mottleIn: f32, fibreIn: f32, streakIn: f32, onRimIn: f32, nightVisIn: f32,
  stemIn: vec3<f32>, gillIn: vec3<f32>, rimIn: vec3<f32>, capIn: vec3<f32>, markIn: vec3<f32>
) -> vec3<f32> {
  let z = f16(zoneIn);
  var base = vec3<f16>(0.0h);
  if (z < 0.9h) {
    base = mix(vec3<f16>(stemIn), vec3<f16>(gillIn), clamp(z * ${(1 / 0.65).toFixed(5)}h, 0.0h, 1.0h) * 0.3h);
  } else if (z < 3.0h) {
    base = mix(vec3<f16>(gillIn), vec3<f16>(rimIn), clamp((z - 1.0h) * 0.5h, 0.0h, 1.0h));
  } else if (z < 3.8h) {
    base = mix(vec3<f16>(rimIn), vec3<f16>(capIn), (z - 3.0h) * 1.25h);
  } else {
    base = mix(vec3<f16>(capIn), vec3<f16>(rimIn), clamp((z - 3.8h) * ${(1 / 1.2).toFixed(5)}h, 0.0h, 1.0h) * 0.3h);
  }
  let paint = mix(base, vec3<f16>(markIn), f16(markedIn));
  let rim = f16(onRimIn);
  let shade = f16(mottleIn) + f16(fibreIn) + f16(streakIn) + rim * 0.1h;
  return vec3<f32>(paint * shade * (1.0h - rim * f16(nightVisIn) * 0.72h));
}
`)

const grottoGillTermF16 = wgslFn(`
fn grottoGillTermF16(outIn: f32, wavyIn: f32) -> f32 {
  let o = f16(outIn);
  let fine = 1.0h - abs(f16(sin(wavyIn * ${(Math.PI * GILLS).toFixed(5)})));
  var pat = fine;
  if (o > 0.45h) {
    var forkW: f16 = 1.0h;
    if (o < 0.75h) { forkW = smoothstep(0.45h, 0.75h, o); }
    let forked = 1.0h - abs(f16(sin(wavyIn * ${(Math.PI * GILLS * 2).toFixed(5)} + 0.9)));
    pat = mix(fine, max(fine, forked * 0.85h), forkW);
  }
  var gills: f16 = 0.0h;
  if (pat > 0.3h) {
    if (pat < 0.95h) { gills = smoothstep(0.3h, 0.95h, pat); }
    else { gills = 1.0h; }
  }
  let pool = pow(max(1.0h - o, 0.0h), 1.7h);
  var gillFade: f16 = 1.0h;
  if (o > 0.78h) { gillFade = 1.0h - smoothstep(0.78h, 1.0h, o); }
  return f32(pool * 0.42h + gills * 0.16h * (1.0h - o * 0.6h) * gillFade);
}
`)

/** Whether the stem of a mushroom grown enough to stand against a car is within `r` metres of the place, level. */
export function grottoWithin(sites: readonly GrottoSite[], world: { size: number; seed: number }, x: number, z: number, r: number): boolean {
  for (const site of sites) {
    const girth = GROTTO_SPECIES[site.species].girth
    for (const plant of site.plants) {
      if (smallMushroom(plant)) continue
      // No build's stem is a metre wide at size 1, so most are out of reach without working theirs out.
      const off = Math.hypot(wrapDelta(x, plant.x, world.size), wrapDelta(z, plant.z, world.size)), wide = plant.scale * girth
      if (off < r + wide && off < r + wide * grottoStemRadius(site.style, plant.variant, world.seed)) return true
    }
  }
  return false
}

interface StaticMushroom {
  collider?: RAPIER.Collider
  brush?: { shapes: RAPIER.ColliderDesc[]; visible: () => boolean }
  x: number; y: number; z: number; wx: number; wz: number
  scale: number; radius: number; halfHeight: number
  touching: Set<number>
}

export class Grottos implements System {
  private readonly group = new THREE.Group()
  private readonly material = new THREE.MeshStandardNodeMaterial({ vertexColors: true, roughness: 0.66, metalness: 0.02 })
  private readonly setFinish: (ice: boolean) => void
  private icy = false
  private readonly lanterns = [uniform(new THREE.Vector4(0, 0, 0, 0)), uniform(new THREE.Vector4(0, 0, 0, 0))]
  private tended: readonly GrottoPlant[] = []
  /** The gardeners' own bed: as it was planted, and as shaped ground now carries it. */
  private bed?: GrottoSite
  private planted?: GrottoSite

  /** Add one tended bed after the wild grottos have seeded the marsh.
   * Keep it out of layout() and the landmarks so it moves no wild plants.
   * There is one: another takes its place, and none takes it away. */
  plantGarden(site?: GrottoSite): boolean {
    if (this.bed && site && sameValue(this.bed, site)) return true
    if (this.bed) {
      this.bed = undefined
      this.rebuild()
    }
    if (!site || !this.footprints) return false
    this.bed = site
    this.standBed()
    return true
  }

  private standBed(): void {
    // What the ground no longer takes is gone from it, as from the wild ones.
    this.planted = this.bed && standingGrottos(this.sampler, this.liquidTop, [this.bed])[0]
    if (this.planted) this.addStand(this.planted)
  }

  /** Keep the two working caps even when a screen thins the young. */
  tend(plants: readonly GrottoPlant[]): void {
    // By their place: whoever tends them may remember them from before the groves were last laid.
    this.tended = plants.flatMap(({ x, z }) => this.stands.flatMap(s => s.site.plants.filter(p => p.x === x && p.z === z)))
    this.lastUpdX = NaN
    this.prepareGarden()
  }

  // Build just the occupied stand with its residents, up to this device's
  // detail ceiling. The other grottos still wait for a driver to approach.
  private prepareGarden(): void {
    const cap = this.tended[0]
    if (!cap) return
    const stand = this.stands.find(s => s.site.plants.includes(cap))
    if (!stand) return
    const graphics = Math.max(0, Math.min(5, Math.round(qualityLevel.value)))
    this.ensureStandVisual(stand, stand.site === this.planted ? Math.min(2, LOD_CAP[graphics]) : LOD_CAP[graphics])
    this.ensureStandPhysics(stand)
  }

  lantern(x: number, y: number, z: number, strength: number, index = 0): void {
    this.lanterns[index].value.set(x, y, z, strength)
  }
  private readonly geometries = new Map<number, THREE.BufferGeometry>()
  private readonly profiles = new Map<number, GrottoContactProfile>()
  private stands: Stand[] = []
  private colliders: StaticMushroom[] = []
  private planetMaxScale = 0
  private springs?: SpringFlora
  private readonly springTilt = new Map<GrottoPlant, THREE.Quaternion>()
  private contacts?: SceneryOccupancy<Footprint & { plant: GrottoPlant }>
  private readonly contactTouching = new Map<GrottoPlant, Set<number>>()
  private readonly hitPlantsScratch = new Set<GrottoPlant>()
  private readonly contactHit = new RAPIER.ShapeContact(0, new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3())
  private readonly lean = new Map<GrottoPlant, Lean>()
  private readonly slots = new Map<GrottoPlant, { mesh: THREE.InstancedMesh; slot: number; stand: Stand }>()
  private readonly tilt = new THREE.Quaternion()
  private readonly angle = new THREE.Euler()
  private sites: GrottoSite[] = []
  private laidSites: GrottoSite[] = []
  footprints?: SceneryOccupancy
  /** Placed grotto stand positions for minimap exploration markers (#557). */
  grottoSites(): readonly GrottoSite[] { return this.sites }
  /** Whether a mushroom's stem stands within `r` metres of the place, level. A stand gets its colliders only when somebody is near it, so its plan is asked. */
  solidWithin(x: number, z: number, r: number): boolean { return grottoWithin(this.sites, this.sampler.data, x, z, r) }
  private builtUpgrade = NaN
  private builtSpring = NaN
  private builtTreatment = NaN
  private builtGrottoSeed = NaN
  private builtDensity = NaN
  private builtSeaQ = NaN
  private seaQ = NaN
  private builtSeed = NaN
  private builtFlex = false
  private unbuiltPhysicsCount = 0
  private syncX = NaN
  private syncZ = NaN
  private moverCoords = new Float64Array(16)
  private moverSyncTick = 0
  private lastMoverCount = 0
  private drawDistance = 600
  /** Mushrooms drawn now, and stands in view, for diagnostics and the capture tools. */
  count = 0
  inView = 0

  constructor(
    private readonly scene: THREE.Scene,
    private readonly world: RAPIER.World,
    private readonly sampler: HeightSampler,
    private readonly camera: THREE.Camera | undefined,
    private readonly liquidTop: WaterIn,
    private readonly wet: (x: number, z: number, world: TerrainData) => boolean,
    private readonly lazyStands = false,
    private readonly canopy?: () => PlantSpace | undefined,
    defer = false,
  ) {
    this.group.name = 'grottos'
    this.material.name = 'grotto-mushrooms'
    this.material.maskNode = glacialDetailMask()
    if (resolvedQualityProfile() === 'mobile') this.material.userData.leanFog = 'fx'
    // Never moved; each stand's meshes are placed once with updateMatrix(). Kept out of the
    // per-render matrix walk with the scene's static root (Game.ts).
    this.group.matrixAutoUpdate = false
    const bio = attribute('bio', 'vec4'), zone = bio.x
    // Where on the mushroom, from the zone: stalk, the underside with its gills, the rolled rim, the dome.
    // Evaluate all three mutually exclusive / narrow zone masks in one branch so flat zones skip all 4 Hermites.
    const zoneMasks = Fn(() => {
      const m = vec3(0, 0, 0).toVar() // x=onStalk, y=onRim, z=onDome
      If(zone.lessThan(0.95), () => {
        If(zone.lessThanEqual(0.7), () => { m.x.assign(1) })
          .Else(() => { m.x.assign(fall(0.7, 0.95, zone)) })
      }).ElseIf(zone.greaterThan(2.4), () => {
        If(zone.lessThan(3.7), () => {
          If(zone.lessThan(3.0), () => { m.y.assign(hermite(zone, 2.4, 1 / 0.6)) })
            .Else(() => { m.y.assign(fall(3.0, 3.7, zone)) })
        })
        If(zone.greaterThan(3.3), () => {
          If(zone.lessThan(3.9), () => { m.z.assign(hermite(zone, 3.3, 1 / 0.6)) })
            .Else(() => { m.z.assign(1) })
        })
      })
      return m
    })().toVar()
    const onStalk = zoneMasks.x, onRim = zoneMasks.y, onDome = zoneMasks.z
    // The stand's species, read from the mesh being drawn: one material and one pipeline for
    // every species, as a jet's plume reads its thruster (`JetPlume.ts`). Cache last object lookup across all 8 callbacks.
    let lastGrottoObj: THREE.Object3D | undefined
    let lastGrottoLook: StandLook | undefined
    const of = <T extends THREE.Color | THREE.Vector4>(start: T, read: (look: StandLook) => T): N =>
      (uniform(start as THREE.Vector4) as N).onObjectUpdate(({ object }: { object?: THREE.Object3D }) => {
        if (object !== lastGrottoObj) {
          lastGrottoObj = object
          lastGrottoLook = object?.userData.grotto as StandLook | undefined
        }
        return lastGrottoLook ? read(lastGrottoLook) : undefined
      })
    const stemC = of(new THREE.Color(1, 1, 1), l => l.stem), capC = of(new THREE.Color(1, 1, 1), l => l.cap), rimC = of(new THREE.Color(1, 1, 1), l => l.rim)
    const gillC = of(new THREE.Color(1, 1, 1), l => l.gill), glowC = of(new THREE.Color(1, 1, 1), l => l.glow), markC = of(new THREE.Color(1, 1, 1), l => l.mark)
    const marking = of(new THREE.Vector4(), l => l.marking)
    const pattern = of(new THREE.Vector4(0, 7, 24, 0), l => {
      l.pattern.w = mushroomSpringUpgrade.value
      return l.pattern
    })
    // The paint by zone: the stalk warming toward the gills as it climbs; the underside from
    // the gills out to the rim; the rim; the dome, a little of the rim again at its crown.
    // The marking of the species on its dome, each of the four as strong as the species says
    // and none of them a noise of its own: warts are the grain where it peaks; rings follow
    // the distance from the crown across the cap's own plane; ribs the way round it, fading
    // into the crown where they would crowd; freckles the fine noise the dome always had.
    // Guard all dome markings and streaks behind onDome > 0.001 so stalks and undersides skip
    // 2x 3D noise, atan, length, and 3x sin().
    const domeDetail = Fn(() => {
      const out = vec2(0, 0).toVar()
      const d = onDome.toVar()
      If(d.greaterThan(0.001), () => {
        const grain = fastNoise3(positionGeometry.add(vec3(pattern.x, pattern.x.mul(0.37), pattern.x.mul(-0.71))).mul(4.2)).toVar()
        const m0 = float(0).toVar()
        If(marking.x.greaterThan(0.001).and(grain.greaterThan(0.16)), () => {
          If(grain.lessThan(0.3), () => { m0.assign(hermite(grain, 0.16, 1 / 0.14).mul(marking.x)) })
            .Else(() => { m0.assign(marking.x) })
        })
        const m1 = float(0).toVar()
        const m2 = float(0).toVar()
        const m3 = float(0).toVar()
        If(marking.y.greaterThan(0.001), () => {
          const across = vec2(bio.y, bio.w).length()
          const s1 = sin(across.mul(pattern.y).add(grain.mul(1.3)).add(pattern.x)).toVar()
          If(s1.greaterThan(0.15), () => {
            const h1 = float(1).toVar()
            If(s1.lessThan(0.8), () => { h1.assign(hermite(s1, 0.15, 1 / 0.65)) })
            m1.assign(h1.mul(marking.y).mul(0.7))
          })
        })
        const needM2 = marking.z.greaterThan(0.001).and(zone.lessThan(4.95)).toVar()
        const needStreak = zone.lessThan(5.0).toVar()
        If(needM2.or(needStreak), () => {
          const angle = atan(bio.w, bio.y.add(1e-5)).toVar()
          If(needM2, () => {
            const s2 = sin(angle.mul(pattern.z).add(grain.mul(0.7))).toVar()
            If(s2.greaterThan(-0.1), () => {
              const h2 = float(1).toVar()
              If(s2.lessThan(0.9), () => { h2.assign(hermite(s2, -0.1, 1)) })
              const fade2 = float(1).toVar()
              If(zone.greaterThan(4.3), () => { fade2.assign(fall(4.3, 4.95, zone)) })
              m2.assign(h2.mul(marking.z).mul(0.6).mul(fade2))
            })
          })
          If(needStreak, () => {
            const fadeS = float(1).toVar()
            If(zone.greaterThan(4.4), () => { fadeS.assign(fall(4.4, 5, zone)) })
            out.y.assign(sin(angle.mul(37).add(grain.mul(5))).mul(0.07).mul(d).mul(fadeS))
          })
        })
        If(marking.w.greaterThan(0.001), () => {
          const fn3 = fastNoise3(positionGeometry.mul(11)).toVar()
          If(fn3.greaterThan(0.42), () => {
            const h3 = float(1).toVar()
            If(fn3.lessThan(0.7), () => { h3.assign(hermite(fn3, 0.42, 1 / 0.28)) })
            m3.assign(h3.mul(marking.w).mul(0.55))
          })
        })
        const m = max(max(m0, m1), max(m2, m3))
        out.x.assign(m.mul(d))
      })
      return out
    })().toVar()
    const marked = domeDetail.x
    // Branch stalk, underside, rim, and dome paint by zone so every pixel runs at most 1 vec3 mix instead of 6.
    const paint = Fn(() => {
      const base = vec3(0, 0, 0).toVar()
      If(zone.lessThan(0.9), () => {
        base.assign(mix(stemC, gillC, zone.mul(1 / 0.65).clamp(0, 1).mul(0.3)))
      }).ElseIf(zone.lessThan(3.0), () => {
        base.assign(mix(gillC, rimC, zone.sub(1).mul(0.5).clamp(0, 1)))
      }).ElseIf(zone.lessThan(3.8), () => {
        base.assign(mix(rimC, capC, zone.sub(3).mul(1 / 0.8)))
      }).Else(() => {
        base.assign(mix(capC, rimC, zone.sub(3.8).mul(1 / 1.2).clamp(0, 1).mul(0.3)))
      })
      return mix(base, markC, marked)
    })()
    // The surface, as a multiplier over the paint and the vertex and instance shades: a soft
    // mottle all over; fibres up the stalk; fine radial streaks on the dome; and the rim a
    // shade lighter, where a thin cap lets the sky through.
    const mottle = fastNoise3(positionLocal.mul(1.3)).mul(0.12).add(1).toVar()
    const fibre = Fn(() => {
      const out = float(0).toVar()
      const s = onStalk.toVar()
      If(s.greaterThan(0.001), () => {
        out.assign(fastNoise3(vec3(positionGeometry.x.mul(9), positionGeometry.y.mul(0.6), positionGeometry.z.mul(9))).mul(0.16).mul(s))
      })
      return out
    })().toVar()
    const streak = domeDetail.y
    // After dark the lip is shaded down: it is the palest paint on the mushroom, and under the
    // night's raised exposure it read as a lit band.
    const grottoColor = Fn((_: unknown[], builder: THREE.NodeBuilder) => {
      if (useShaderF16(builder)) {
        enableF16(builder)
        return grottoPaintF16({
          zoneIn: zone, markedIn: marked, mottleIn: mottle, fibreIn: fibre, streakIn: streak,
          onRimIn: onRim, nightVisIn: nightVisNode, stemIn: stemC, gillIn: gillC, rimIn: rimC,
          capIn: capC, markIn: markC,
        })
      }
      return paint.mul(mottle.add(fibre).add(streak).add(onRim.mul(0.1))).mul(float(1).sub(onRim.mul(nightVisNode).mul(0.72)))
    })() as THREE.Node<'vec3'>

    // The light after dark: embers under ash, not a sign. The whole underside glows faintly,
    // pooled round the stalk and fading to the rim; the gills are a low ripple in it, fine,
    // a little wavy, each forking in two toward the edge. The rim and the dome's freckles
    // carry a trace. All of it breathes slowly, every mushroom on its own clock, and none of
    // it is lit by day.
    // Pack per-species ember colour * nightScale and per-instance breath clock into one vec4 varying,
    // guarded by nightScaleV > 0.001 so daytime mushroom vertices skip sin(), fract(), and colour mix.
    const grottoGlowU = uniform(1).setGroup(renderGroup).onRenderUpdate(() => Math.max(0, Math.min(3, grottoGlow.value)))
    const nightScaleV = nightVisNode.mul(grottoGlowU)
    const emberFor = (ice: boolean) => Fn(() => {
      const res = vec4(0, 0, 0, 0).toVar()
      const ns = nightScaleV.toVar()
      If(ns.greaterThan(0.001), () => {
        const grottoBreathV = sin(time.mul(0.42).add(float(instanceIndex).mul(0.6180339887).fract().mul(Math.PI * 2))).mul(0.14).add(0.86)
        const emberColV = ice ? mix(glowC, vec3(0.3, 0.94, 1), 0.72)
          : mix(glowC, vec3(glowC.x.add(glowC.y).add(glowC.z).mul(1 / 3)).mul(vec3(1.0, 0.86, 0.66)), 0.5).mul(0.8)
        res.assign(vec4(emberColV.mul(ns), grottoBreathV))
      })
      return res
    })().toVarying('vGrottoEmber')
    // Borrowed light, evaluated on the actual bent vertices.
    // No light list or new material per mushroom.
    const lanterns = this.lanterns
    const borrowed = Fn(() => {
      const glow = float(0).toVar()
      If(lanterns[0].w.greaterThan(0), () => {
        for (const source of lanterns) {
          const delta = positionWorld.sub(source.xyz)
          glow.addAssign(smoothstep(.035, .9, delta.dot(delta)).oneMinus().mul(source.w))
        }
        glow.mulAssign(smoothstep(-.15, .85, normalWorld.y).mul(nightVisNode))
      })
      return glow
    })().toVarying('vWaftLight')
    const vGrottoEmber = emberFor(false)
    const woodlandLight = Fn((_: unknown[], builder: THREE.NodeBuilder) => {
      const useF16 = useShaderF16(builder)
      if (useF16) enableF16(builder)
      const res = vec3(0, 0, 0).toVar()
      If(nightScaleV.greaterThan(0.001), () => {
        const gillLight = float(0).toVar()
        // underside vanishes outside zone in (0.75, 2.35) or when normalWorld.y >= 0.25: skip all 3 Hermites on stalk, rim, dome, and top faces.
        If(zone.greaterThan(0.75).and(zone.lessThan(2.35)).and(normalWorld.y.lessThan(0.25)), () => {
          const under = float(1).toVar()
          If(normalWorld.y.greaterThan(-0.3), () => { under.assign(fall(-0.3, 0.25, normalWorld.y)) })
          const zMask = float(1).toVar()
          If(zone.lessThan(1.05), () => { zMask.assign(hermite(zone, 0.75, 1 / 0.3)) })
            .ElseIf(zone.greaterThan(2.0), () => { zMask.assign(fall(2.0, 2.35, zone)) })
          const u = zMask.mul(under).toVar()
          If(u.greaterThan(0.001), () => {
            const out = zone.sub(1).clamp(0, 1).toVar()
            const gillTerm = float(0).toVar()
            // Both pool ((1 - out)^1.7) and gills (* fall(0.78, 1.0, out)) vanish for out >= 1.0;
            // skip atan, 3D noise, both sin() calls, and pow(1.7) on outer rim/dome transition pixels.
            If(out.lessThan(0.999), () => {
              // The waviness is a field over the cap's own plane, a pixel at a time.
              const turns = atan(bio.w, bio.y.add(1e-5)).mul(1 / (Math.PI * 2))
              const wavy = turns.add(fastNoise3(vec3(bio.y.mul(0.8), bio.w.mul(0.8), 3.1)).mul(0.006)).toVar()
              if (useF16) {
                gillTerm.assign(grottoGillTermF16({ outIn: out, wavyIn: wavy }))
              } else {
                const fine = float(1).sub(abs(sin(wavy.mul(Math.PI * GILLS)))).toVar()
                const pattern = float(fine).toVar()
                // Skip forkW Hermite and forked-gill sin() across the inner 45% of every mushroom cap.
                If(out.greaterThan(0.45), () => {
                  const forkW = float(1).toVar()
                  If(out.lessThan(0.75), () => { forkW.assign(hermite(out, 0.45, 1 / 0.3)) })
                  const forked = float(1).sub(abs(sin(wavy.mul(Math.PI * GILLS * 2).add(0.9))))
                  pattern.assign(mix(fine, max(fine, forked.mul(0.85)), forkW))
                })
                const gills = float(0).toVar()
                If(pattern.greaterThan(0.3), () => {
                  If(pattern.lessThan(0.95), () => { gills.assign(hermite(pattern, 0.3, 1 / 0.65)) })
                    .Else(() => { gills.assign(1) })
                })
                const pool = float(1).sub(out).pow(1.7)
                const gillFade = float(1).toVar()
                If(out.greaterThan(0.78), () => { gillFade.assign(fall(0.78, 1.0, out)) })
                gillTerm.assign(pool.mul(0.42).add(gills.mul(0.16).mul(float(1).sub(out.mul(0.6))).mul(gillFade)))
              }
            })
            gillLight.assign(u.mul(float(0.06).add(gillTerm)).mul(vGrottoEmber.w))
          })
        })
        // A trace only: the rim is the palest paint on the mushroom, and at night's exposure any more is a neon band.
        const rimLight = onRim.mul(0.003)
        const domeLight = onDome.mul(float(0.005).add(attribute('surf', 'vec2').x.mul(0.07)))
        const stalkLight = float(0).toVar()
        If(zone.greaterThan(0.001).and(zone.lessThan(1.0)), () => {
          const sf = float(1).toVar()
          If(zone.greaterThan(0.9), () => { sf.assign(fall(0.9, 1.0, zone)) })
          stalkLight.assign(sf.mul(zone).mul(zone).mul(0.12))
        })
        res.assign(vGrottoEmber.xyz.mul(gillLight.add(rimLight).add(domeLight).add(stalkLight)))
      })
      // The dark ribs in the dome paint absorb lamplight too.
      return res.add(vec3(.72, .335, .101).mul(borrowed).mul(marked.mul(.7).oneMinus()))
    })()

    // Select once under the world cover. Ice replaces the woodland paint and
    // lanterns so the phone never compiles both finishes into the same shader.
    this.material.positionNode = mushroomBendNode(bio, pattern.w)
    this.setFinish = ice => {
      const frost = ice ? iceSurface(bio, pattern, stemC, capC, rimC, gillC, markC) : null
      // Ice has no baked woodland shade. Leave the white vertex buffer unbound.
      this.material.vertexColors = !ice
      this.material.colorNode = skipInNormalsPrePass(frost?.color ?? grottoColor, vec3(0.5))
      this.material.emissiveNode = skipInNormalsPrePass(ice ? iceGills(bio, emberFor(true), nightScaleV) : woodlandLight, vec3(0))
      this.material.roughnessNode = frost ? skipInNormalsPrePass(frost.roughness, float(1)) : null
      this.material.normalNode = frost ? skipInNormalsPrePass(frost.normal, normalViewGeometry) : null
      this.material.needsUpdate = true
    }

    Object.assign(this.material, { stationaryPositionHistory: pattern.w.greaterThan(0) })
    applyCurve(this.material, 'instance')
    scene.add(this.group)
    if (!defer) this.rebuild()
  }

  setDrawDistance(metres: number): void { this.drawDistance = Math.max(200, Math.min(effectiveSubsystemCeiling(900), metres)) }

  /** What is planted now, for capture tools and tests. */
  layout(): readonly GrottoSite[] { return this.sites }

  /** Every grotto the world was made with, for plantings that keep clear of them: brush strokes take none away (madeGround.ts). */
  laid(): readonly GrottoSite[] { return this.laidSites }

  /** A dependent planting can put the whole change behind the loading veil. */
  onLayoutChange?: (replant: () => boolean) => void
  private layoutPending = false

  /** Whether this world plants its mushrooms by one water level at every tide. The Mire's stand where the trees leave them room. */
  tideless?: () => boolean

  private layoutChanged(): boolean {
    if (seaSettled()) this.seaQ = Math.round(seaLevel() * 10)
    const treatment = Math.round(worldGrottos.value)
    const seaKey = treatment > 0 && !this.tideless?.() ? this.seaQ : -1e9
    return treatment !== this.builtTreatment
      || Math.round(worldGrottoSeed.value) !== this.builtGrottoSeed
      || worldGrottoDensity.value !== this.builtDensity
      // Object.is: until the sea has first come to rest both are NaN, and NaN !== NaN is always true.
      // Made while the sea was still moving (entering the Moon), that rebuilt without end (issue 419).
      || !Object.is(seaKey, this.builtSeaQ)
  }

  private recordBuiltSettings(): void {
    if (seaSettled()) this.seaQ = Math.round(seaLevel() * 10)
    this.builtUpgrade = mushroomSpringUpgrade.value
    this.builtSpring = scenerySpringPhysics.value
    this.builtTreatment = Math.round(worldGrottos.value)
    this.builtGrottoSeed = Math.round(worldGrottoSeed.value)
    this.builtDensity = worldGrottoDensity.value
    this.builtSeaQ = this.builtTreatment > 0 && !this.tideless?.() ? this.seaQ : -1e9
  }

  private clear(): void {
    clearMushroomTrips()
    this.springs?.dispose()
    this.springs = undefined
    this.springTilt.clear()
    this.contacts = undefined
    this.contactTouching.clear()
    this.lean.clear()
    this.slots.clear()
    for (const c of this.colliders) if (c.collider?.isValid()) this.world.removeCollider(c.collider, true)
    this.colliders = []
    this.planetMaxScale = 0
    for (const s of this.stands) for (const mesh of s.allMeshes) { this.group.remove(mesh); retire(mesh) }
    this.stands = []
    this.sites = this.laidSites = []
    this.bed = this.planted = undefined
    this.tended = []
    this.footprints = undefined
    this.count = 0
    this.inView = 0
    this.unbuiltPhysicsCount = 0
    this.moverSyncTick = 0
    this.lastMoverCount = 0
    this.lastUpdX = NaN
  }

  private contactShape(style: number, plant: GrottoPlant, seed: number, girth: number, tall: number) {
    const id = (style * GROTTO_VARIANTS + plant.variant) * GROTTO_LODS
    let profile = this.profiles.get(id)
    if (!profile) {
      const contact = buildGrottoContactShape(style, plant.variant, seed, this.icy)
      profile = contact.profile
      this.profiles.set(id, profile)
      // The contact samples come from the finest level, so its mesh is the one made with them.
      const finest = id + GROTTO_LODS - 1
      if (!this.geometries.has(finest)) this.geometries.set(finest, solidGeometry(contact.shape, true))
    }
    const horizontalScale = plant.scale * girth, verticalScale = plant.scale * tall
    return {
      height: GROTTO_HEIGHT * verticalScale, stem: profile.stemRadius * horizontalScale,
      cap: profile.capRadius * horizontalScale, neckHeight: profile.neck[1] * verticalScale,
      scale: plant.scale, horizontalScale, verticalScale, yaw: plant.yaw, profile,
    }
  }

  /**
   * True while a rebuild is under way. A rebuild ends by calling update, and update rebuilds when
   * a setting has changed: without this, a setting that never reads the same twice (a number
   * that is not a number, issue 419) had the two call each other until the stack ran out.
   */
  private rebuilding = false
  /** As SeabedLife.holdRebuild: no replant in update() while the terrain's staged rebuild runs (#904). */
  holdRebuild: (() => boolean) | null = null
  /** The terrain or a grotto setting changed: plant for the world as it is now. */
  rebuild(): void {
    drain(this.rebuildSteps())
  }

  *rebuildSteps(): Generator<SliceStep, void> {
    if (this.rebuilding) return
    this.rebuilding = true
    try { yield* this.plant() } finally { this.rebuilding = false }
  }

  /** Lazily build InstancedMesh LODs `builtMaxLod + 1 .. targetMaxLod` for one stand (#151). */
  private ensureStandVisual(s: Stand, targetMaxLod: number): void {
    const target = Math.min(GROTTO_LODS - 1, Math.max(0, targetMaxLod))
    if (s.builtMaxLod >= target) return
    const style = s.site.style
    const seed = this.sampler.data.seed
    let added = false
    for (let lod = s.builtMaxLod + 1; lod <= target; lod++) {
      for (let variant = 0; variant < GROTTO_VARIANTS; variant++) {
        const room = s.variantRooms[variant]
        if (room <= 0) continue
        const id = (style * GROTTO_VARIANTS + variant) * GROTTO_LODS + lod
        let geometry = this.geometries.get(id)
        if (!geometry) {
          geometry = solidGeometry(buildGrottoShroom(style, variant, seed, lod, this.icy), true)
          this.geometries.set(id, geometry)
        }
        const mesh = new THREE.InstancedMesh(geometry, this.material, room)
        // Bind ground data to the mesh, since different stands share the same geometry.
        if (s.roots) {
          mesh.userData.iceGround = new THREE.InstancedBufferAttribute(new Float32Array(room * 3), 3)
          mesh.userData.iceNormal = new THREE.InstancedBufferAttribute(new Float32Array(room * 3), 3)
        }
        for (let k = 0; k < room; k++) {
          mesh.setMatrixAt(k, this.hiddenMatrix)
          if (!s.roots) mesh.setColorAt(k, this.tint.setRGB(1, 1, 1))
        }
        mesh.count = 0
        mesh.visible = false
        mesh.frustumCulled = false
        // No cast shadow, as the reef has none: each shadow pass is a pipeline of its own, built
        // the first time a grotto is seen and again when the moon takes over from the sun.
        mesh.castShadow = false
        mesh.receiveShadow = resolvedQualityProfile() !== 'mobile'
        mesh.matrixAutoUpdate = false
        mesh.name = 'grotto-mushrooms'
        mesh.userData.lod = lod
        mesh.userData.grotto = s.standLook
        mesh.position.set(s.x, 0, s.z)
        mesh.updateMatrix()
        this.group.add(mesh)
        s.meshes[variant][lod] = mesh
        s.allMeshes.push(mesh)
        added = true
      }
    }
    s.builtMaxLod = target
    if (added) markStaticCurveTree(this.group)
  }

  private startTrip(handle: number, scale: number): void {
    triggerMushroomTrip(handle, scale / this.planetMaxScale)
  }

  /**
   * Make one of the solid shapes a stand still lacks; false when it has them all. All three in the frame that first
   * came within reach of a stand were 57 ms at a phone's speed (#1511).
   */
  private shapeAhead(s: Stand): boolean {
    const style = s.site.style
    const plant = this.builtFlex ? s.site.plants.find(p => !this.profiles.has((style * GROTTO_VARIANTS + p.variant) * GROTTO_LODS)) : undefined
    if (plant) this.contactShape(style, plant, this.sampler.data.seed, s.girth, s.tall)
    return !!plant
  }

  /** Lazily register SpringFlora / contact / Rapier stem capsules for one stand (#151). */
  private ensureStandPhysics(s: Stand): void {
    if (s.physicsBuilt) return
    s.physicsBuilt = true
    if (this.unbuiltPhysicsCount > 0) this.unbuiltPhysicsCount--
    const data = this.sampler.data
    const style = s.site.style
    const flex = this.builtFlex
    for (const plant of s.site.plants) {
      if (this.springs && (flex || plant.scale <= 2)) {
        const height = GROTTO_HEIGHT * plant.scale * s.tall
        const cap = GROTTO_BUILD[style].cap * plant.scale * s.girth
        const stem = GROTTO_BUILD[style].stem * plant.scale * s.girth
        const mushroom = flex ? this.contactShape(style, plant, data.seed, s.girth, s.tall) : undefined
        this.springs.register({
          ...plant, mushroom, radius: height + cap, visible: () => this.slots.has(plant),
          onContact: body => this.startTrip(body.handle, plant.scale),
          shapes: () => mushroomShapes(height, stem, cap),
          draw: tilt => {
            const q = this.springTilt.get(plant) ?? new THREE.Quaternion()
            this.springTilt.set(plant, q.copy(tilt))
            const slot = this.slots.get(plant)
            if (!slot) return
            this.matrix(plant, slot.stand)
            slot.mesh.setMatrixAt(slot.slot, this.m)
            slot.mesh.instanceMatrix.needsUpdate = true
          },
        })
      } else if (this.contacts) {
        this.contacts.register({
          x: plant.x, z: plant.z,
          radius: plant.scale * s.girth * SceneryCatalog.mushroom.radius,
          clearance: 8 + plant.scale * s.tall * GROTTO_HEIGHT,
          category: 'mushroom',
          plant,
        })
      }
    }
    if (flex) return
    // The elder's inner core catches fast chassis after the spring has begun to bend.
    const size = data.size, halfSize = size * 0.5, invSize = 1 / size
    const hasSync = Number.isFinite(this.syncX) && Number.isFinite(this.syncZ)
    for (const [index, pl] of s.site.plants.entries()) {
      const coreShare = this.contacts ? Math.min(0.6, (pl.scale - 2) * 0.6) : 0.9
      if (coreShare <= 0) continue
      const stem = GROTTO_BUILD[style].stem * pl.scale * s.girth
      const height = GROTTO_HEIGHT * pl.scale * s.tall
      const halfHeight = height * 0.36
      let wx = pl.x, wz = pl.z
      if (hasSync) {
        const dcx = pl.x - this.syncX, dcz = pl.z - this.syncZ
        wx = dcx > halfSize || dcx < -halfSize ? pl.x - size * Math.round(dcx * invSize) : pl.x
        wz = dcz > halfSize || dcz < -halfSize ? pl.z - size * Math.round(dcz * invSize) : pl.z
      }
      const radius = stem * coreShare
      const c: StaticMushroom = { x: pl.x, y: pl.y + halfHeight, z: pl.z, wx, wz, radius, halfHeight, scale: pl.scale, touching: new Set() }
      if (pl.scale >= SOLID_SCALE) {
        const desc = RAPIER.ColliderDesc.capsule(halfHeight, radius)
          .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)).setFriction(0.6)
          .setTranslation(wx, c.y, wz)
        c.collider = this.world.createCollider(desc)
      }
      if (!this.springs) {
        // No springs means no young stems or caps in Rapier. Query their resting
        // shapes directly so a brush never adds a solid or hits a hidden plant.
        const cap = GROTTO_BUILD[style].cap * pl.scale * s.girth
        const shapes = mushroomShapes(height, stem, cap)
        if (c.collider) shapes.shift() // The solid stem already detects contact.
        c.brush = { shapes, visible: () => s.level[index] >= 0 }
        c.radius = cap
      }
      this.colliders.push(c)
    }
  }

  private addStand(site: GrottoSite): void {
    const data = this.sampler.data, look = data.settings.look
    const style = site.style, kind = grottoSpeciesFor(site.species, look), m = kind.marking
    const tone = (c: readonly [number, number, number]): THREE.Color => new THREE.Color(c[0], c[1], c[2])
    const standLook: StandLook = {
      stem: tone(kind.stem), cap: tone(kind.cap), rim: tone(kind.rim), gill: tone(kind.gill), glow: tone(kind.glow), mark: tone(kind.mark),
      marking: new THREE.Vector4(m.spots, m.bands, m.ribs, m.speckle),
      // Each stand's marks fall in their own part of the noise, so two stands of one species are not marked alike.
      pattern: new THREE.Vector4(unit(hash2(site.index, 89, data.seed), 0) * 40, kind.bandRate, kind.ribCount, 0),
    }
    // Read each root's colour and slope once, without a terrain texture.
    const phases = this.icy ? glacialFieldPhases(data.seed) : null
    const roots = phases ? site.plants.map(({ x, z }) => {
      const normal = this.sampler.normalAt(x, z, new THREE.Vector3())
      const cover = sampleGlacialField(x, z, data.size, phases)
      return { normal, colour: tone(glacialGroundColour(cover, 1 - normal.y, [0, 0, 0])) }
    }) : undefined
    const variantRooms = new Array<number>(GROTTO_VARIANTS).fill(0)
    let youngTotal = 0
    const groundY = this.sampler.heightAt(site.x, site.z)
    let minY = groundY, maxY = groundY + 4, boundRadius = 4
    for (const plant of site.plants) {
      // Count every planted stand, including distant ones with no physics yet.
      this.planetMaxScale = Math.max(this.planetMaxScale, plant.scale)
      const footprint = { x: plant.x, z: plant.z, radius: plant.scale * kind.girth * SceneryCatalog.mushroom.radius, clearance: 0, category: 'mushroom' }
      this.footprints!.register(footprint)
      variantRooms[plant.variant]++
      if (plant.scale < SOLID_SCALE) youngTotal++
      const h = GROTTO_HEIGHT * plant.scale * kind.tall
      const capR = GROTTO_BUILD[style].cap * plant.scale * kind.girth
      const dx = plant.x - site.x, dz = plant.z - site.z
      const r = Math.hypot(dx, dz) + capR + 2
      if (r > boundRadius) boundRadius = r
      if (plant.y < minY) minY = plant.y
      if (plant.y + h + capR > maxY) maxY = plant.y + h + capR
    }
    const meshes: THREE.InstancedMesh[][] = Array.from({ length: GROTTO_VARIANTS }, () => [])
    this.stands.push({
      site, standLook, roots, girth: kind.girth, tall: kind.tall, variantRooms, meshes, allMeshes: [],
      builtMaxLod: -1, physicsBuilt: false,
      level: new Int8Array(site.plants.length).fill(-1),
      x: site.x, z: site.z, groundY, minY, maxY, boundRadius, youngTotal,
      shown: false, inFrustum: true, graphics: -1, topAngle: 0, topAngleInvR: -1, horizBase: 0,
    })
    this.unbuiltPhysicsCount++
  }

  /** The stands as the world was made with them: brush strokes deal none of them afresh (madeGround.ts). */
  private *lay(treatment: number): Generator<SliceStep, GrottoSite[]> {
    const made = madeGround(this.sampler), n = new THREE.Vector3(), seed = worldGrottoSeed.value, density = worldGrottoDensity.value
    const liquid = (x: number, z: number) => this.liquidTop(x, z, made.data), wet = (x: number, z: number) => this.wet(x, z, made.data)
    return yield* laidOnceSteps(this.sampler, `grottos ${treatment} ${seed} ${density}`, () => grottoLayoutSteps(
      made.data, (x, z) => made.heightAt(x, z), (x, z) => 1 - made.normalAt(x, z, n).y, liquid, wet, treatment, seed, density,
      this.canopy?.() ?? canopySpace(made.data, seaLevel(), { sampler: made, liquid, wet }),
    ))
  }

  private *plant(): Generator<SliceStep, void> {
    const sea = this.builtSeaQ
    this.recordBuiltSettings()
    const treatment = Math.round(worldGrottos.value), data = this.sampler.data
    const variant = grottoVariantFor(resolveBiomeContext({ settings: data.settings }))
    // Laid before anything is cleared away: a stroke's planting may run in pieces between drawn frames (#542).
    const laid = treatment < 1 || variant === 'none' ? [] : yield* this.lay(treatment)
    yield
    const { bed, tended, laidSites: before } = this
    this.clear()
    this.syncX = this.syncZ = NaN
    if (treatment < 1 || variant === 'none') { this.group.visible = false; return }
    const ice = variant === 'frost-crystal'
    // A change of planet can keep the seed. Discard frosted shades on the way out too.
    if (data.seed !== this.builtSeed || ice !== this.icy) {
      for (const g of this.geometries.values()) g.dispose()
      this.geometries.clear()
      if (data.seed !== this.builtSeed) this.profiles.clear()
      this.builtSeed = data.seed
    }
    if (!this.material.emissiveNode || ice !== this.icy) {
      this.icy = ice
      this.setFinish(ice)
    }
    // The same groves on ground somebody shaped (#542): whoever tends one goes on doing it, in the bed planted for them.
    // Not where the sea has moved: a bed that was dry may have no dry way in, though every grove came out the same.
    const again = Object.is(sea, this.builtSeaQ) && sameValue(before, laid)
    this.laidSites = again ? before : laid
    if (again) this.bed = bed
    this.sites = standingGrottos(this.sampler, this.liquidTop, this.laidSites)
    if (!this.sites.length && !this.bed) { this.group.visible = false; return }
    this.footprints = new SceneryOccupancy(data.size)
    const flex = scenerySpringPhysics.value > 0 && this.builtUpgrade > 0
    this.builtFlex = flex
    if (scenerySpringPhysics.value > 0) {
      this.springs = new SpringFlora(this.world, data.size)
      if (!flex) this.contacts = new SceneryOccupancy(data.size)
    }
    this.sites.forEach(site => this.addStand(site))
    this.standBed()

    if (!this.lazyStands) {
      for (let i = 0; i < this.stands.length; i++) {
        this.ensureStandVisual(this.stands[i], GROTTO_LODS - 1)
        this.ensureStandPhysics(this.stands[i])
      }
    } else if (this.stands.length > 0) {
      // Eagerly warm only the single stand nearest spawn/camera (capped at LOD_CAP[graphics])
      // so precompileMeshes() yields a real grotto-mushrooms mesh with zero late GPU pipelines (#151).
      const refX = this.camera ? this.camera.position.x : (data.layout.spawns?.[0]?.x ?? 0)
      const refZ = this.camera ? this.camera.position.z : (data.layout.spawns?.[0]?.z ?? 0)
      const size = data.size, halfSize = size * 0.5, invSize = 1 / size
      let nearestIdx = 0
      let bestDistSq = Infinity
      for (let i = 0; i < this.stands.length; i++) {
        const s = this.stands[i]
        const dx = s.x - refX, dz = s.z - refZ
        const wx = dx > halfSize || dx < -halfSize ? dx - size * Math.round(dx * invSize) : dx
        const wz = dz > halfSize || dz < -halfSize ? dz - size * Math.round(dz * invSize) : dz
        const d2 = wx * wx + wz * wz
        if (d2 < bestDistSq) { bestDistSq = d2; nearestIdx = i }
      }
      // Build LOD 0 on the single nearest stand so precompileMeshes() yields a real grotto-mushrooms
      // mesh (zero late GPU pipelines); update() below upgrades any in-range stand to its needed LOD.
      this.ensureStandVisual(this.stands[nearestIdx], 0)
    }

    if (again) this.tend(tended)
    this.group.visible = this.stands.length > 0
    markStaticCurveTree(this.group)
    this.update()
  }

  /** One mesh of the one material, so entering a world with grottos builds it under the veil. */
  *precompileMeshes(): Iterable<THREE.Mesh> {
    const first = this.stands.find(s => s.allMeshes.length > 0)?.allMeshes[0]
    if (first) yield first
  }
  precompileQualityMeshes(): Iterable<THREE.Mesh> {
    this.prepareGarden()
    return this.precompileMeshes()
  }

  private readonly colPos = { x: 0, y: 0, z: 0 }
  /** The last look at the stands in reach made a shape for one of them, and there may be more to make. */
  private shapesLeft = false

  /** Keep each collider on the tile image nearest the player (`keepSeam()`), lazily building nearby stands. */
  syncColliders(px: number, pz: number, movers?: readonly RAPIER.RigidBody[]): void {
    if (!Number.isFinite(px) || !Number.isFinite(pz)) return
    const { syncX: fromX, syncZ: fromZ } = this
    const moved = !(Math.abs(px - fromX) < GROTTO_SYNC_STEP && Math.abs(pz - fromZ) < GROTTO_SYNC_STEP)
    if (!this.lazyStands) {
      if (!this.colliders.length || !moved) return
      this.syncX = px; this.syncZ = pz
      this.shiftColliders(px, pz)
      return
    }

    const moverCount = movers?.length ?? 0
    if (!moved) {
      if (this.unbuiltPhysicsCount === 0) return
      if (moverCount === this.lastMoverCount) {
        // With nobody else about, only for somebody who stopped on the way: the rest of the shapes come while they stand.
        if (moverCount === 0 && !this.shapesLeft) return
        if (++this.moverSyncTick < GROTTO_MOVER_POLL_TICKS) return
        this.moverSyncTick = 0
      } else {
        this.lastMoverCount = moverCount
        this.moverSyncTick = 0
      }
    } else {
      this.syncX = px
      this.syncZ = pz
      this.moverSyncTick = 0
      this.lastMoverCount = moverCount
    }
    const across = this.sampler.data.size, jx = px - fromX, jz = pz - fromZ
    // An arrival or a jump is behind a cover: everything within reach is made there and then.
    const drove = Math.hypot(jx - across * Math.round(jx / across), jz - across * Math.round(jz / across)) < GROTTO_PHYSICS_ACTIVATE_R

    if (this.unbuiltPhysicsCount > 0) {
      let activeMovers = 0
      if (movers && moverCount > 0) {
        if (this.moverCoords.length < moverCount * 2) this.moverCoords = new Float64Array(moverCount * 2)
        for (let i = 0; i < moverCount; i++) {
          const body = movers[i]
          if (!body.isValid()) continue
          const t = body.translation()
          this.moverCoords[activeMovers * 2] = t.x
          this.moverCoords[activeMovers * 2 + 1] = t.z
          activeMovers++
        }
      }
      const size = this.sampler.data.size, halfSize = size * 0.5, invSize = 1 / size
      const coords = this.moverCoords
      let made = false
      for (let i = 0; i < this.stands.length; i++) {
        const s = this.stands[i]
        if (s.physicsBuilt) continue
        const actR = s.boundRadius + GROTTO_PHYSICS_ACTIVATE_R
        const actSq = actR * actR
        const atOnceSq = drove ? (s.boundRadius + GROTTO_PHYSICS_AT_ONCE_R) ** 2 : Infinity
        const dsx = s.x - px, dsz = s.z - pz
        const wx = dsx > halfSize || dsx < -halfSize ? s.x - size * Math.round(dsx * invSize) : s.x
        const wz = dsz > halfSize || dsz < -halfSize ? s.z - size * Math.round(dsz * invSize) : s.z
        const pdx = wx - px, pdz = wz - pz
        let nearest = pdx * pdx + pdz * pdz
        if (nearest > Math.min(actSq, atOnceSq)) {
          for (let j = 0; j < activeMovers; j++) {
            const mx = coords[j * 2], mz = coords[j * 2 + 1]
            const dmx = s.x - mx, dmz = s.z - mz
            const mwx = dmx > halfSize || dmx < -halfSize ? s.x - size * Math.round(dmx * invSize) : s.x
            const mwz = dmz > halfSize || dmz < -halfSize ? s.z - size * Math.round(dmz * invSize) : s.z
            const mdx = mwx - mx, mdz = mwz - mz
            nearest = Math.min(nearest, mdx * mdx + mdz * mdz)
          }
        }
        if (nearest > actSq) continue
        if (nearest > atOnceSq && (made || this.shapeAhead(s))) { made = true; continue }
        this.ensureStandPhysics(s)
      }
      this.shapesLeft = made
    }

    if (moved && this.colliders.length > 0) this.shiftColliders(px, pz)
  }

  private shiftColliders(px: number, pz: number): void {
    const size = this.sampler.data.size
    const halfSize = size * 0.5
    const invSize = 1 / size
    const pos = this.colPos
    for (let i = 0; i < this.colliders.length; i++) {
      const c = this.colliders[i]
      const dcx = c.x - px, dcz = c.z - pz
      const wx = dcx > halfSize || dcx < -halfSize ? c.x - size * Math.round(dcx * invSize) : c.x
      const wz = dcz > halfSize || dcz < -halfSize ? c.z - size * Math.round(dcz * invSize) : c.z
      if (wx === c.wx && wz === c.wz) continue
      c.wx = wx; c.wz = wz
      if (c.collider?.isValid()) { pos.x = wx; pos.y = c.y; pos.z = wz; c.collider.setTranslation(pos) }
    }
  }

  /** Static stems, elder cores and the passable shapes used with springs off. */
  checkColliderContacts(body: RAPIER.RigidBody, extraBodies?: readonly RAPIER.RigidBody[]): void {
    const cols = this.colliders
    if (cols.length === 0) return
    const extraLen = extraBodies ? extraBodies.length : 0
    for (let bi = -1; bi < extraLen; bi++) {
      const b = bi < 0 ? body : extraBodies![bi]
      if (!b.isValid()) continue
      const bp = b.translation()
      const handle = b.handle
      const numCol = b.numColliders()
      for (let i = 0; i < cols.length; i++) {
        const c = cols[i]
        const wasTouching = c.touching.has(handle)
        const reach = c.radius + 6
        const dx = bp.x - c.wx, dz = bp.z - c.wz
        let touching = false
        if (dx * dx + dz * dz < reach * reach && Math.abs(bp.y - c.y) < c.halfHeight + 6) {
          const solid = c.collider?.isValid() ? c.collider : undefined
          const brush = c.brush?.visible() ? c.brush.shapes : undefined
          for (let j = 0; j < numCol; j++) {
            const chassis = b.collider(j)
            if (chassis.isSensor()) continue
            if (solid && chassis.contactCollider(solid, 0.12, this.contactHit)) {
              touching = true
              break
            }
            if (!brush) continue
            const pos = this.colPos
            pos.x = c.wx; pos.z = c.wz
            for (const part of brush) {
              pos.y = c.y - c.halfHeight + part.translation.y
              if (chassis.contactShape(part.shape, pos, part.rotation, 0.12, this.contactHit)) {
                touching = true
                break
              }
            }
            if (touching) break
          }
        }
        if (touching) {
          if (!wasTouching) {
            c.touching.add(handle)
            this.startTrip(handle, c.scale)
          }
        } else if (wasTouching) {
          c.touching.delete(handle)
        }
      }
    }
  }

  interact(body: RAPIER.RigidBody, dt: number, extraBodies?: readonly RAPIER.RigidBody[], wheelsOf?: FloraWheels): void {
    if (!Number.isFinite(dt) || dt < 0) return
    this.springs?.step(body, dt, extraBodies, wheelsOf)
    this.checkColliderContacts(body, extraBodies)
    const part = SceneryCatalog.mushroom.parts.stem
    if (part.tier !== 'springy') return
    if (!this.contacts && this.lean.size === 0) return
    const size = this.sampler.data.size, halfSize = size * 0.5, invSize = 1 / size
    if (this.contacts) {
      const extraLen = extraBodies ? extraBodies.length : 0
      for (let bi = -1; bi < extraLen; bi++) {
        const b = bi < 0 ? body : extraBodies![bi]
        if (!b.isValid()) continue
        const p = b.translation(), v = b.linvel(), handle = b.handle
        this.hitPlantsScratch.clear()
        for (const { plant: pl } of this.contacts.candidates(p.x, p.z)) {
          const stand = this.slots.get(pl)?.stand
          if (!stand || p.y < pl.y - 1 || p.y > pl.y + GROTTO_HEIGHT * pl.scale * stand.tall * 0.75 + 1) continue
          const prior = this.lean.get(pl), h = Math.max(0, p.y - pl.y)
          const dpx = pl.x - p.x, dpz = pl.z - p.z
          const plx = dpx > halfSize || dpx < -halfSize ? pl.x - size * Math.round(dpx * invSize) : pl.x
          const plz = dpz > halfSize || dpz < -halfSize ? pl.z - size * Math.round(dpz * invSize) : pl.z
          const dx = p.x - plx - (prior?.x ?? 0) * h
          const dz = p.z - plz - (prior?.z ?? 0) * h
          const force = vehicleContact(b, part, pl.scale, dx, dz, GROTTO_BUILD[stand.site.style].stem * pl.scale * stand.girth, v.x, v.z, dt)
          if (!force) continue
          if (bi < 0) {
            applyContact(b, force)
            const lean = prior ?? newLean()
            lean.vx += force.bendX
            lean.vz += force.bendZ
            this.lean.set(pl, lean)
          }
          this.hitPlantsScratch.add(pl)
          let set = this.contactTouching.get(pl)
          if (!set) { set = new Set(); this.contactTouching.set(pl, set) }
          if (!set.has(handle)) {
            set.add(handle)
            this.startTrip(handle, pl.scale)
          }
        }
        if (this.contactTouching.size > 0) {
          for (const [pl, set] of this.contactTouching) {
            if (set.has(handle) && !this.hitPlantsScratch.has(pl)) {
              set.delete(handle)
              if (set.size === 0) this.contactTouching.delete(pl)
            }
          }
        }
      }
    }
    for (const [pl, lean] of this.lean) {
      const moving = recover(lean, dt, part.stiffness * (1 + pl.scale), part.damping, part.maxBendRadians)
      const slot = this.slots.get(pl)
      if (slot) {
        this.matrix(pl, slot.stand)
        slot.mesh.setMatrixAt(slot.slot, this.m)
        slot.mesh.instanceMatrix.needsUpdate = true
      }
      if (!moving) this.lean.delete(pl)
    }
  }

  hasFloraBody(bodyHandle: number): boolean {
    return this.springs?.hasBody(bodyHandle) ?? false
  }

  impulseFloraByBody(bodyHandle: number, ix: number, iy: number, iz: number, hitY?: number): boolean {
    return this.springs?.impulseByBody(bodyHandle, ix, iy, iz, hitY) ?? false
  }

  floraLocalOffset(bodyHandle: number, worldPoint: { x: number; y: number; z: number }, out: { x: number; y: number; z: number }): boolean {
    return this.springs?.attachOffset(bodyHandle, worldPoint, out) ?? false
  }

  floraAnchorWorld(bodyHandle: number, localOffset: { x: number; y: number; z: number }, out: THREE.Vector3): boolean {
    return this.springs?.anchorWorld(bodyHandle, localOffset, out) ?? false
  }

  blastFlora(at: { x: number; y: number; z: number }, radius: number, strength: number): number {
    return this.springs?.blast(at, radius, strength) ?? 0
  }

  gustFlora(origin: { x: number; y: number; z: number }, dir: { x: number; y: number; z: number }, range: number, coneCos: number, strength: number): number {
    return this.springs?.gust(origin, dir, range, coneCos, strength) ?? 0
  }

  pickFloraInCone(origin: { x: number; y: number; z: number }, dir: { x: number; y: number; z: number }, range: number, coneCos: number) {
    return this.springs?.pickInCone(origin, dir, range, coneCos) ?? null
  }

  private matrix(pl: GrottoPlant, s: Stand): void {
    const lean = this.lean.get(pl)
    this.q.setFromAxisAngle(this.up, pl.yaw)
    const spring = this.springTilt.get(pl)
    if (spring) this.q.premultiply(spring)
    if (lean) this.q.premultiply(this.tilt.setFromEuler(this.angle.set(lean.z, 0, -lean.x)))
    this.m.compose(this.p.set(pl.x - s.x, pl.y, pl.z - s.z), this.q, this.sc.set(pl.scale * s.girth, pl.scale * s.tall, pl.scale * s.girth))
  }

  private lastUpdX = NaN
  private lastUpdY = NaN
  private lastUpdZ = NaN
  private lastUpdQx = NaN
  private lastUpdQy = NaN
  private lastUpdQz = NaN
  private lastUpdQw = NaN
  private lastUpdProj0 = NaN
  private lastUpdGfx = -1
  private lastUpdDrawDist = NaN
  private lastUpdInvR = NaN
  private lastUpdHsX = NaN
  private lastUpdHsZ = NaN
  private lastUpdEyeM = NaN
  private lastUpdSeaA = NaN
  private readonly frustum = new THREE.Frustum()
  private readonly projScreen = new THREE.Matrix4()
  private readonly cullSphere = new THREE.Sphere()

  update(): void {
    if (!this.rebuilding && !this.layoutPending && !this.holdRebuild?.()) {
      if (this.layoutChanged()) {
        if (!this.onLayoutChange) { this.rebuild(); return }
        const data = this.sampler.data
        this.layoutPending = true
        this.onLayoutChange(() => {
          this.layoutPending = false
          // The slider may have returned or the terrain already rebuilt while the veil rose.
          if (this.sampler.data !== data || !this.layoutChanged()) return false
          this.rebuild()
          return true
        })
        return
      }
      if (mushroomSpringUpgrade.value !== this.builtUpgrade || scenerySpringPhysics.value !== this.builtSpring) {
        this.rebuild()
        return
      }
    }
    if (!this.stands.length) return
    const graphics = Math.max(0, Math.min(5, Math.round(qualityLevel.value)))
    const cam = this.camera
    const c = cam?.position, size = this.sampler.data.size
    const cq = cam?.quaternion
    const proj0 = cam ? cam.projectionMatrix.elements[0] : NaN
    const hs = horizonState()
    const hsInvR = hs.invR
    if (c && this.lean.size === 0
      && c.x === this.lastUpdX && c.y === this.lastUpdY && c.z === this.lastUpdZ
      && (!cq || (cq.x === this.lastUpdQx && cq.y === this.lastUpdQy && cq.z === this.lastUpdQz && cq.w === this.lastUpdQw))
      && proj0 === this.lastUpdProj0
      && graphics === this.lastUpdGfx && this.drawDistance === this.lastUpdDrawDist
      && hsInvR === this.lastUpdInvR
      && (hsInvR <= 0 || (hs.x === this.lastUpdHsX && hs.z === this.lastUpdHsZ && hs.eyeAngleMargin === this.lastUpdEyeM && hs.seaHorizonAngle === this.lastUpdSeaA))
    ) return
    if (c) {
      this.lastUpdX = c.x; this.lastUpdY = c.y; this.lastUpdZ = c.z
      if (cq) { this.lastUpdQx = cq.x; this.lastUpdQy = cq.y; this.lastUpdQz = cq.z; this.lastUpdQw = cq.w }
      this.lastUpdProj0 = proj0
      this.lastUpdGfx = graphics; this.lastUpdDrawDist = this.drawDistance
      this.lastUpdInvR = hsInvR; this.lastUpdHsX = hs.x; this.lastUpdHsZ = hs.z
      this.lastUpdEyeM = hs.eyeAngleMargin; this.lastUpdSeaA = hs.seaHorizonAngle
    } else {
      this.lastUpdX = NaN
    }
    // Only frustum-cull when the camera has a live synced matrixWorld (skip unit tests that move position directly).
    let hasFrustum = false
    if (cam && c && (cam as THREE.PerspectiveCamera).isPerspectiveCamera === true && proj0 > 1e-6) {
      const ce = cam.matrixWorld.elements
      if (Math.abs(ce[12] - c.x) < 0.05 && Math.abs(ce[13] - c.y) < 0.05 && Math.abs(ce[14] - c.z) < 0.05) {
        this.projScreen.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse)
        this.frustum.setFromProjectionMatrix(this.projScreen)
        hasFrustum = true
      }
    }
    const drawDistSq = this.drawDistance * this.drawDistance
    const halfSize = size * 0.5
    const invSize = 1 / size
    const hsR = hs.R
    const eyeDist = hsInvR > 0 ? hs.eyeAngleMargin * hsR : 0
    const seaDist = hsInvR > 0 ? hs.seaHorizonAngle * hsR : 0
    const hsX = hs.x, hsZ = hs.z
    const lodScale = LOD_SCALE[graphics]
    const lodCap = LOD_CAP[graphics]
    const qualityShare = QUALITY_SHARE[graphics]
    const farCut = LOD_REACH[0] * (1 + LOD_HYSTERESIS)
    const farCutSq = farCut * farCut
    const camX = c ? c.x : 0, camY = c ? c.y : 0, camZ = c ? c.z : 0
    let count = 0, inView = 0
    for (let si = 0; si < this.stands.length; si++) {
      const s = this.stands[si]
      let x = s.x, z = s.z
      if (c) {
        const dsx = s.x - camX, dsz = s.z - camZ
        x = dsx > halfSize || dsx < -halfSize ? s.x - size * Math.round(dsx * invSize) : s.x
        z = dsz > halfSize || dsz < -halfSize ? s.z - size * Math.round(dsz * invSize) : s.z
      }
      let shown = true
      if (c) {
        const sdx = x - camX, sdz = z - camZ
        shown = sdx * sdx + sdz * sdz < drawDistSq
        if (shown && hsInvR > 0) {
          const top = s.groundY + 12
          let maxDist: number
          if (top > 0) {
            if (s.topAngleInvR !== hsInvR) {
              s.topAngleInvR = hsInvR
              s.topAngle = Math.acos(hsR / (hsR + top + 2))
              s.horizBase = s.topAngle * hsR + 14
            }
            maxDist = eyeDist + s.horizBase
          } else {
            maxDist = seaDist + 14
          }
          const hdx = x - hsX, hdz = z - hsZ
          if (hdx * hdx + hdz * hdz > maxDist * maxDist) shown = false
        }
      }
      if (!shown && !s.shown) { s.graphics = graphics; continue }
      let changed = shown !== s.shown || graphics !== s.graphics
      s.shown = shown; s.graphics = graphics
      if (!shown) {
        s.level.fill(-1)
        changed = true
      } else {
        // The young are thinned for a weaker device; the grown, which can be hit, are always drawn.
        let young = 0
        let maxWant = -1
        // By the stand as planted, and each young mushroom by its planted place among the young
        // (issue 1016): removing one never changes which of the others a weaker device draws.
        const youngShown = Math.round((s.site.youngPlanned ?? s.youngTotal) * qualityShare)
        const plants = s.site.plants
        const bed = s.site === this.planted
        const offX = x - s.x - camX, offZ = z - s.z - camZ
        const standTall6 = GROTTO_HEIGHT * s.tall * 0.6
        for (let i = 0; i < plants.length; i++) {
          const pl = plants[i]
          let want = -1
          if (bed || pl.scale >= SOLID_SCALE || (pl.youngRank ?? young++) < youngShown || this.tended.includes(pl)) {
            // Distance for its size: a mushroom twice as tall holds each level twice as far.
            const now = s.level[i] < 0 ? -1 : s.level[i]
            if (c) {
              const dx = pl.x + offX, dy = pl.y + standTall6 * pl.scale - camY, dz = pl.z + offZ
              const rawDSq = dx * dx + dy * dy + dz * dz
              const effScale = pl.scale * lodScale
              const effScaleSq = effScale * effScale
              if (rawDSq > effScaleSq * farCutSq) {
                want = 0
              } else {
                want = rawDSq < effScaleSq * LOD_REACH_SQ[2] ? 3 : rawDSq < effScaleSq * LOD_REACH_SQ[1] ? 2 : rawDSq < effScaleSq * LOD_REACH_SQ[0] ? 1 : 0
                // Hysteresis: stay where it is unless it is clear of the boundary it would cross.
                if (now >= 0 && want !== now) {
                  const k = want < now ? want : now
                  if (want > now ? rawDSq > effScaleSq * LOD_REACH_LO_SQ[k] : rawDSq < effScaleSq * LOD_REACH_HI_SQ[k]) want = now
                }
              }
            } else {
              want = 3
            }
            if (want > lodCap) want = lodCap
          }
          // Keep the whole crescent in one instance batch at the level
          // of its first working cap, even on a screen that thins the wild.
          if (bed) {
            maxWant = Math.min(want, 2)
            if (s.level[0] !== maxWant) { s.level.fill(maxWant); changed = true }
            break
          }
          if (want > maxWant) maxWant = want
          if (want !== s.level[i]) { s.level[i] = want; changed = true }
        }
        if (maxWant > s.builtMaxLod) {
          this.ensureStandVisual(s, maxWant)
          changed = true
        }
      }
      if (changed) this.deal(s)
      let standInFrustum = shown
      if (shown && hasFrustum && c) {
        const fdx = x - camX, fdz = z - camZ
        const drop = hsInvR > 0 ? (fdx * fdx + fdz * fdz) * 0.5 * hsInvR : 0
        const midY = (s.minY + s.maxY) * 0.5 - drop * 0.5
        const halfH = (s.maxY - s.minY) * 0.5 + drop * 0.5
        this.cullSphere.center.set(x, midY, z)
        this.cullSphere.radius = Math.hypot(s.boundRadius, halfH) + 8
        standInFrustum = this.frustum.intersectsSphere(this.cullSphere)
      }
      s.inFrustum = standInFrustum
      const allMeshes = s.allMeshes
      for (let mi = 0; mi < allMeshes.length; mi++) {
        const mesh = allMeshes[mi]
        const wantVis = standInFrustum && mesh.count > 0
        if (mesh.visible !== wantVis) mesh.visible = wantVis
        if (wantVis && (mesh.position.x !== x || mesh.position.z !== z)) { mesh.position.set(x, 0, z); mesh.updateMatrix() }
        if (wantVis) count += mesh.count
      }
      if (standInFrustum) inView++
    }
    this.count = count
    this.inView = inView
  }

  private readonly hiddenMatrix = new THREE.Matrix4().makeScale(0, 0, 0)
  private readonly tint = new THREE.Color()
  private readonly m = new THREE.Matrix4()
  private readonly q = new THREE.Quaternion()
  private readonly up = new THREE.Vector3(0, 1, 0)
  private readonly p = new THREE.Vector3()
  private readonly sc = new THREE.Vector3()

  /** Put each of a grotto's mushrooms in the mesh of its shape and level. A dozen matrices, only when a level changes. */
  private deal(s: Stand): void {
    const allMeshes = s.allMeshes
    for (let mi = 0; mi < allMeshes.length; mi++) allMeshes[mi].count = 0
    const plants = s.site.plants
    for (let i = 0; i < plants.length; i++) {
      const pl = plants[i]
      const lod = s.level[i]
      if (lod < 0) { this.slots.delete(pl); continue }
      const mesh = s.meshes[pl.variant][lod], slot = mesh.count++
      // In the stand's own frame, so the whole stand moves as one across the world's seam.
      if (this.springs) this.slots.set(pl, { mesh, slot, stand: s })
      this.matrix(pl, s)
      mesh.setMatrixAt(slot, this.m)
      if (s.roots) {
        const { colour, normal } = s.roots[i]
        mesh.userData.iceGround.setXYZ(slot, colour.r, colour.g, colour.b)
        mesh.userData.iceNormal.setXYZ(slot, normal.x, normal.y, normal.z)
        continue
      }
      // Its age, from its size: the young pale and a little yellow, as fresh growth is; the
      // elders deeper and duller. And each a shade of its own.
      const young = 1 - Math.max(0, Math.min(1, (pl.scale - 0.35) / 2.2)), shade = (0.86 + 0.24 * young) * (0.9 + 0.2 * pl.tone)
      mesh.setColorAt(slot, this.tint.setRGB(shade * (1 + 0.05 * young), shade * (1 + 0.02 * young), shade * (1 - 0.08 * young)))
    }
    for (let mi = 0; mi < allMeshes.length; mi++) {
      const mesh = allMeshes[mi]
      mesh.visible = mesh.count > 0
      if (!mesh.visible) continue
      mesh.instanceMatrix.needsUpdate = true
      if (s.roots) {
        mesh.userData.iceGround.needsUpdate = true
        mesh.userData.iceNormal.needsUpdate = true
      }
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
    }
  }

  /** For the capture tools and tests: every mushroom drawn now as (x, z, level of detail), and the triangles and draws they cost. */
  drawn(): { plants: { x: number; z: number; lod: number }[]; triangles: number; draws: number; byLod: number[] } {
    const plants: { x: number; z: number; lod: number }[] = [], byLod = Array.from({ length: GROTTO_LODS }, () => 0)
    let triangles = 0, draws = 0
    for (const s of this.stands) {
      if (!s.inFrustum) continue
      s.site.plants.forEach((pl, i) => { if (s.level[i] >= 0) { plants.push({ x: pl.x, z: pl.z, lod: s.level[i] }); byLod[s.level[i]]++ } })
      for (const mesh of s.allMeshes) if (mesh.visible && mesh.count > 0) { draws++; triangles += mesh.count * mesh.geometry.getAttribute('position').count / 3 }
    }
    return { plants, triangles, draws, byLod }
  }

  dispose(): void {
    this.clear()
    for (const g of this.geometries.values()) g.dispose()
    this.geometries.clear()
    this.profiles.clear()
    this.material.dispose()
    this.scene.remove(this.group)
  }
}
