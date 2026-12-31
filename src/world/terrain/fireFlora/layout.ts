import { wrapCoord } from '../../../../shared/wrap'
import { drain, type SliceStep } from '../../../core/sliced'
import { clearOfPlates, singerClearings } from '../../chime/sites'
import { clipRiverAboveLevel, waterRiverLines } from '../../water/falls'
import { nearCavern } from '../caves/cavernLayout'
import { cavernMagmaPoolSurfaceAt } from '../caves/cavernShape'
import { SEA_LEVEL, type TerrainData } from '../generate'
import { lavaSurfaceAt } from '../lava'
import { bankAt, bankMarginNow, clearOfBanks, type BankSources } from '../lavaBanks'
import { keepPlants, laidOnceSteps, madeGround, roundStands, standing } from '../madeGround'
import { rng, subSeed } from '../noise'
import { ROAD_FLAT_HALF } from '../roadConstants'
import { SceneryOccupancy, structuralOccupancy } from '../sceneryOccupancy'
import { HeightSampler } from '../sampler'
import { permitsRoot } from '../surface'
import { materializationPointOf } from '../spawn'
import { springCavePoolSurfaceAt } from '../springCaveLayout'
import { fireFootprint } from './plantFootprints'
import type { GrottoSite } from '../Grottos'
import { kindProfile, landKinds, plantStack, PlantSpace, seatSteps, stemSpacing, type Slide } from '../plantSpace'
import { reserveMushrooms } from '../plantOrder'
import type { Species } from './plants'
import { spaceBaseDiscs } from '../../architecture/baseFootprint'
import { isFeaturePermitted, resolveBiomeContext } from '../../biomeCanon'
import { fireRegionGroveDensity } from './fireRegionWeights'

export interface FireSite {
  x: number
  y: number
  z: number
  kind: Species
  scale: number
  yaw: number
}

/** Every lava river's planned channel, as something to keep off. */
const channels = (data: TerrainData): BankSources =>
  ({ worldSize: data.size, discs: [], strips: data.lava.rivers.map((r) => ({ points: r.points, half: r.width * 0.5 })) })

/** Metres between a plant and the lava. Every bank look keeps less, so only a player's own slider for it can ask for more. */
export const FIRE_BANK_MARGIN = 4

/** Minimum metres above the live sea/lava surface for a Fire plant to stay visible and physical (#1247). */
export const FIRE_SEA_CLEARANCE = 1.3

/** Shared visibility and physics predicate for a Fire plant against the live sea/lava level (#1247). */
export function firePlantAboveSea(y: number, sea: number): boolean {
  return !(y < sea + FIRE_SEA_CLEARANCE)
}

interface FireBaseGround {
  liquid: (x: number, z: number) => number
  banks: BankSources
}

/** By the world and not by the sampler: the game keeps one sampler and hands it the new world's ground (`ProceduralTerrain`). */
const baseGroundCache = new WeakMap<TerrainData, FireBaseGround>()

/**
 * Fire's own base-sea liquid surface and lava banks (at `SEA_LEVEL = 0`), matching
 * `ProceduralTerrain.liquidLevelAt` and `Volcanics.banks.current` at Fire's default sea level (#1247).
 *
 * Planning against this fixed baseline guarantees every client — early host or late joiner —
 * builds the exact same Fire forest regardless of live `world.lavaAltitude`.
 */
export function fireBaseGround({ data }: Pick<HeightSampler, 'data'>, sea = SEA_LEVEL): FireBaseGround {
  if (sea === SEA_LEVEL) {
    const cached = baseGroundCache.get(data)
    if (cached) return cached
  }
  // A sampler of its own: the caller's may be reading another world by the time `liquid` is asked.
  const sampler = new HeightSampler(data), { lava, settings, size } = data, hot = settings.dry ? -Infinity : sea
  const lines = waterRiverLines(data, sampler, sea)
  const seated = Boolean(settings.riverSeating) && !settings.waterwaysV2
  const strips = lava.rivers.flatMap((r, i) => {
    const points = r.points.length < 2 ? [] : lines?.[i] ?? clipRiverAboveLevel(r.points, hot)
    return points.length < 2 ? [] : [{ points, half: (r.width + 1.5) * 0.5 }]
  })
  const sources = lava.rivers.flatMap(({ source: p }) =>
    p && (settings.dry > 0 || p.surface > hot + 0.02) && !data.caves?.some(c => c.poolRadius > 0 && c.poolX === p.x && c.poolZ === p.z) ? [p] : [])
  const banks: BankSources = { worldSize: size, strips, discs: [...lava.pools, ...(lava.lake ? [lava.lake] : []), ...sources] }
  const liquid = (px: number, pz: number) => {
    const x = wrapCoord(px, size), z = wrapCoord(pz, size)
    return cavernMagmaPoolSurfaceAt(data.caverns ?? [], x, z,
      springCavePoolSurfaceAt(data.caves, x, z, lavaSurfaceAt(lava, x, z, sea, lines, seated ? sampler.heightAt(x, z) : undefined)))
  }
  const ground = { liquid, banks }
  if (sea === SEA_LEVEL) baseGroundCache.set(data, ground)
  return ground
}

const tallPlant = (kind: Species) => kind === 'araucaria' || kind === 'fern'
export const fireRadius = (kind: Species, scale: number) => scale * (tallPlant(kind) ? 3 : kind === 'cycad' ? 1.65 : 1)

export function firePlantStack(p: FireSite) {
  const id = 'fire:' + p.kind
  return plantStack(kindProfile(id), id, {
    x: p.x, y: p.y - .08 * p.scale, z: p.z, yaw: p.yaw, girth: p.scale, height: p.scale,
  })
}

const growsFire = ({ settings }: TerrainData): boolean => isFeaturePermitted(resolveBiomeContext({ settings }), 'flora:fire-flora')

/** `grottos`: the mushrooms the world was made with (Grottos.laid), so one a stroke has removed shifts nothing here. */
interface FireOptions { grottos?: readonly GrottoSite[]; unfiltered?: boolean }

const wide = (p: FireSite) => fireRadius(p.kind, p.scale)

/** The plants a Fire world was made with: nothing a player pours or digs takes one from this list. */
export const fireLaid = (now: HeightSampler, options: FireOptions = {}): FireSite[] => drain(fireLaidSteps(now, options))

/** `fireLaid`, a grove at a time (#866). */
export const fireLaidSteps = (now: HeightSampler, options: FireOptions = {}): Generator<SliceStep, FireSite[]> =>
  laidOnceSteps(now, `fire ${!!options.unfiltered} ${roundStands(options.grottos)}`, () => layFire(madeGround(now), options))

/** By the world: the plants no lava poured since has taken, and the list they were asked of. */
const dry = new WeakMap<TerrainData, { laid: readonly FireSite[]; left: FireSite[] }>()

/** `clearOfBanks` for the plants the world was made with, a few at a time, and once for its forest and the animals that live in it (#542). */
function* clearOfLava(data: TerrainData, laid: readonly FireSite[], ...lava: BankSources[]): Generator<SliceStep, FireSite[]> {
  const known = dry.get(data)
  if (known?.laid === laid) return known.left
  const left: FireSite[] = []
  for (let i = 0; i < laid.length; i += 32) {
    if (i) yield
    left.push(...clearOfBanks(laid.slice(i, i + 32), wide, FIRE_BANK_MARGIN, ...lava))
  }
  dry.set(data, { laid, left })
  return left
}

/** The plants of a Fire world, on its ground as it now is (madeGround.ts). Lava poured since takes what stands in its way. */
export function fireSites(sampler: HeightSampler, liquid: (x: number, z: number) => number, banks: BankSources,
  margin = bankMarginNow(), options: FireOptions = {}) {
  return drain(fireSiteSteps(sampler, liquid, banks, margin, options))
}

/** `fireSites`, a grove at a time (#866). */
export function* fireSiteSteps(now: HeightSampler, _liquid: (x: number, z: number) => number, banks: BankSources,
  margin: number, options: FireOptions = {}): Generator<SliceStep, FireSite[]> {
  if (!growsFire(now.data)) return []
  const laid = yield* fireLaidSteps(now, options), made = madeGround(now), planned = channels(now.data)
  // A player's wider bank hides plants only after everyone has planned the same forest.
  const sees = (left: FireSite[]) => margin > FIRE_BANK_MARGIN ? clearOfBanks(left, wide, margin, banks, planned) : left
  keepPlants(now.data, 'fire', laid, p => FIRE_BANK_MARGIN + wide(p))
  if (made === now) return sees(laid)
  const here = fireBaseGround(now), before = fireBaseGround(made)
  const left = yield* clearOfLava(now.data, laid, here.banks, planned)
  return sees(standing(now, 'fire', (x, z, world) => (world === now.data ? here : before).liquid(x, z), left, p => ({
    radius: FIRE_BANK_MARGIN + wide(p), up: tallPlant(p.kind) ? 0.85 : 0.86, dry: FIRE_SEA_CLEARANCE, road: ROAD_FLAT_HALF + wide(p) + Math.max(3, now.data.cell * 0.75),
  })))
}

/** Reservations are local to this layout. These plants never enter the physics forest. */
function* layFire(sampler: HeightSampler, options: FireOptions): Generator<SliceStep, FireSite[]> {
  // Consume the original seeded sequence before clearing the new portals.
  const actual = sampler.data
  const data = actual.firePlantingSites ? { ...actual, caverns: actual.firePlantingSites } : actual
  const sites: FireSite[] = []
  if (!growsFire(data)) return sites
  const { size, layout, lava } = data
  // Plan every player's Fire forest against Fire's own base sea level (SEA_LEVEL = 0) so early
  // and late joiners always get the same plants in the same places (#1247). Submerged trees are
  // then hidden visually and physically together against the live sea level.
  const base = fireBaseGround(sampler)
  const baseLiquid = base.liquid
  const baseBanks = base.banks
  const random = rng(subSeed(data.seed, 802))
  const occupied = structuralOccupancy(data)
  // The setback for roads and structures would leave the understory bare
  // if it were also applied between neighbouring plants.
  // Keep tall trunks well spaced while allowing 3 to 5 cycads and rosettes to pack tightly within 4 m
  // of every tall umbrella tree and palm trunk (#1700 Round 3).
  const tallCanopy = new SceneryOccupancy(size)
  const tallTrunks = new SceneryOccupancy(size)
  const underPlanted = new SceneryOccupancy(size)
  const trunkRadiusOf = (kind: Species, scale: number) =>
    kind === 'araucaria' ? 0.85 * scale : kind === 'fern' ? 0.80 * scale : kind === 'cycad' ? 0.90 * scale : 0.60 * scale
  function reserve(p: { x: number; z: number }, radius: number) {
    occupied.register({ x: p.x, z: p.z, radius, category: 'Fire clearance', clearance: 0 })
  }
  const arrival = materializationPointOf(sampler)
  reserve(arrival, 38)
  for (const base of data.spaceBases ?? []) {
    for (const d of spaceBaseDiscs(base)) reserve(d, d.r + 8)
    if (base.featured) reserve(base.featured, 38)
  }
  for (const cave of data.caves ?? []) reserve(cave, cave.clearRadius + 4)
  for (const cone of [layout.volcano, ...layout.cones]) reserve(cone, cone.calderaRadius + 12)
  // Include the planned river footprint as well as the active, draped strips.
  // A clipped ribbon can otherwise leave a tree in the channel at a lower sea level.
  for (const river of lava.rivers) if (river.source) reserve(river.source, river.source.radius + FIRE_BANK_MARGIN)
  for (const pool of lava.pools) reserve(pool, pool.radius + FIRE_BANK_MARGIN)
  if (lava.lake) reserve(lava.lake, lava.lake.radius + FIRE_BANK_MARGIN)
  const planned = channels(data)
  const normal = { x: 0, y: 1, z: 0 },
    hit = { distance: 0, dirX: 0, dirZ: 0, surface: 0 }
  function rooted(x: number, z: number, tall: boolean, radius: number) {
    const y = sampler.heightAt(x, z)
    if (!permitsRoot(sampler, x, z, y)) return null
    // Verify the actual trunk/cycad stem foot stays on drawn Fire soil so no root straddles an obsidian plate edge (#1396, #1700).
    const footR = tall ? 0.35 : 0.24
    if (
      !permitsRoot(sampler, x + footR, z) ||
      !permitsRoot(sampler, x - footR, z) ||
      !permitsRoot(sampler, x, z + footR) ||
      !permitsRoot(sampler, x, z - footR)
    ) return null
    if (!Number.isFinite(y) || y - baseLiquid(x, z) < FIRE_SEA_CLEARANCE || sampler.normalAt(x, z, normal).y < (tall ? 0.85 : 0.86))
      return null
    if (occupied.overlaps(x, z, radius, Math.max(3, data.cell * 0.75)) || nearCavern(data, x, z, 8 + radius))
      return null
    const reach = FIRE_BANK_MARGIN + radius
    if (bankAt(baseBanks, x, z, reach, hit) || bankAt(planned, x, z, reach, hit)) return null
    // Check the entire root neighbourhood against the base sea and inland surface.
    for (let i = 0; i < 8; i++) {
      const ax = x + reach * Math.cos((i * Math.PI) / 4),
        az = z + reach * Math.sin((i * Math.PI) / 4)
      if (sampler.heightAt(ax, az) - baseLiquid(ax, az) < 0.45) return null
    }
    return y
  }
  function plant(rawX: number, rawZ: number, kind: Species, tightUnderstory = false): boolean {
    const x = wrapCoord(rawX, size),
      z = wrapCoord(rawZ, size)
    const tall = tallPlant(kind)
    const scale = (tall ? 0.86 : tightUnderstory ? 0.66 : 0.68) + random() * (tightUnderstory ? 0.34 : 0.52)
    const radius = fireRadius(kind, scale)
    const trunkR = trunkRadiusOf(kind, scale)
    if (tall) {
      if (tallCanopy.overlaps(x, z, radius)) return false
      if (underPlanted.overlaps(x, z, trunkR)) return false
    } else {
      if (underPlanted.overlaps(x, z, trunkR)) return false
      // Allow understory cycads/rosettes right beneath umbrella and palm canopies without touching tall stems.
      if (tallTrunks.overlaps(x, z, trunkR + 0.25)) return false
    }
    const y = rooted(x, z, tall, radius)
    if (y === null) return false
    sites.push({ x, y, z, kind, scale, yaw: random() * Math.PI * 2 })
    if (tall) {
      tallCanopy.register({ x, z, radius, category: kind, clearance: 0 })
      tallTrunks.register({ x, z, radius: trunkR, category: kind, clearance: 0 })
    } else {
      underPlanted.register({ x, z, radius: trunkR, category: kind, clearance: 0 })
    }
    return true
  }
  /** Soil-hollow interior score (0..1): denser in deep soil cores, thinning naturally toward rocky edges. */
  const soilCore = (x: number, z: number) => {
    let ok = 0
    for (const [dx, dz] of [[5, 0], [-5, 0], [0, 5], [0, -5]] as const) {
      if (permitsRoot(sampler, wrapCoord(x + dx, size), wrapCoord(z + dz, size))) ok++
    }
    return ok / 4
  }
  // Dense Cretaceous grove pockets with >= 8 m drivable open lanes between groves (#1700 Round 3):
  // ridge hollows and canyon levels receive full 1.0x grove density; glass plains thin to ~0.2x realized density.
  const groveCenters: { x: number; z: number }[] = []
  const sentinelIndices = new Set<number>()
  const minGroveGap = 17
  const reach = Math.min(size * 0.48, layout.islandRadius * 1.25)
  const candidates = Math.min(3400, Math.max(1200, Math.round(reach * 3.8)))
  for (let i = 0; i < candidates; i++) {
    if (i % 3 === 0) yield
    const a = random() * Math.PI * 2,
      r = reach * Math.sqrt(random())
    const cx = wrapCoord(i === 0 ? arrival.x + 28 : Math.cos(a) * r, size),
      cz = wrapCoord(i === 0 ? arrival.z + 18 : Math.sin(a) * r, size)
    // Region gate: full grove density in ridge hollows and canyon levels; cube plains density
    // to offset flat-terrain survival bias so realized glass-plains flora stays near ~1/5 of ridge/canyon.
    const regionGain = fireRegionGroveDensity(data, cx, cz)
    if (random() > regionGain * regionGain * regionGain) continue
    // Enforce >= 8 m drivable volcanic lanes between grove pockets (pocket crown radius ~7 m -> center gap >= 22 m).
    let tooClose = false
    for (let g = 0; g < groveCenters.length; g++) {
      const dx = Math.abs(cx - groveCenters[g].x), dz = Math.abs(cz - groveCenters[g].z)
      const wx = Math.min(dx, size - dx), wz = Math.min(dz, size - dz)
      if (wx * wx + wz * wz < minGroveGap * minGroveGap) { tooClose = true; break }
    }
    if (tooClose) continue
    const core = soilCore(cx, cz)
    const cy = sampler.heightAt(cx, cz)
    const edgeElevation = cy < 14 || cy > 24
    const loneSentinel = i > 0 && random() < (edgeElevation ? 0.30 : 0.09)
    if (!loneSentinel && core < 0.25 && !permitsRoot(sampler, cx, cz) && random() > 0.35) continue
    const beforePocket = sites.length
    // Pack 4 to 7 tall canopy anchors + palms tightly inside a compact 7.5..9 m pocket core,
    // leaving sparse coastal-fringe and high-ridge trees (including occasional cycads) as lone sentinels (#1700 Round 3).
    if (loneSentinel) {
      const sr = random()
      const kind: Species = sr < 0.44 ? 'araucaria' : sr < 0.76 ? 'fern' : 'cycad'
      for (let t = 0; t < 4; t++) {
        const px = cx + (t === 0 ? 0 : (random() - 0.5) * 6)
        const pz = cz + (t === 0 ? 0 : (random() - 0.5) * 6)
        if (plant(px, pz, kind)) { sentinelIndices.add(sites.length - 1); break }
      }
    } else {
      const baseTries = core >= 0.75 ? 14 : core >= 0.5 ? 10 : 6
      const canopyTries = regionGain < 0.55 ? 2 : baseTries
      for (let j = 0; j < canopyTries; j++) {
        const th = random() * Math.PI * 2
        const rad = Math.pow(random(), 1.2) * (core >= 0.75 ? 8.2 : 7.0)
        const px = cx + Math.cos(th) * rad
        const pz = cz + Math.sin(th) * rad
        const roll = random()
        const kind: Species = roll < 0.44 ? 'araucaria' : roll < 0.78 ? 'fern' : roll < 0.90 ? 'cycad' : 'rosette'
        plant(px, pz, kind)
      }
    }
    if (sites.length > beforePocket) groveCenters.push({ x: cx, z: cz })
  }
  // Follow both lava banks out of the caldera, gathering palms, ferns, and bioluminescent rosettes in bank pockets.
  for (const river of lava.rivers) {
    yield
    const points = river.points
    for (let i = 0; i < points.length - 1; i += Math.max(1, Math.floor(points.length / 120))) {
      const p = points[i],
        q = points[i + 1]
      const regionGain = fireRegionGroveDensity(data, p.x, p.z)
      if (random() > Math.max(0.35, regionGain)) continue
      const theta = Math.atan2(q.z - p.z, q.x - p.x)
      for (const side of [-1, 1]) {
        for (const extra of [1.8, 3.2, 5.0]) {
          const off = side * (river.width * 0.5 + FIRE_BANK_MARGIN + extra + random() * 0.9)
          const x = p.x - off * Math.sin(theta),
            z = p.z + off * Math.cos(theta)
          const nearKind: Species = extra >= 4.5 ? 'fern' : random() < 0.6 ? 'rosette' : 'cycad'
          plant(x, z, nearKind, true)
          plant(x + 3.4 * Math.cos(theta), z + 3.4 * Math.sin(theta), extra >= 4.5 ? 'fern' : random() < 0.6 ? 'cycad' : 'fern', true)
        }
      }
    }
  }
  // Also check soil pockets right along lava pool and lake rims so lava-fed hollows host palms and rosettes.
  for (const pool of [...lava.pools, ...(lava.lake ? [lava.lake] : [])]) {
    yield
    const regionGain = fireRegionGroveDensity(data, pool.x, pool.z)
    if (random() > Math.max(0.35, regionGain)) continue
    for (let k = 0; k < 36; k++) {
      const a = (k / 36) * Math.PI * 2 + random() * 0.18
      const band = k % 3
      const r = pool.radius + FIRE_BANK_MARGIN + (band === 0 ? 1.2 : band === 1 ? 2.8 : 4.8) + random() * 1.0
      const kind: Species = band === 2 ? 'fern' : band === 0 ? 'rosette' : 'cycad'
      plant(pool.x + Math.cos(a) * r, pool.z + Math.sin(a) * r, kind, true)
    }
  }
  // Dense layered understory hugged directly within 4 m of every tall umbrella tree and volcanic palm trunk:
  // pack 4 to 5 overlapping cycads plus 1 to 2 glowing rosettes around each trunk for >= 60% grove floor coverage (#1700 Round 3).
  for (let i = 0, n = sites.length; i < n; i++) {
    if (i % 32 === 0) yield
    const p = sites[i]
    if (p.kind !== 'araucaria' && p.kind !== 'fern') continue
    if (sentinelIndices.has(i)) continue
    const rg = fireRegionGroveDensity(data, p.x, p.z)
    const wantCycads = rg < 0.55 ? 1 : 4 + (random() < 0.55 ? 1 : 0)
    const baseYaw = p.yaw + random() * Math.PI * 2
    for (let k = 0; k < wantCycads; k++) {
      const sector = baseYaw + (k * Math.PI * 2) / wantCycads + (random() - 0.5) * 0.45
      for (let retry = 0; retry < 3; retry++) {
        const r = 1.65 + random() * 2.15 // strictly 1.65..3.80 m (< 4 m from trunk)
        const ang = sector + retry * 0.34
        if (plant(p.x + r * Math.cos(ang), p.z + r * Math.sin(ang), 'cycad', true)) break
      }
    }
    // 1 to 2 bioluminescent rosettes tucked right beside the trunk & cycads for rich dusk/night turquoise accents.
    const wantRosettes = rg < 0.55 ? (random() < 0.3 ? 1 : 0) : random() < 0.72 ? 2 : 1
    for (let k = 0; k < wantRosettes; k++) {
      const a = baseYaw + (k + 0.5) * Math.PI + (random() - 0.5) * 0.7
      for (let retry = 0; retry < 2; retry++) {
        const r = 1.55 + random() * 2.25 // strictly 1.55..3.80 m (< 4 m from trunk)
        if (plant(p.x + r * Math.cos(a + retry * 0.4), p.z + r * Math.sin(a + retry * 0.4), 'rosette', true)) break
      }
    }
  }
  // Last, and never inside plant(): a plant refused there would move every one after it (#1095).
  const clear = clearOfPlates(data, sites, p => fireFootprint(p).reach)
    .filter(p => !nearCavern(actual, p.x, p.z, 8 + fireRadius(p.kind, p.scale)))
  const paths = singerClearings(data)
  function besidePaths(p: FireSite) {
    const { reach } = fireFootprint(p)
    return paths.every(c => (p.x-c.x)**2 + (p.z-c.z)**2 >= (c.radius+reach)**2)
  }
  const wild = paths.length ? clear.filter(besidePaths) : clear
  if (options.unfiltered) return wild

  const space = new PlantSpace(size)
  reserveMushrooms(space, options.grottos ?? [], data.seed)
  const stems = stemSpacing(wild, size, p => trunkRadiusOf(p.kind, p.scale), trunkRadiusOf('cycad', .68 + .52))
  const slide: Slide<FireSite> = {
    accepted: stems.accepted,
    moved(site, x, z) {
      if (stems.overlaps(site, x, z)) return null
      const y = rooted(x, z, tallPlant(site.kind), fireRadius(site.kind, site.scale))
      if (y === null || nearCavern(actual, x, z, 8 + fireRadius(site.kind, site.scale))) return null
      const next = { ...site, x, y, z }
      if (!besidePaths(next) || !clearOfPlates(data, [next], p => fireFootprint(p).reach).length) return null
      return next
    },
  }
  return yield* seatSteps(wild, landKinds.fire, p => p.kind, firePlantStack, space, slide)
}
