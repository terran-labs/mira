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
 * Drawing: one instanced mesh for each shape a grotto uses (the grown ones in full detail,
 * the young in a light one), hidden beyond the draw distance, all with the one material; and
 * one instanced mesh of soft dark blots on the ground under the caps, which stands in for the
 * shadow they do not cast. The blots are transparent, so each is registered with the water's
 * draw order. The big stems have a capsule each to drive into; the young are driven through.
 */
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
import { registerAcrossWater, unregisterAcrossWater } from '../water/acrossSurface'
import { nightVisNode } from './bioGlow'
import type { TerrainData } from './generate'
import { GROTTO_BUILD, GROTTO_HEIGHT, GROTTO_VARIANTS, buildGrottoShroom } from './grottoShapes'
import { hash2 } from './noise'
import type { HeightSampler } from './sampler'

const W = { group: 'World', scope: 'world' as const }
export const worldGrottos = defineParam({ ...W, id: 'world.grottos', label: 'Mushroom grottos (preview): 0 none, 1 elder grove, 2 fairy ring, 3 table stand', default: 0, min: 0, max: 3, step: 1 })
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
    }
    if (!open) continue
    const m = data.monument
    if (m && Math.hypot(wrap(x - m.x), wrap(z - m.z)) < 90) continue
    // Clear of everything built or grown that has its own ground: ramps and monoliths, arches,
    // spring caves, and the pads players arrive on.
    const near = (list: readonly { x: number; z: number }[] | undefined, by: number): boolean =>
      !!list?.some(o => Math.hypot(wrap(x - o.x), wrap(z - o.z)) < by)
    if (near(data.architectures, 110) || near(data.arches, 70) || near(data.caves, 70) || near(data.layout.spawns, 70) || near(data.layout.routeAnchors, 50)) continue
    if (sites.some(s => Math.hypot(wrap(x - s.x), wrap(z - s.z)) < 140)) continue
    const plants: GrottoPlant[] = []
    const put = (px: number, pz: number, scale: number, n: number): void => {
      const py = heightAt(px, pz)
      if (!dry(px, pz, py)) return
      // Clear of its neighbours by the sum of their stems and a little, so no two grow through each other.
      if (plants.some(p => Math.hypot(p.x - px, p.z - pz) < 0.5 * (p.scale + scale) + 0.4)) return
      const hh = hash2(n, k + 3, g)
      plants.push({ x: px, y: py, z: pz, scale, yaw: unit(hh, 0) * Math.PI * 2, variant: (hh >>> 12) % GROTTO_VARIANTS, tone: unit(hh, 20) })
    }
    const r = (n: number, shift = 0): number => unit(hash2(n, k + 7, g), shift)
    if (treatment === 1) {
      // The elder, two or three grown ones close by, and the young scattered out to nine metres.
      put(x, z, 2.4 + 0.8 * r(0), 0)
      const grown = 2 + Math.round(r(1)), young = 4 + Math.round(2 * r(2))
      for (let i = 0; i < grown; i++) { const a = r(10 + i) * Math.PI * 2, d = 3.6 + 2.4 * r(10 + i, 11); put(x + Math.cos(a) * d, z + Math.sin(a) * d, 1.2 + 0.6 * r(20 + i), 1 + i) }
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
interface Stand { mesh: THREE.InstancedMesh; x: number; z: number; young: boolean; full: number }

export class Grottos implements System {
  private readonly group = new THREE.Group()
  private readonly material = new THREE.MeshStandardNodeMaterial({ vertexColors: true, roughness: 0.66, metalness: 0.02 })
  private readonly blotMaterial = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 })
  private blots: THREE.Mesh[] = []
  private readonly geometries = new Map<number, THREE.BufferGeometry>()
  private stands: Stand[] = []
  private colliders: { collider: RAPIER.Collider; x: number; y: number; z: number; wx: number; wz: number }[] = []
  private sites: GrottoSite[] = []
  private builtKey = ''
  private sea = ''
  private builtLook = -1
  private shownLevel = -1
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
    this.material.colorNode = vec3(mottle.add(fibre).add(streak).add(speckle).add(onRim.mul(0.1)))

    // The light after dark: embers under ash, not a sign. The whole underside glows faintly,
    // pooled round the stalk and fading to the rim; the gills are a low ripple in it, fine,
    // a little wavy, each forking in two toward the edge. The rim and the dome's freckles
    // carry a trace. All of it breathes slowly, every mushroom on its own clock, and none of
    // it is lit by day.
    const out = zone.sub(1).clamp(0, 1)
    const under = float(1).sub(smoothstep(-0.3, 0.25, normalWorld.y))
    const wavy = turns.add(sin(out.mul(2.2).add(turns.mul(Math.PI * 2 * 2))).mul(0.0022)).add(grain.mul(0.002))
    const fine = float(1).sub(abs(sin(wavy.mul(Math.PI * GILLS))))
    const forked = float(1).sub(abs(sin(wavy.mul(Math.PI * GILLS * 2).add(0.9))))
    const gills = smoothstep(0.3, 0.95, mix(fine, max(fine, forked.mul(0.85)), smoothstep(0.45, 0.75, out)))
    const pool = float(1).sub(out).pow(1.7)
    const clock = float(instanceIndex).mul(0.6180339887).fract().mul(Math.PI * 2)
    const breath = sin(time.mul(0.42).add(clock)).mul(0.14).add(0.86)
    const underside = smoothstep(0.75, 1.05, zone).mul(fall(2.0, 2.35, zone)).mul(under)
    const gillLight = underside.mul(float(0.06).add(pool.mul(0.42)).add(gills.mul(0.16).mul(float(1).sub(out.mul(0.6))))).mul(breath)
    const rimLight = onRim.mul(0.012)
    const domeLight = onDome.mul(float(0.012).add(attribute('surf', 'vec2').x.mul(0.07)))
    const stalkLight = fall(0.9, 1.0, zone).mul(zone).mul(zone).mul(0.12)
    this.material.emissiveNode = attribute('color', 'vec3').mul(gillLight.add(rimLight).add(domeLight).add(stalkLight))
      .mul(nightVisNode).mul(uniform(1).setGroup(renderGroup).onRenderUpdate(() => Math.max(0, Math.min(3, grottoGlow.value))))

    // The blot under a cap: darkest in the middle, gone at the edge. Unlit, drawn over the ground.
    this.blotMaterial.colorNode = vec3(0.012, 0.02, 0.014)
    this.blotMaterial.opacityNode = attribute('shade', 'float').mul(0.55)
    applyCurve(this.blotMaterial)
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
    return `${Math.round(worldGrottos.value)} ${Math.round(worldGrottoSeed.value)} ${worldGrottoDensity.value} ${Math.round(worldGrottos.value) > 0 ? this.sea : ''}`
  }

  private clear(): void {
    for (const c of this.colliders) if (c.collider.isValid()) this.world.removeCollider(c.collider, true)
    this.colliders = []
    for (const s of this.stands) { this.group.remove(s.mesh); s.mesh.dispose(); retire(s.mesh) }
    this.stands = []
    for (const b of this.blots) { unregisterAcrossWater(b); this.group.remove(b); b.geometry.dispose(); retire(b) }
    this.blots = []
    this.sites = []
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
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), p = new THREE.Vector3(), sc = new THREE.Vector3(), tint = new THREE.Color()
    for (const site of this.sites) {
      for (let variant = 0; variant < GROTTO_VARIANTS; variant++) for (const young of [false, true]) {
        // The grown in full detail, the young in the light shape: a young one is a tenth the size on screen.
        const list = site.plants.filter(pl => pl.variant === variant && (pl.scale < SOLID_SCALE) === young)
        if (!list.length) continue
        const id = (style * GROTTO_VARIANTS + variant) * 2 + Number(young)
        let geometry = this.geometries.get(id)
        if (!geometry) { geometry = solidGeometry(buildGrottoShroom(style, variant, data.seed, look, young ? 0 : 1), true); this.geometries.set(id, geometry) }
        const mesh = new THREE.InstancedMesh(geometry, this.material, list.length)
        list.forEach((pl, slot) => {
          // In the stand's own frame, so the whole stand moves as one across the world's seam.
          m.compose(p.set(pl.x - site.x, pl.y, pl.z - site.z), q.setFromAxisAngle(up, pl.yaw), sc.setScalar(pl.scale))
          mesh.setMatrixAt(slot, m)
          const shade = 0.82 + 0.3 * pl.tone
          mesh.setColorAt(slot, tint.setRGB(shade, shade * (0.96 + 0.06 * pl.tone), shade))
        })
        mesh.instanceMatrix.needsUpdate = true
        if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
        mesh.frustumCulled = false
        // No cast shadow, as the reef has none: each shadow pass is a pipeline of its own, built
        // the first time a grotto is seen and again when the moon takes over from the sun. The
        // blots below stand in for it.
        mesh.castShadow = false
        mesh.receiveShadow = true
        mesh.matrixAutoUpdate = false
        mesh.name = 'grotto-mushrooms'
        mesh.position.set(site.x, 0, site.z)
        mesh.updateMatrix()
        this.group.add(mesh)
        this.stands.push({ mesh, x: site.x, z: site.z, young, full: list.length })
      }
      // A blot on the ground under every cap, lying on the slope, as wide as the cap.
      // The ground's shade under the caps: one sheet a grotto, laid on the ground point by
      // point so it follows every rise (a flat disc this wide sinks into the turf), darkest
      // under each cap and gone a cap's width out. The mesh stands at the grotto's own height:
      // the water's draw order sorts a transparent mesh by where it is, and one left at
      // height 0 is taken for something under the sea.
      const ground = this.sampler.heightAt(site.x, site.z)
      let span = 0
      for (const pl of site.plants) span = Math.max(span, Math.hypot(pl.x - site.x, pl.z - site.z) + GROTTO_BUILD[style].cap * pl.scale * 1.4)
      const cells = Math.max(8, Math.min(40, Math.round(span * 2 / 0.9)))
      const at: number[] = [], shade: number[] = [], index: number[] = []
      for (let iz = 0; iz <= cells; iz++) for (let ix = 0; ix <= cells; ix++) {
        const x = site.x + (ix / cells * 2 - 1) * span, z = site.z + (iz / cells * 2 - 1) * span
        at.push(x - site.x, this.sampler.heightAt(x, z) + 0.07 - ground, z - site.z)
        let dark = 0
        for (const pl of site.plants) {
          const r = GROTTO_BUILD[style].cap * pl.scale * 1.25, k = Math.max(0, 1 - Math.hypot(x - pl.x, z - pl.z) / r)
          // Deeper under a bigger cap, which stands further from the light.
          dark = Math.max(dark, k * k * (3 - 2 * k) * Math.min(1, 0.45 + 0.2 * pl.scale))
        }
        shade.push(dark)
      }
      for (let iz = 0; iz < cells; iz++) for (let ix = 0; ix < cells; ix++) {
        const a = iz * (cells + 1) + ix, c = a + cells + 1
        index.push(a, c, a + 1, a + 1, c, c + 1)
      }
      const sheet = new THREE.BufferGeometry()
      sheet.setAttribute('position', new THREE.Float32BufferAttribute(at, 3))
      sheet.setAttribute('shade', new THREE.Float32BufferAttribute(shade, 1))
      sheet.setIndex(index)
      sheet.computeVertexNormals()
      const blot = new THREE.Mesh(sheet, this.blotMaterial)
      blot.frustumCulled = false
      blot.castShadow = false
      blot.receiveShadow = false
      blot.matrixAutoUpdate = false
      blot.name = 'grotto-blots'
      blot.position.set(site.x, ground, site.z)
      blot.updateMatrix()
      registerAcrossWater(blot, 'auto')
      this.group.add(blot)
      this.blots.push(blot)
      // A capsule up each big stem, a little slimmer than it is drawn so a wheel brushes past.
      for (const pl of site.plants) {
        if (pl.scale < SOLID_SCALE) continue
        const radius = GROTTO_BUILD[style].stem * pl.scale * 0.9, halfHeight = GROTTO_HEIGHT * pl.scale * 0.36
        const desc = RAPIER.ColliderDesc.capsule(halfHeight, radius)
          .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)).setFriction(0.6)
          .setTranslation(pl.x, pl.y + halfHeight, pl.z)
        this.colliders.push({ collider: this.world.createCollider(desc), x: pl.x, y: pl.y + halfHeight, z: pl.z, wx: pl.x, wz: pl.z })
      }
    }
    this.group.visible = this.stands.length > 0
    this.shownLevel = -1
    markStaticCurveTree(this.group)
    this.update()
  }

  /** One mesh of each material, so entering a world with grottos builds both under the veil. */
  *precompileMeshes(): Iterable<THREE.Mesh> {
    if (this.stands.length) yield this.stands[0].mesh
    if (this.blots.length) yield this.blots[0]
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

  update(): void {
    if (this.key() !== this.builtKey) { this.rebuild(); return }
    if (!this.stands.length) return
    const level = Math.max(0, Math.min(5, Math.round(qualityLevel.value)))
    if (level !== this.shownLevel) {
      this.shownLevel = level
      // The grown are always drawn; the young are thinned for a weaker device.
      for (const s of this.stands) if (s.young) s.mesh.count = Math.max(1, Math.round(s.full * QUALITY_SHARE[level]))
    }
    const c = this.camera?.position, size = this.sampler.data.size
    let count = 0, inView = 0
    for (const s of this.stands) {
      if (!c) { s.mesh.visible = true; count += s.mesh.count; continue }
      const x = nearestImage(s.x, c.x, size), z = nearestImage(s.z, c.z, size)
      if (x !== s.mesh.position.x || z !== s.mesh.position.z) { s.mesh.position.set(x, 0, z); s.mesh.updateMatrix() }
      s.mesh.visible = Math.hypot(x - c.x, z - c.z) < this.drawDistance && !overHorizon(x, z, 14, this.sampler.heightAt(s.x, s.z) + 12)
      if (s.mesh.visible) { count += s.mesh.count; inView++ }
    }
    // A stand's blots go where its mushrooms go.
    for (let i = 0, k = 0; i < this.blots.length; i++) {
      const b = this.blots[i], site = this.sites[i]
      while (k < this.stands.length && (this.stands[k].x !== site.x || this.stands[k].z !== site.z)) k++
      const lead = this.stands[k]
      if (!lead) continue
      b.visible = lead.mesh.visible
      if (b.position.x !== lead.mesh.position.x || b.position.z !== lead.mesh.position.z) { b.position.set(lead.mesh.position.x, b.position.y, lead.mesh.position.z); b.updateMatrix() }
    }
    this.count = count
    this.inView = inView
  }

  dispose(): void {
    this.clear()
    for (const g of this.geometries.values()) g.dispose()
    this.geometries.clear()
    this.material.dispose()
    this.blotMaterial.dispose()
    this.scene.remove(this.group)
  }
}
