import type { GrottoSite } from '../Grottos'
/** The native plants of Fire's obsidian country as drawn (issues #864, #1093): five shapes, three levels of detail each, all instanced. */
import * as T from 'three/webgpu'
import { nearestImage } from '../../../../shared/wrap'
import { obsidianFloraBudget, obsidianFloraDensity, obsidianFloraReach } from '../../../../shared/obsidianFloraParams'
import { drain, orTakenBack, type SliceStep } from '../../../core/sliced'
import { plantsLeaveBareSteps } from '../../creatures/volcanicFauna/leaveBare'
import { shadowQuality } from '../../sky/skyParams'
import { terminatorLive } from '../../sky/terminator'
import { seaLevel } from '../../seaLevel'
import { prevailingWindHeading, prevailingWindStrength } from '../../weather/wind'
import { fireBaseGround, fireLaidSteps, fireRadius } from '../fireFlora/layout'
import { fireFootprint } from '../fireFlora/plantFootprints'
import { SEA_LEVEL } from '../generate'
import { lavaSurfaceAt } from '../lava'
import { bankMarginNow, clearOfBanks, type BankSources } from '../lavaBanks'
import { laidOnceSteps, madeGround, roundStands, standing } from '../madeGround'
import { LOOK_OBSIDIAN } from '../regionalGeology'
import { ROAD_FLAT_HALF } from '../roadConstants'
import type { HeightSampler } from '../sampler'
import { growPlant, type Tier } from './plants'
import { emberSprouts } from './sprouts'
import { LAVA_CLEAR, SHORE_CLEAR, OBSIDIAN_KINDS, obsidianPlantSiteSteps, type ObsidianKind, type ObsidianSite } from './sites'
import { outerDistanceFade } from '../mireFlora/reach'
import { obsidianSurface } from './surface'

/**
 * Every batch holds the same number of plants. Three writes that number into the vertex shader, so
 * one size means one pipeline for all fifteen, and the hidden warm-up draws prepare them all.
 */
const CAPACITY = 512
/** How far each kind is drawn, and where its near and middle shapes end, as shares of the draw distance. */
const RANGE: Record<ObsidianKind, { reach: number; near: number; middle: number }> = {
  spire: { reach: 1.5, near: 0.14, middle: 0.6 },
  globe: { reach: 1, near: 0.12, middle: 0.4 },
  reed: { reach: 1.05, near: 0.11, middle: 0.36 },
  fern: { reach: 0.75, near: 0.08, middle: 0.24 },
  moss: { reach: 0.8, near: 0.08, middle: 0.22 },
}
/** These cast the sun's shadow, in their near and middle shapes. Ferns and moss lie too low to need one. */
const CASTS: Record<ObsidianKind, boolean> = { spire: true, globe: true, reed: true, fern: false, moss: false }
const CELL = 32
/** The nearby list is made again each time the camera has moved this far, and when the world gets more or fewer plants. */
const RELIST = 4

interface Item { site: ObsidianSite; matrix: T.Matrix4; tint: T.Color; kind: number; far: number }
interface Near { item: Item; x: number; z: number; d: number }

const smooth = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t) }

/** A plant's own shade: richer earthy tonal variation across individuals while preserving the globe heart threshold. */
function shade(site: ObsidianSite, onFire: boolean): T.Color {
  // Fire's < 10 cm mossy-olive micro-tufts blend cleanly into #1699 mossy soil streaks (#1700 Round 3).
  if (onFire && site.kind === 'moss') return new T.Color(0.84 + 0.18 * site.tint, 0.90 + 0.18 * site.tint, 0.80 + 0.14 * site.tint)
  const light = onFire ? 0.72 + 0.42 * site.tint : 0.84 + 0.32 * site.tint
  const warm = ((site.tint * 7.31) % 1 - 0.5) * 0.22
  return onFire
    ? new T.Color(light * (1 + warm), light * (1.02 + warm * 0.2), light * (0.94 - warm))
    : new T.Color(light * (1 + warm), light, light * (1 - warm))
}

/**
 * Turn, lean and stretch, at the plant's own place. Moss lies on its slope and a fern leans with it. The
 * rest stand up, with their feet cut to the slope, so neither side of a skirt or a sheath is off the ground.
 */
function pose(site: ObsidianSite, sampler: HeightSampler): T.Matrix4 {
  const up = new T.Vector3(0, 1, 0), slope = sampler.normalAt(site.x, site.z, new T.Vector3())
  const share = site.kind === 'moss' ? 1 : site.kind === 'fern' ? 0.6 : site.kind === 'reed' ? 0.1 : 0.25
  const tiltX = -slope.x / slope.y, tiltZ = -slope.z / slope.y
  slope.lerp(up, 1 - share)
  slope.x += site.leanX; slope.z += site.leanZ
  const turn = new T.Quaternion().setFromUnitVectors(up, slope.normalize())
    .multiply(new T.Quaternion().setFromAxisAngle(up, site.yaw))
  const at = new T.Vector3(site.x, site.y - 0.05 * site.scale, site.z)
  if (!CASTS[site.kind]) return new T.Matrix4().compose(at, turn, new T.Vector3(site.scale, site.scale * site.tall, site.scale))
  const c = Math.cos(site.yaw) * site.scale, s = Math.sin(site.yaw) * site.scale
  return new T.Matrix4().makeBasis(
    new T.Vector3(c, c * tiltX - s * tiltZ, -s), slope.multiplyScalar(site.scale * site.tall), new T.Vector3(s, s * tiltX + c * tiltZ, c),
  ).setPosition(at)
}

/** Fire's liquid and its banks as they now are. */
export interface FireGround {
  liquid: (x: number, z: number) => number
  banks: BankSources
  /**
   * The very ground and lava level the animals were planned on when the world was made: they live there still, whatever a player
   * has shaped since (creatures/home.ts). Without it the herd's walk is not known, and is not kept bare.
   */
  animals?: { clear: (x: number, z: number, radius: number) => boolean; sea: number }
}

export type WarmGrove = { precompileMeshes(camera: T.Camera): Iterable<T.Mesh> }
type GroveWorld = [scene: T.Scene, sampler: HeightSampler, grottos: readonly GrottoSite[], ground?: FireGround, stage?: (grove: WarmGrove) => void]

export const createObsidianGrove = (...world: GroveWorld) => drain(obsidianGroveSteps(...world))

/**
 * Every plant of the world, on its ground as it now is (madeGround.ts). They were laid out on the ground the world was made
 * with, so a player's brush moves the plants it reaches and no others.
 */
function* plantedSteps(sampler: HeightSampler, grottos: readonly GrottoSite[], ground: FireGround | undefined): Generator<SliceStep, ObsidianSite[]> {
  const made = madeGround(sampler), world = made.data, onFire = Math.round(world.settings.look) !== LOOK_OBSIDIAN
  const animals = onFire ? ground?.animals : undefined
  const laid = yield* laidOnceSteps(sampler, `obsidian ${roundStands(grottos)} ${!!ground} ${animals?.sea}`, function* () {
    // Fire's own trees, ferns and cycads were there first. The old glass world has none.
    // They are planned as every client plans them: the bank a player keeps bare on their own screen moves nothing (#1093).
    const forest = ground ? yield* fireLaidSteps(sampler, { grottos }) : []
    const herd = animals ? yield* plantsLeaveBareSteps(world, made, animals.sea, animals.clear, forest.map(fireFootprint)) : []
    return yield* obsidianPlantSiteSteps(world, made, grottos,
      forest.map(p => ({ x: p.x, z: p.z, radius: fireRadius(p.kind, p.scale) })),
      ground && onFire ? emberSprouts(made, made === sampler ? ground.banks : fireBaseGround(made).banks) : undefined, herd)
  })
  yield
  const bare = Math.max(LAVA_CLEAR, bankMarginNow())
  const sites = ground && (made !== sampler || bare > LAVA_CLEAR) ? clearOfBanks(laid, p => p.radius, bare, ground.banks) : laid
  const water = (x: number, z: number, now: typeof world) => ground ? fireBaseGround({ data: now }).liquid(x, z) : lavaSurfaceAt(now.lava, x, z, SEA_LEVEL)
  return standing(sampler, 'obsidian', water, sites, p => ({
    radius: p.radius, up: p.kind === 'fern' || p.kind === 'moss' ? 0.82 : 0.87, dry: SHORE_CLEAR, road: ROAD_FLAT_HALF + p.radius,
  }))
}

/** Where they all stand, with nothing drawn. */
export const obsidianSites = (...of: Parameters<typeof plantedSteps>): ObsidianSite[] => drain(plantedSteps(...of))

/** `createObsidianGrove`, a clump of plants, a shape or a few matrices at a time (#866). Closed early, it leaves nothing behind. */
export const obsidianGroveSteps = (...world: GroveWorld) => orTakenBack(made => build(made, ...world))

function* build(made: { drop: () => void }, ...[scene, sampler, grottos, ground, stage]: GroveWorld) {
  const onFire = Math.round(sampler.data.settings.look) !== LOOK_OBSIDIAN
  const size = sampler.data.size, half = size / 2
  const skin = obsidianSurface(size, onFire)
  const group = new T.Group()
  group.name = 'obsidian-flora'
  scene.add(group)
  const meshes: T.InstancedMesh[] = [], shapes: T.BufferGeometry[] = []
  const dispose = () => {
    group.removeFromParent()
    for (const mesh of meshes) mesh.dispose()
    for (const shape of shapes) shape.dispose()
    skin.material.dispose()
  }
  made.drop = dispose

  const batch = (geometry: T.BufferGeometry, name: string) => {
    const mesh = new T.InstancedMesh(geometry, skin.material, CAPACITY)
    mesh.name = name
    mesh.instanceMatrix.setUsage(T.StreamDrawUsage)
    mesh.setColorAt(0, new T.Color(1, 1, 1))
    mesh.instanceColor!.setUsage(T.StreamDrawUsage)
    mesh.frustumCulled = false
    mesh.receiveShadow = true
    mesh.count = 0
    mesh.visible = false
    group.add(mesh)
    meshes.push(mesh)
    return { mesh, cost: geometry.index!.count / 3, held: [] as (Near | undefined)[], count: 0, dirty: false }
  }
  // The distant moss supplies the actual vertex layout for both warm meshes.
  // Submit these before planning sites, then reuse the geometry in the grove.
  const moss = growPlant('moss', 2, onFire)
  shapes.push(moss)
  const forward = new T.Vector3(), matrix = new T.Matrix4(), scale = new T.Matrix4()
  // One of the two casts a shadow, so the shadow's own pipeline is ready before play as well.
  const warm = [true, false].map(casts => {
    const { mesh } = batch(moss, 'Obsidian flora warm-up')
    mesh.castShadow = casts
    return mesh
  })
  function* precompileMeshes(camera: T.Camera): Iterable<T.Mesh> {
    camera.getWorldDirection(forward).multiplyScalar(4).add(camera.position)
    for (const mesh of warm) {
      mesh.setMatrixAt(0, matrix.makeScale(0.001, 0.001, 0.001).setPosition(forward))
      mesh.instanceMatrix.needsUpdate = true
      mesh.count = 1
      yield mesh
    }
  }
  stage?.({ precompileMeshes })
  yield

  let sites = yield* plantedSteps(sampler, grottos, ground)
  if (!sites.length) { dispose(); return null }
  yield
  const batches: ReturnType<typeof batch>[][] = []
  for (const kind of OBSIDIAN_KINDS) {
    const tiers: ReturnType<typeof batch>[] = []
    for (const tier of [0, 1, 2] as Tier[]) {
      yield
      const shape = kind === 'moss' && tier === 2 ? moss : growPlant(kind, tier, onFire)
      if (shape !== moss) shapes.push(shape)
      tiers.push(batch(shape, `Obsidian ${kind} ${['near', 'middle', 'far'][tier]}`))
    }
    batches.push(tiers)
  }
  const all = batches.flat()

  const across = Math.max(1, Math.floor(size / CELL)), cell = size / across
  const wrapCell = (i: number) => ((i % across) + across) % across
  /** The plants by the part of the world they stand in, each turned to its ground. */
  function* stand(sampler: HeightSampler, sites: readonly ObsidianSite[]): Generator<SliceStep, Item[][]> {
    const cells: Item[][] = Array.from({ length: across * across }, () => [])
    for (const [i, site] of sites.entries()) {
      if (i % 64 === 0) yield
      cells[wrapCell(Math.floor((site.z + half) / cell)) * across + wrapCell(Math.floor((site.x + half) / cell))].push({
        site, matrix: pose(site, sampler), tint: shade(site, onFire), kind: OBSIDIAN_KINDS.indexOf(site.kind), far: RANGE[site.kind].reach,
      })
    }
    return cells
  }
  let cells = yield* stand(sampler, sites)

  const near: Near[] = []
  const listed = { x: NaN, z: NaN, reach: -1, share: -1 }
  const relist = (eye: T.Vector3, reach: number, share: number) => {
    listed.x = eye.x; listed.z = eye.z; listed.reach = reach; listed.share = share
    near.length = 0
    const furthest = reach * 1.5 + RELIST, span = Math.ceil(furthest / cell), whole = span * 2 + 1 >= across
    const cx = whole ? 0 : Math.floor((eye.x + half) / cell) - span, cz = whole ? 0 : Math.floor((eye.z + half) / cell) - span
    const n = whole ? across : span * 2 + 1
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      for (const item of cells[wrapCell(cz + j) * across + wrapCell(cx + i)]) {
        if (item.site.turn >= share) continue
        const x = nearestImage(item.site.x, eye.x, size), z = nearestImage(item.site.z, eye.z, size)
        const d = Math.sqrt((x - eye.x) ** 2 + (z - eye.z) ** 2)
        if (d < reach * item.far + RELIST) near.push({ item, x, z, d })
      }
    }
    near.sort((a, b) => a.d - b.d)
  }

  return {
    get sites() { return sites }, skin, group,
    /** The same plants on ground a player has shaped (#542). Those drawn stay as they are until every one has its new place. */
    *reseatSteps(sampler: HeightSampler, grottos: readonly GrottoSite[], ground?: FireGround): Generator<SliceStep, void> {
      const next = yield* plantedSteps(sampler, grottos, ground), placed = yield* stand(sampler, next)
      sites = next
      cells = placed
      listed.reach = -1
    },
    /** Triangles and draws of the last update, and how many of those draws each shadow cascade repeats. */
    stats() {
      let triangles = 0, draws = 0, shadows = 0
      for (const b of all) if (b.count) { triangles += b.count * b.cost; draws++; if (b.mesh.castShadow) shadows++ }
      return { triangles, draws, shadows }
    },
    precompileMeshes,
    update(dt: number, camera: T.PerspectiveCamera) {
      // A paused game passes no time: the wind and the light hold exactly where they were.
      if (dt > 0) {
        const heading = prevailingWindHeading(), strength = prevailingWindStrength()
        skin.windDir.value.set(Math.cos(heading), Math.sin(heading))
        skin.windBend.value = 0.3 + 1.1 * strength
        skin.windPhase.value = (skin.windPhase.value + dt * (0.8 + 0.9 * strength)) % (Math.PI * 2)
        skin.night.value = 1 - smooth(-0.08, 0.16, terminatorLive.sun[1])
      }
      const eye = camera.position, reach = obsidianFloraReach.value, share = obsidianFloraDensity.value, sea = seaLevel()
      if (reach !== listed.reach || share !== listed.share || !((eye.x - listed.x) ** 2 + (eye.z - listed.z) ** 2 < RELIST * RELIST)) relist(eye, reach, share)

      // Leave out what lies outside the view, judged on the level so the planet's curve cannot hide a
      // plant that is in it. Looking well up or down, nothing is left out.
      camera.getWorldDirection(forward)
      const level = Math.sqrt(forward.x * forward.x + forward.z * forward.z), cull = level > 0.93 && camera.isPerspectiveCamera
      const fx = forward.x / (level || 1), fz = forward.z / (level || 1)
      const tall = Math.tan(camera.fov * Math.PI / 360) / (camera.zoom || 1)
      const wide = cull ? 1.25 * tall * Math.sqrt(1 + camera.aspect * camera.aspect) : 0

      const shaded = shadowQuality.value > 0
      batches.forEach((tiers, kind) => tiers.forEach((b, tier) => { b.mesh.castShadow = shaded && tier < 2 && CASTS[OBSIDIAN_KINDS[kind]] }))
      for (const b of all) b.count = 0
      let left = obsidianFloraBudget.value
      for (const plant of near) {
        const { item } = plant, dx = plant.x - eye.x, dz = plant.z - eye.z
        if (cull) {
          const ahead = dx * fx + dz * fz, side = Math.abs(dx * fz - dz * fx)
          // A plant just out of view may still lay its shadow across it.
          const more = shaded && CASTS[item.site.kind] ? 4 : 0
          if (ahead < -5 - more || side > Math.max(0, ahead) * wide + 7 + more) continue
        }
        // A sea raised over a plant hides it.
        if (item.site.y < sea) continue
        const flat = Math.sqrt(dx * dx + dz * dz), dy = item.site.y - eye.y, d = Math.sqrt(flat * flat + dy * dy)
        const last = reach * item.far
        if (d >= last) continue
        const range = RANGE[item.site.kind], tiers = batches[item.kind]
        let tier = d < reach * range.near ? 0 : d < reach * range.middle ? 1 : 2
        // Near plants choose first. Keep a third of the budget for the shapes further off.
        while (tier < 2 && left - tiers[tier].cost < obsidianFloraBudget.value * (tier ? 0.2 : 0.34)) tier++
        const b = tiers[tier]
        if (left < b.cost) break
        if (b.count >= CAPACITY) continue
        left -= b.cost
        // The outer edge grows in smoothly over the outer ~22% of reach instead of popping in (#2108).
        const grown = outerDistanceFade(d, last), slot = b.count++
        if (b.held[slot] === plant && grown >= 1) continue
        b.held[slot] = grown >= 1 ? plant : undefined
        matrix.copy(item.matrix)
        if (grown < 1) matrix.multiply(scale.makeScale(grown, grown, grown))
        matrix.elements[12] = plant.x; matrix.elements[14] = plant.z
        b.mesh.setMatrixAt(slot, matrix)
        b.mesh.setColorAt(slot, item.tint)
        b.dirty = true
      }
      for (const b of all) {
        b.mesh.count = b.count
        b.mesh.visible = b.count > 0
        if (b.dirty) { b.mesh.instanceMatrix.needsUpdate = true; b.mesh.instanceColor!.needsUpdate = true; b.dirty = false }
      }
    },
    dispose,
  }
}
