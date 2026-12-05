import { scenerySpringPhysics } from '../../../shared/previewParams'
import { applyContact, vehicleContact, newLean, recover, type Lean } from './sceneryContact'
import { forestOccupancy } from './forest'
import { structuralOccupancy, SceneryOccupancy, type Footprint } from './sceneryOccupancy'
import { SceneryCatalog } from './sceneryCatalog'
/**
 * Mushroom grottos on land (#37; the owner, 3 December 2026: keep the procedural mushroom
 * designs for above-ground grottos, strictly on land).
 *
 * A grotto is a find, not ground cover: a handful of seeded stands a world, each a dozen or
 * so large mushrooms on flat dry ground away from the roads and the landmark. By day they
 * are matte, earthy forms; after dark their gills breathe light (`fungalGlow`, the light the
 * sea mushrooms had), each cap on its own clock.
 *
 * Off by default: `world.grottos` 0 builds nothing at all, so the game is exactly as it was.
 * 1 to 3 are three treatments for the owner to choose from:
 *
 *   1 Elder grove   one towering umbrella cap with its family round it.
 *   2 Fairy ring    slender bell caps standing in a ring with a clear middle.
 *   3 Table stand   broad low table caps, tiered, a place to drive under.
 *
 * Drawing: each mushroom in one of four levels of detail, picked by its distance from the
 * camera for its size (see LOD_REACH); an instanced mesh for each shape and level a grotto
 * uses, hidden beyond the draw distance, all with the one opaque material and no extra pass.
 * They cast no shadow (see `rebuild`); a stalk meets the ground with a buried skirt, darker
 * toward its foot. Nothing here is transparent, so there is nothing to register with the
 * water's draw order. The big stems have a capsule each to drive into; the young are driven through.
 */
import { worldGrottos } from '../../../shared/previewParams'
import * as THREE from 'three/webgpu'
import {
  abs, atan, attribute, float, instanceIndex, max, mix, mx_noise_float, normalWorld, positionGeometry, positionLocal, renderGroup, sin, smoothstep,
  time, uniform, vec3,
} from 'three/tsl'
import { defineParam } from '../../../shared/params'
import { nearestImage } from '../../../shared/wrap'
import type { System } from '../../core/Game'
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, groups } from '../../core/physics'
import { qualityLevel } from '../../core/quality'
import { retire } from '../../core/retire'
import { applyCurve, markStaticCurveTree, overHorizon } from '../curve'
import { seaLevel, seaSettled } from '../seaLevel'
import { solidGeometry } from './BenthicReef'
import { nightVisNode } from './bioGlow'
import type { TerrainData } from './generate'
import { GROTTO_BUILD, GROTTO_HEIGHT, GROTTO_LODS, GROTTO_VARIANTS, buildGrottoShroom } from './grottoShapes'
import { hash2 } from './noise'
import type { HeightSampler } from './sampler'

const W = { group: 'World', scope: 'world' as const }
export { worldGrottos }
export const worldGrottoSeed = defineParam({ ...W, id: 'world.grottoSeed', label: 'Grotto seed (0 is the world\'s own)', default: 0, min: 0, max: 999, step: 1 })
/** 0 two grottos a world, 1 about twelve. */
export const worldGrottoDensity = defineParam({ ...W, id: 'world.grottoDensity', label: 'Grottos a world (0 two, 1 about twelve)', default: 0.5, min: 0, max: 1, step: 0.05 })

/** How bright the gills, rims and freckles are after dark. A uniform: changing it builds nothing. */
export const grottoGlow = defineParam({ id: 'grotto.glow', label: 'Grotto glow after dark', group: 'World', scope: 'client', default: 1, min: 0, max: 3, step: 0.05 })

/** A mushroom at or above this scale (4.2 m tall) has a stem a vehicle runs into. */
const SOLID_SCALE = 1.4
/** Share of a grotto's young mushrooms drawn at each graphics level; the solid ones are always drawn. */
const QUALITY_SHARE = [0, 0.35, 0.6, 0.8, 1, 1] as const
/** Gills round a cap. A whole number, so the seam closes. */
const GILLS = 72
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any
const fall = (lo: number, hi: number, x: N): N => float(1).sub(smoothstep(lo, hi, x))

/** Metres a grotto's middle keeps from each thing that has its own ground. */
export const GROTTO_CLEAR = { architectures: 110, arches: 70, caves: 70, spawns: 70, routeAnchors: 50, monument: 90, road: 16 } as const

export interface GrottoPlant { x: number; y: number; z: number; scale: number; yaw: number; variant: number; tone: number }
export interface GrottoSite { x: number; z: number; plants: GrottoPlant[] }

const unit = (h: number, shift: number): number => ((h >>> shift) & 1023) / 1023

/**
 * Where a world's grottos stand. Deterministic for a world, seed, treatment and density.
 * `liquidTop(x, z)` is the liquid's surface there (the sea where there is no lake or river)
 * and `wet(x, z)` whether liquid lies there: no mushroom is planted in liquid or within
 * 1.2 m above its line.
 */
export function buildGrottoLayout(
  data: TerrainData, heightAt: (x: number, z: number) => number, slopeAt: (x: number, z: number) => number,
  liquidTop: (x: number, z: number) => number, wet: (x: number, z: number) => boolean,
  treatment: number, seed: number, density: number,
): GrottoSite[] {
  const sites: GrottoSite[] = []
  if (!(treatment >= 1)) return sites
  const structures = structuralOccupancy(data)
  const trees = forestOccupancy(data)
  const want = Math.round(2 + 10 * Math.max(0, Math.min(1, density)))
  const base = (data.seed * 131 + 977 + Math.round(seed) * 7919) | 0
  const half = data.size / 2
  const wrap = (d: number): number => d - data.size * Math.round(d / data.size)
  const dry = (x: number, z: number, y: number): boolean => !wet(x, z) && y > liquidTop(x, z) + 1.2
  const roadAt = (x: number, z: number): number => {
    const ix = Math.max(0, Math.min(data.resolution - 1, Math.round((x + half) / data.cell)))
    const iz = Math.max(0, Math.min(data.resolution - 1, Math.round((z + half) / data.cell)))
    return data.roadDist[iz * data.resolution + ix]
  }
  for (let k = 0; k < 900 && sites.length < want; k++) {
    const h = hash2(k, 61, base), g = hash2(k, 67, base)
    const x = (unit(h, 0) - 0.5) * data.size * 0.96, z = (unit(h, 11) - 0.5) * data.size * 0.96
    const y = heightAt(x, z)
    // Flat dry ground with room round it, off the roads, clear of the landmark and of the last grotto.
    if (!dry(x, z, y) || slopeAt(x, z) > 0.1 || roadAt(x, z) < 16) continue
    let open = true
    for (let i = 0; i < 8 && open; i++) {
      const a = i / 8 * Math.PI * 2, qx = x + Math.cos(a) * 9, qz = z + Math.sin(a) * 9
      open = dry(qx, qz, heightAt(qx, qz)) && Math.abs(heightAt(qx, qz) - y) < 1.6
        // and a little further out, where the grown ones of a grove stand.
        && dry(x + Math.cos(a) * 12, z + Math.sin(a) * 12, heightAt(x + Math.cos(a) * 12, z + Math.sin(a) * 12))
    }
    if (!open) continue
    const m = data.monument
    if (m && Math.hypot(wrap(x - m.x), wrap(z - m.z)) < 90) continue
    // Clear of everything built or grown that has its own ground: ramps and monoliths, arches,
    // spring caves, and the pads players arrive on.
    const near = (list: readonly { x: number; z: number }[] | undefined, by: number): boolean =>
      !!list?.some(o => Math.hypot(wrap(x - o.x), wrap(z - o.z)) < by)
    if (near(data.architectures, GROTTO_CLEAR.architectures) || near(data.arches, GROTTO_CLEAR.arches) || near(data.caves, GROTTO_CLEAR.caves)
      || near(data.layout.spawns, GROTTO_CLEAR.spawns) || near(data.layout.routeAnchors, GROTTO_CLEAR.routeAnchors)) continue
    if (sites.some(s => Math.hypot(wrap(x - s.x), wrap(z - s.z)) < 140)) continue
    const plants: GrottoPlant[] = []
    const put = (px: number, pz: number, scale: number, n: number): void => {
      const py = heightAt(px, pz)
      if (!dry(px, pz, py)) return
      const radius = SceneryCatalog.mushroom.radius * scale
      if (trees.overlaps(px, pz, radius, SceneryCatalog.mushroom.clearance) || structures.overlaps(px, pz, radius)) return
      // Clear of its neighbours by the sum of their stems and a little, so no two grow through each other.
      if (plants.some(p => Math.hypot(p.x - px, p.z - pz) < 0.5 * (p.scale + scale) + 0.4)) return
      const hh = hash2(n, k + 3, g)
      plants.push({ x: px, y: py, z: pz, scale, yaw: unit(hh, 0) * Math.PI * 2, variant: (hh >>> 12) % GROTTO_VARIANTS, tone: unit(hh, 20) })
    }
    const r = (n: number, shift = 0): number => unit(hash2(n, k + 7, g), shift)
    if (treatment === 1) {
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
    } else if (treatment === 2) {
      // A ring five to eight metres across, evenly spaced with a little wander, nothing in the middle.
      const radius = 5 + 3 * r(0), count = 9 + Math.round(4 * r(1)), turn = r(2) * Math.PI * 2
      for (let i = 0; i < count; i++) {
        const a = turn + (i + 0.5 * (r(10 + i) - 0.5)) / count * Math.PI * 2, d = radius * (0.94 + 0.12 * r(10 + i, 11))
        put(x + Math.cos(a) * d, z + Math.sin(a) * d, i % 4 === 0 ? 1.5 + 0.5 * r(20 + i) : 0.7 + 0.6 * r(20 + i), i)
      }
    } else {
      // Three tables of different heights standing close, their caps overlapping, and the small ones round them.
      const turn = r(0) * Math.PI * 2
      for (let i = 0; i < 3; i++) { const a = turn + i * 2.1, d = 2.6 + 1.2 * r(10 + i); put(x + Math.cos(a) * d, z + Math.sin(a) * d, [2.5, 1.9, 1.5][i] * (0.92 + 0.16 * r(20 + i)), i) }
      const small = 4 + Math.round(2 * r(1))
      for (let i = 0; i < small; i++) { const a = r(30 + i) * Math.PI * 2, d = 5 + 4.5 * r(30 + i, 11); put(x + Math.cos(a) * d, z + Math.sin(a) * d, 0.4 + 0.5 * r(40 + i), 10 + i) }
    }
    if (plants.length >= 4) sites.push({ x, z, plants })
  }
  return sites
}

/** One instanced mesh of a grotto: its grown mushrooms in one shape, or its young in one. */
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
/** By graphics level: the finest level a device may draw, and how far its switch distances reach. */
const LOD_CAP = [1, 1, 2, 2, 3, 3] as const
const LOD_SCALE = [0.5, 0.6, 0.75, 0.9, 1, 1.2] as const

/** One grotto as drawn: a mesh for each shape and level of detail, and which level each mushroom is in now (-1 not drawn). */
interface Stand {
  site: GrottoSite
  meshes: THREE.InstancedMesh[][]
  level: Int8Array
  x: number
  z: number
  shown: boolean
  graphics: number
}

export class Grottos implements System {
  private readonly group = new THREE.Group()
  private readonly material = new THREE.MeshStandardNodeMaterial({ vertexColors: true, roughness: 0.66, metalness: 0.02 })
  private readonly geometries = new Map<number, THREE.BufferGeometry>()
  private stands: Stand[] = []
  private colliders: { collider: RAPIER.Collider; x: number; y: number; z: number; wx: number; wz: number }[] = []
  private contacts?: SceneryOccupancy<Footprint & { plant: GrottoPlant }>
  private readonly lean = new Map<GrottoPlant, Lean>()
  private readonly slots = new Map<GrottoPlant, { mesh: THREE.InstancedMesh; slot: number; stand: Stand }>()
  private readonly tilt = new THREE.Quaternion()
  private readonly angle = new THREE.Euler()
  private sites: GrottoSite[] = []
  footprints?: SceneryOccupancy
  private builtKey = ''
  private sea = ''
  private builtLook = -1
  private syncX = NaN
  private syncZ = NaN
  private drawDistance = 600
  /** Mushrooms drawn now, and stands in view, for diagnostics and the capture tools. */
  count = 0
  inView = 0

  constructor(
    private readonly scene: THREE.Scene,
    private readonly world: RAPIER.World,
    private readonly sampler: HeightSampler,
    private readonly camera: THREE.Camera | undefined,
    private readonly liquidTop: (x: number, z: number) => number,
    private readonly wet: (x: number, z: number) => boolean,
  ) {
    this.group.name = 'grottos'
    const bio = attribute('bio', 'vec4'), zone = bio.x
    // Where on the mushroom, from the zone: stalk, the underside with its gills, the rolled rim, the dome.
    const onStalk = fall(0.7, 0.95, zone), onDome = smoothstep(3.3, 3.9, zone)
    const onRim = smoothstep(2.4, 3.0, zone).mul(fall(3.0, 3.7, zone))
    const turns = atan(bio.w, bio.y.add(1e-5)).div(Math.PI * 2)
    const grain = mx_noise_float(positionGeometry.mul(4.2))
    // The surface, as a multiplier over the vertex and instance colours: a soft mottle all
    // over; fibres up the stalk; fine radial streaks and pale speckle on the dome; and the
    // rim a shade lighter, where a thin cap lets the sky through.
    const mottle = mx_noise_float(positionLocal.mul(1.3)).mul(0.12).add(1)
    const fibre = mx_noise_float(vec3(positionGeometry.x.mul(9), positionGeometry.y.mul(0.6), positionGeometry.z.mul(9))).mul(0.16).mul(onStalk)
    const streak = sin(turns.mul(Math.PI * 2 * 37).add(grain.mul(5))).mul(0.07).mul(onDome).mul(fall(4.4, 5, zone))
    const speckle = smoothstep(0.42, 0.7, mx_noise_float(positionGeometry.mul(11))).mul(0.2).mul(onDome)
    // After dark the lip is shaded down: it is the palest paint on the mushroom, and under the
    // night's raised exposure it read as a lit band.
    this.material.colorNode = vec3(mottle.add(fibre).add(streak).add(speckle).add(onRim.mul(0.1))).mul(float(1).sub(onRim.mul(nightVisNode).mul(0.72)))

    // The light after dark: embers under ash, not a sign. The whole underside glows faintly,
    // pooled round the stalk and fading to the rim; the gills are a low ripple in it, fine,
    // a little wavy, each forking in two toward the edge. The rim and the dome's freckles
    // carry a trace. All of it breathes slowly, every mushroom on its own clock, and none of
    // it is lit by day.
    const out = zone.sub(1).clamp(0, 1)
    const under = float(1).sub(smoothstep(-0.3, 0.25, normalWorld.y))
    // The waviness is a field over the cap's own plane, a pixel at a time: tied to the
    // distance out, which the vertices carry, it bent at every ring and drew chevrons at the rim.
    const wavy = turns.add(mx_noise_float(vec3(bio.y.mul(0.8), bio.w.mul(0.8), 3.1)).mul(0.006))
    const fine = float(1).sub(abs(sin(wavy.mul(Math.PI * GILLS))))
    const forked = float(1).sub(abs(sin(wavy.mul(Math.PI * GILLS * 2).add(0.9))))
    const gills = smoothstep(0.3, 0.95, mix(fine, max(fine, forked.mul(0.85)), smoothstep(0.45, 0.75, out)))
    const pool = float(1).sub(out).pow(1.7)
    const clock = float(instanceIndex).mul(0.6180339887).fract().mul(Math.PI * 2)
    const breath = sin(time.mul(0.42).add(clock)).mul(0.14).add(0.86)
    const underside = smoothstep(0.75, 1.05, zone).mul(fall(2.0, 2.35, zone)).mul(under)
    const gillLight = underside.mul(float(0.06).add(pool.mul(0.42)).add(gills.mul(0.16).mul(float(1).sub(out.mul(0.6))).mul(fall(0.78, 1.0, out)))).mul(breath)
    // A trace only: the rim is the palest paint on the mushroom, and at night's exposure any more is a neon band.
    const rimLight = onRim.mul(0.003)
    const domeLight = onDome.mul(float(0.005).add(attribute('surf', 'vec2').x.mul(0.07)))
    const stalkLight = fall(0.9, 1.0, zone).mul(zone).mul(zone).mul(0.12)
    // The light is the gill's own colour, paled and warmed toward ember: a saturated palette
    // (Mire's lime) lit at full strength reads as a lamp.
    const hue = attribute('color', 'vec3')
    const ember = mix(hue, vec3(hue.x.add(hue.y).add(hue.z).div(3)).mul(vec3(1.0, 0.86, 0.66)), 0.5).mul(0.8)
    this.material.emissiveNode = ember.mul(gillLight.add(rimLight).add(domeLight).add(stalkLight))
      .mul(nightVisNode).mul(uniform(1).setGroup(renderGroup).onRenderUpdate(() => Math.max(0, Math.min(3, grottoGlow.value))))

    applyCurve(this.material)
    scene.add(this.group)
    this.rebuild()
  }

  setDrawDistance(metres: number): void { this.drawDistance = Math.max(200, Math.min(900, metres)) }

  /** What is planted now, for capture tools and tests. */
  layout(): readonly GrottoSite[] { return this.sites }

  private key(): string {
    // The sea's level too, once it has settled: a grotto planted by the old shore is planted again by the new.
    if (seaSettled()) this.sea = seaLevel().toFixed(1)
    return `${scenerySpringPhysics.value} ${Math.round(worldGrottos.value)} ${Math.round(worldGrottoSeed.value)} ${worldGrottoDensity.value} ${Math.round(worldGrottos.value) > 0 ? this.sea : ''}`
  }

  private clear(): void {
    this.contacts = undefined
    this.lean.clear()
    this.slots.clear()
    for (const c of this.colliders) if (c.collider.isValid()) this.world.removeCollider(c.collider, true)
    this.colliders = []
    for (const s of this.stands) for (const mesh of s.meshes.flat()) { this.group.remove(mesh); mesh.dispose(); retire(mesh) }
    this.stands = []
    this.sites = []
    this.footprints = undefined
    this.count = 0
    this.inView = 0
  }

  /** The terrain or a grotto setting changed: plant for the world as it is now. */
  rebuild(): void {
    this.clear()
    this.builtKey = this.key()
    this.syncX = this.syncZ = NaN
    const treatment = Math.round(worldGrottos.value)
    if (treatment < 1) { this.group.visible = false; return }
    const data = this.sampler.data, look = data.settings.look
    if (look !== this.builtLook) { for (const g of this.geometries.values()) g.dispose(); this.geometries.clear(); this.builtLook = look }
    const n = new THREE.Vector3()
    this.sites = buildGrottoLayout(
      data, (x, z) => this.sampler.heightAt(x, z), (x, z) => 1 - this.sampler.normalAt(x, z, n).y,
      this.liquidTop, this.wet, treatment, worldGrottoSeed.value, worldGrottoDensity.value,
    )
    const style = treatment - 1
    this.footprints = new SceneryOccupancy(data.size)
    if (scenerySpringPhysics.value > 0) this.contacts = new SceneryOccupancy(data.size)
    for (const site of this.sites) {
      for (const plant of site.plants) {
        const footprint = { x: plant.x, z: plant.z, radius: plant.scale * SceneryCatalog.mushroom.radius, clearance: 0, category: 'mushroom' }
        this.footprints.register(footprint)
        this.contacts?.register({ ...footprint, clearance: 8 + plant.scale * GROTTO_HEIGHT, plant })
      }
      // A mesh for every shape at every level of detail, each with room for all its shape's
      // mushrooms. All are made here, with the one material and the same vertex layout, so a
      // level drawn for the first time builds nothing.
      const meshes: THREE.InstancedMesh[][] = []
      for (let variant = 0; variant < GROTTO_VARIANTS; variant++) {
        const room = site.plants.filter(pl => pl.variant === variant).length
        meshes.push([])
        for (let lod = 0; lod < GROTTO_LODS && room > 0; lod++) {
          const id = (style * GROTTO_VARIANTS + variant) * GROTTO_LODS + lod
          let geometry = this.geometries.get(id)
          if (!geometry) { geometry = solidGeometry(buildGrottoShroom(style, variant, data.seed, look, lod), true); this.geometries.set(id, geometry) }
          const mesh = new THREE.InstancedMesh(geometry, this.material, room)
          // The colour buffer exists from the start: a mesh that gained one later would be a different pipeline.
          for (let k = 0; k < room; k++) { mesh.setMatrixAt(k, this.hiddenMatrix); mesh.setColorAt(k, this.tint.setRGB(1, 1, 1)) }
          mesh.count = 0
          mesh.visible = false
          mesh.frustumCulled = false
          // No cast shadow, as the reef has none: each shadow pass is a pipeline of its own, built
          // the first time a grotto is seen and again when the moon takes over from the sun.
          mesh.castShadow = false
          mesh.receiveShadow = true
          mesh.matrixAutoUpdate = false
          mesh.name = 'grotto-mushrooms'
          mesh.userData.lod = lod
          mesh.position.set(site.x, 0, site.z)
          mesh.updateMatrix()
          this.group.add(mesh)
          meshes[variant].push(mesh)
        }
      }
      this.stands.push({ site, meshes, level: new Int8Array(site.plants.length).fill(-1), x: site.x, z: site.z, shown: false, graphics: -1 })
      // The elder's inner core catches fast chassis after the spring has begun to bend.
      for (const pl of site.plants) {
        const coreShare = this.contacts ? Math.min(0.6, (pl.scale - 2) * 0.6) : 0.9
        if (pl.scale < SOLID_SCALE || coreShare <= 0) continue
        const radius = GROTTO_BUILD[style].stem * pl.scale * coreShare
        const halfHeight = GROTTO_HEIGHT * pl.scale * 0.36
        const desc = RAPIER.ColliderDesc.capsule(halfHeight, radius)
          .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)).setFriction(0.6)
          .setTranslation(pl.x, pl.y + halfHeight, pl.z)
        this.colliders.push({ collider: this.world.createCollider(desc), x: pl.x, y: pl.y + halfHeight, z: pl.z, wx: pl.x, wz: pl.z })
      }
    }
    this.group.visible = this.stands.length > 0
    markStaticCurveTree(this.group)
    this.update()
  }

  /** One mesh of the one material, so entering a world with grottos builds it under the veil. */
  *precompileMeshes(): Iterable<THREE.Mesh> {
    for (const mesh of this.stands[0]?.meshes.flat() ?? []) { yield mesh; break }
  }
  precompileQualityMeshes(): Iterable<THREE.Mesh> { return this.precompileMeshes() }

  /** Keep each collider on the tile image nearest the player (`keepSeam()`). */
  syncColliders(px: number, pz: number): void {
    if (!this.colliders.length || (Math.abs(px - this.syncX) < 6 && Math.abs(pz - this.syncZ) < 6)) return
    this.syncX = px; this.syncZ = pz
    const size = this.sampler.data.size
    for (const c of this.colliders) {
      const wx = nearestImage(c.x, px, size), wz = nearestImage(c.z, pz, size)
      if (wx === c.wx && wz === c.wz) continue
      c.wx = wx; c.wz = wz
      if (c.collider.isValid()) c.collider.setTranslation({ x: wx, y: c.y, z: wz })
    }
  }

  interact(body: RAPIER.RigidBody, dt: number): void {
    const part = SceneryCatalog.mushroom.parts.stem
    if (part.tier !== 'springy') return
    const p = body.translation(), v = body.linvel(), size = this.sampler.data.size
    const style = Math.max(0, Math.min(2, Math.round(worldGrottos.value) - 1))
    for (const { plant: pl } of this.contacts?.candidates(p.x, p.z) ?? []) {
      if (!this.slots.has(pl) || p.y < pl.y - 1 || p.y > pl.y + GROTTO_HEIGHT * pl.scale * 0.75 + 1) continue
      const prior = this.lean.get(pl), h = Math.max(0, p.y - pl.y)
      const dx = p.x - nearestImage(pl.x, p.x, size) - (prior?.x ?? 0) * h
      const dz = p.z - nearestImage(pl.z, p.z, size) - (prior?.z ?? 0) * h
      const force = vehicleContact(body, part, pl.scale, dx, dz, GROTTO_BUILD[style].stem * pl.scale, v.x, v.z, dt)
      if (!force) continue
      applyContact(body, force)
      const lean = prior ?? newLean()
      lean.vx += force.bendX
      lean.vz += force.bendZ
      this.lean.set(pl, lean)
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

  private matrix(pl: GrottoPlant, s: Stand): void {
    const lean = this.lean.get(pl)
    this.q.setFromAxisAngle(this.up, pl.yaw)
    if (lean) this.q.premultiply(this.tilt.setFromEuler(this.angle.set(lean.z, 0, -lean.x)))
    this.m.compose(this.p.set(pl.x - s.x, pl.y, pl.z - s.z), this.q, this.sc.setScalar(pl.scale))
  }

  update(): void {
    if (this.key() !== this.builtKey) { this.rebuild(); return }
    if (!this.stands.length) return
    const graphics = Math.max(0, Math.min(5, Math.round(qualityLevel.value)))
    const c = this.camera?.position, size = this.sampler.data.size
    let count = 0, inView = 0
    for (const s of this.stands) {
      const x = c ? nearestImage(s.x, c.x, size) : s.x, z = c ? nearestImage(s.z, c.z, size) : s.z
      const shown = !c || (Math.hypot(x - c.x, z - c.z) < this.drawDistance && !overHorizon(x, z, 14, this.sampler.heightAt(s.x, s.z) + 12))
      let changed = shown !== s.shown || graphics !== s.graphics
      s.shown = shown; s.graphics = graphics
      // The young are thinned for a weaker device; the grown, which can be hit, are always drawn.
      let young = 0
      const youngShown = Math.round(s.site.plants.filter(pl => pl.scale < SOLID_SCALE).length * QUALITY_SHARE[graphics])
      for (let i = 0; i < s.site.plants.length; i++) {
        const pl = s.site.plants[i]
        let want = -1
        if (shown && (pl.scale >= SOLID_SCALE || young++ < youngShown)) {
          // Distance for its size: a mushroom twice as tall holds each level twice as far.
          const d = c ? Math.hypot(pl.x - s.x + x - c.x, pl.y + GROTTO_HEIGHT * pl.scale * 0.6 - c.y, pl.z - s.z + z - c.z) / (pl.scale * LOD_SCALE[graphics]) : 0
          const now = s.level[i] < 0 ? -1 : s.level[i]
          want = d < LOD_REACH[2] ? 3 : d < LOD_REACH[1] ? 2 : d < LOD_REACH[0] ? 1 : 0
          // Hysteresis: stay where it is unless it is clear of the boundary it would cross.
          if (now >= 0 && want !== now) {
            const edge = LOD_REACH[Math.min(want, now)]
            if (want > now ? d > edge * (1 - LOD_HYSTERESIS) : d < edge * (1 + LOD_HYSTERESIS)) want = now
          }
          want = Math.min(want, LOD_CAP[graphics])
        }
        if (want !== s.level[i]) { s.level[i] = want; changed = true }
      }
      if (changed) this.deal(s)
      for (const mesh of s.meshes.flat()) {
        if (mesh.count > 0 && (mesh.position.x !== x || mesh.position.z !== z)) { mesh.position.set(x, 0, z); mesh.updateMatrix() }
        count += mesh.count
      }
      if (shown) inView++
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
    for (const mesh of s.meshes.flat()) mesh.count = 0
    s.site.plants.forEach((pl, i) => {
      const lod = s.level[i]
      if (lod < 0) { this.slots.delete(pl); return }
      const mesh = s.meshes[pl.variant][lod], slot = mesh.count++
      // In the stand's own frame, so the whole stand moves as one across the world's seam.
      if (this.contacts) this.slots.set(pl, { mesh, slot, stand: s })
      this.matrix(pl, s)
      mesh.setMatrixAt(slot, this.m)
      const shade = 0.82 + 0.3 * pl.tone
      mesh.setColorAt(slot, this.tint.setRGB(shade, shade * (0.96 + 0.06 * pl.tone), shade))
    })
    for (const mesh of s.meshes.flat()) {
      mesh.visible = mesh.count > 0
      if (!mesh.visible) continue
      mesh.instanceMatrix.needsUpdate = true
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
    }
  }

  /** For the capture tools and tests: every mushroom drawn now as (x, z, level of detail), and the triangles and draws they cost. */
  drawn(): { plants: { x: number; z: number; lod: number }[]; triangles: number; draws: number; byLod: number[] } {
    const plants: { x: number; z: number; lod: number }[] = [], byLod = Array.from({ length: GROTTO_LODS }, () => 0)
    let triangles = 0, draws = 0
    for (const s of this.stands) {
      s.site.plants.forEach((pl, i) => { if (s.level[i] >= 0) { plants.push({ x: pl.x, z: pl.z, lod: s.level[i] }); byLod[s.level[i]]++ } })
      for (const mesh of s.meshes.flat()) if (mesh.visible && mesh.count > 0) { draws++; triangles += mesh.count * mesh.geometry.getAttribute('position').count / 3 }
    }
    return { plants, triangles, draws, byLod }
  }

  dispose(): void {
    this.clear()
    for (const g of this.geometries.values()) g.dispose()
    this.geometries.clear()
    this.material.dispose()
    this.scene.remove(this.group)
  }
}
