/**
 * The whales' sky floor (issue #1089): what is drawn.
 *
 * Five draws at a time, four of them instanced, and the thread of lights over the centre stone
 * (lights.ts), which is drawn from the air as well. At the lightest graphics levels the centre stone
 * and its lights are all there is, so what leads here never leads to bare sand. The marker stones (one draw to each of their three
 * outlines, one material) are placed every frame from the ephemeris while the camera is near, each
 * with a dark contact laid along the sand under it (one draw for them all). The fixed coral chart
 * is placed once per world, in a near shape and a far one, switched by distance (discrete levels of
 * detail, docs/PERFORMANCE-STANDARDS.md), in the reef's own coral material.
 *
 * The stones and coral are opaque, so they are drawn before the water and take the surface's
 * refraction, tint and depth absorption like the bed they lie on. The contact is transparent and
 * registers with registerAcrossWater (src/world/water/acrossSurface.ts) to do the same.
 *
 * Nothing here casts a shadow, like the rest of the seabed's life: the contact grounds a stone by
 * day and night, and a shadow draw would be one more pipeline and pass.
 *
 * A look only: no collider. A stone that moves must never push or pin a vehicle (AGENTS.md,
 * "nothing but physics moves a player").
 */
import * as THREE from 'three/webgpu'
import { Fn, If, attribute, float, max, mix, mx_noise_float, normalViewGeometry, normalWorldGeometry, positionGeometry, positionView, positionViewDirection, renderGroup, sin, smoothstep, time, uniform, vec3 } from 'three/tsl'
import { wrapCoord } from '../../../../shared/wrap'
import { skyFloorDetail, skyFloorDrawn, skyFloorGlow, skyFloorStoneScale } from '../../../../shared/skyFloorParams'
import { skipInNormalsPrePass } from '../../../core/prePassSkip'
import { resolvedQualityProfile } from '../../../core/quality'
import { fastNoise3 } from '../../../core/shaderF16'
import { applyCurve, markStaticCurveTree } from '../../curve'
import { freezeMatrix } from '../../staticMatrix'
import { createOpaqueStoneMaterial, stoneLook } from '../../terrain/stoneMaterial'
import { dayNow } from '../../sky/dayCycle'
import { nightBloomNode, nightVisNode } from '../../terrain/bioGlow'
import { useAdaptiveRoughEnvironment } from '../../terrain/vegBlend'
import { registerAcrossWater, unregisterAcrossWater } from '../../water/acrossSurface'
import { BELOW_HORIZON_SHELF, chartKnobs, mulberry } from './layout'
import { SkyLights } from './lights'
import { CONTACT_CORNERS, CORAL_RADIUS, STONE_OUTLINES, contactGeometry, coralGeometry, drapeContact, stoneGeometry } from './shape'
import type { SkyFloorSite } from './site'
import { CROWN_FROM, MAX_STONES, STONE_RADIUS, stonesAt, type Stone } from './stones'

type N = any // TSL node

/**
 * Metres from the camera to the floor's centre, depth counted: coral heads take their near shape
 * within CHART_NEAR (the nearest head is then over 20 m off and about 20 pixels wide), and nothing
 * is drawn past FLOOR_FAR, where the water has long since taken it.
 */
export const CHART_NEAR = 60, FLOOR_FAR = 140
const KNOB_CAPACITY = 320
/** How deep a coral head sits in the sand, as a share of its height. */
const SUNK = 0.14
/** How deep a marker stone sits, as a share of its height as it lies. */
const STONE_SUNK = 0.28
/**
 * The dark on the sand round a stone's foot, in stone radii: whole from `foot`, where the stone goes
 * into the sand under its own overhang, and falling away from there at once to nothing at `reach`.
 * A dark that stayed whole out to the stone's widest made a stone look as if it hovered over it
 * (the canon lead, 25 December 2026).
 */
const CONTACT = { reach: 1.7, foot: 0.72, dark: 0.94 } as const
/**
 * The polyps that light a marker stone: small points of two sizes, `cells` and `fine` to a unit of
 * the pattern, with nothing lit between them. `least` and `spread` are a point's radius in cells,
 * `core` its brightness, and `mean` what a full field of them comes to once they are smaller than
 * a pixel: core, times 0.8 for how far open they stand, times the volume of the soft point
 * averaged over its sizes. Any more and the stone goes flat white from a few metres off. The eye is about seven times less
 * sensitive by day than by night (the sky's auto exposure), so `dayLift` keeps them readable by day.
 */
const POLYPS = { cells: 12, fine: 23, least: 0.13, spread: 0.17, core: 2.8, fineShare: 0.8, mean: 0.039, dayLift: 1.5 } as const
/**
 * Which outline (shape.ts) a body's stone has, the same for everyone, chosen so worlds that lie
 * near each other differ. The centre stone lies low, so it takes the long loaf.
 */
const OUTLINE_OF: Readonly<Record<string, number>> = { sun: 0, volcanic: 2, alpine: 1, desert: 2, swamp: 0, ice: 0, ares: 1, moon: 2 }
const outlineOf = (s: Stone): number => s.kind === 'home' ? 1 : OUTLINE_OF[s.id] ?? 0

export interface SkyFloorWorld {
  seed: number
  size: number
  recipe: string
  /** The settled sea's level. From above it nothing of the floor can be seen, so nothing is drawn. */
  sea: number
  heightAt(x: number, z: number): number
}

export class SkyFloor {
  readonly group = new THREE.Group()
  /** The marker stones, a batch to each outline (shape.ts). */
  readonly stones: THREE.InstancedMesh[] = []
  readonly contact: THREE.Mesh
  readonly near: THREE.InstancedMesh
  readonly far: THREE.InstancedMesh
  readonly lights: SkyLights
  /** The stones as last placed, for anything that wants to stand at one (a carrier, a lesson). */
  readonly placed: Stone[] = []
  private readonly stoneMaterial = this.buildStoneMaterial()
  /** The reef's own coral: the same shader and pipeline, so the chart compiles nothing new. */
  private readonly coralMaterial = createOpaqueStoneMaterial({ isPolyp: 1, roughBias: 0.25, name: 'benthic-polyp' })
  private readonly contactMaterial = this.buildContactMaterial()
  private readonly stoneTint: THREE.InstancedBufferAttribute[] = []
  /** Points over each outline, for how far down a turned stone reaches. */
  private readonly hull: Float32Array[] = []
  private site: SkyFloorSite | null = null
  private world: SkyFloorWorld | null = null
  private radius = 30
  private detail = -1
  private readonly m = new THREE.Matrix4()
  private readonly q = new THREE.Quaternion()
  private readonly qx = new THREE.Quaternion()
  private readonly v = new THREE.Vector3()
  private readonly s = new THREE.Vector3()

  constructor(parent: THREE.Object3D) {
    this.group.name = 'sky-floor'
    const mesh = (geometry: THREE.BufferGeometry, material: THREE.Material, count: number, name: string) => {
      const out = new THREE.InstancedMesh(geometry, material, count)
      out.name = name
      out.count = 0
      out.frustumCulled = false
      out.castShadow = false
      out.receiveShadow = false
      freezeMatrix(out)
      this.group.add(out)
      return out
    }
    for (let k = 0; k < STONE_OUTLINES; k++) {
      const stone = stoneGeometry(k), tint = new THREE.InstancedBufferAttribute(new Float32Array(MAX_STONES * 4), 4).setUsage(THREE.StreamDrawUsage)
      stone.setAttribute('floorTint', tint)
      const batch = mesh(stone, this.stoneMaterial, MAX_STONES, `sky-floor-stones-${k}`)
      batch.instanceMatrix.setUsage(THREE.StreamDrawUsage)
      batch.receiveShadow = resolvedQualityProfile() !== 'mobile'
      this.stones.push(batch)
      this.stoneTint.push(tint)
      const p = stone.getAttribute('position'), hull: number[] = []
      for (let i = 0; i < p.count; i += 7) hull.push(p.getX(i), p.getY(i), p.getZ(i))
      this.hull.push(new Float32Array(hull))
    }
    this.contact = new THREE.Mesh(contactGeometry(MAX_STONES), this.contactMaterial)
    this.contact.name = 'sky-floor-contact'
    this.contact.frustumCulled = false
    freezeMatrix(this.contact)
    this.group.add(this.contact)
    this.contactAt.setUsage(THREE.StreamDrawUsage)
    registerAcrossWater(this.contact, 'below')
    // The chart's two shapes share one set of matrices.
    this.near = mesh(coralGeometry(false), this.coralMaterial, KNOB_CAPACITY, 'sky-floor-chart-near')
    this.far = mesh(coralGeometry(true), this.coralMaterial, KNOB_CAPACITY, 'sky-floor-chart-far')
    this.far.instanceMatrix = this.near.instanceMatrix
    this.group.visible = false
    freezeMatrix(this.group)
    parent.add(this.group)
    this.lights = new SkyLights(parent)
    markStaticCurveTree(this.group)
  }

  /**
   * A marker stone: the seabed's weathered stone, paler, grown over with small luminous polyps.
   * The light is small and local, never the whole surface (docs/ART-STYLE.md, #1056). Everything is
   * read at the shape's own coordinates, so it turns with the stone as it rolls.
   */
  private buildStoneMaterial(): THREE.MeshStandardNodeMaterial {
    const material = new THREE.MeshStandardNodeMaterial({ roughness: 0.88, metalness: 0.03 })
    material.name = 'Sky floor stone'
    material.userData.leanFog = 'underwater'
    useAdaptiveRoughEnvironment(material, 0.84)
    const tint: N = attribute('floorTint', 'vec4') // pale colour, light 0..1
    const strength = (uniform(1) as N).setGroup(renderGroup).onRenderUpdate(() => Math.max(0, skyFloorGlow.value))
    // Each stone its own piece of the pattern, told apart by its colour. About metres: a marker is 0.4 to 1.9 across its radius.
    const organ: N = (tint.x as N).mul(13.7).add(tint.y.mul(29.1)).add(tint.z.mul(7.3)).fract().toVarying('vSkyStone')
    const at: N = (positionGeometry as N).mul(1.3).add(organ.mul(23))
    const stone = stoneLook(at, { scale: 1.7, relief: 1.1, bedding: 0, silt: 0.45 })
    material.colorNode = skipInNormalsPrePass(Fn(() => {
      const out = vec3(stone.anchor, stone.anchor, stone.anchor).toVar()
      // Little light reaches the turned-under foot where the stone goes into the sand.
      out.assign(stone.paint(tint.xyz).mul(smoothstep(-0.8, -0.1, normalWorldGeometry.y).mul(0.7).add(0.3)))
      return out
    })(), vec3(0.5))
    material.roughnessNode = skipInNormalsPrePass(stone.roughness, float(1))
    // At the outline the relief is finer across the view than a pixel and breaks into dots: it fades out there.
    material.normalNode = stone.normal(smoothstep(0.08, 0.4, normalViewGeometry.dot(positionViewDirection)))
    material.emissiveNode = skipInNormalsPrePass(Fn(() => {
      const out = vec3(0).toVar()
      const level = tint.w.mul(strength).toVar()
      // How wide a pixel is on the pattern: read outside every branch, as derivatives must be.
      const pixel: N = max(at.dFdx().length(), at.dFdy().length()).toVar()
      If(level.greaterThan(0.001), () => {
        // How thickly the polyps grow here, 0 to 1: along the ridges of a slow noise and in the
        // stone's own pits (stoneLook's pit noise at this scale), a stray few between, fewer underneath.
        const ridge = float(1).sub(smoothstep(0, 0.34, (fastNoise3(at.mul(1.5).add(7.3)) as N).abs()))
        const pit = smoothstep(0.25, 0.7, mx_noise_float(at.mul(1.7 * 3.1).add(31)))
        const up = normalWorldGeometry.y
        const grown = max(ridge.mul(0.7), pit.mul(0.95)).add(0.07).mul(smoothstep(-0.7, 0.4, up).mul(0.75).add(0.25))
        // The centre stone and the Sun are lit over their whole tops, so they are found first.
        const first = smoothstep(CROWN_FROM - 0.05, CROWN_FROM + 0.05, tint.w).toVar()
        const crown = first.mul(smoothstep(0.1, 0.85, up)).mul(0.85)
        // Water takes most of their light on the way to a diver far above, so they burn brighter to the far eye.
        level.mulAssign(first.mul(smoothstep(14, 42, positionView.length())).mul(1.6).add(1))
        const thick = max(grown, crown).toVar()
        /** One size of polyp: a point to a cell, off centre, its size its own, only where they grow thickly enough for it. */
        const colony = (density: number): N => {
          // The cells are bent, or a flat face cuts them in rows.
          const straight = at.mul(density).toVar()
          const cells = straight.add(sin(straight.yzx.mul(0.83)).mul(0.45)).add(sin(straight.zxy.mul(0.37).add(1.7)).mul(0.9)).toVar(), cell = cells.floor()
          const h = sin(cell.dot(vec3(127.1, 311.7, 74.7))).mul(43758.5453).fract().toVar()
          const h2 = h.mul(61.7).fract().toVar()
          const off = cells.fract().sub(0.5).sub(vec3(h, h2, h.mul(113.3).fract()).sub(0.5).mul(0.4)).length()
          // It shrinks away as the colony thins, so a colony has no edge.
          const here = h.mul(29.3).fract().toVar()
          const size = h2.mul(POLYPS.spread).add(POLYPS.least).mul(smoothstep(here.sub(0.12), here.add(0.12), thick)).add(0.0001)
          const point = float(1).sub(smoothstep(size.mul(0.35), size, off))
          // Each opens and closes in its own slow time, so a stone never pulses as one.
          const open = sin(time.mul(h2.mul(0.3).add(0.2)).add(h.mul(6.2832))).mul(0.2).add(0.8)
          // Smaller than a pixel they would sparkle: they run into what a field of them comes to.
          return mix(point.mul(open).mul(POLYPS.core), thick.mul(POLYPS.mean), smoothstep(0.3, 0.8, pixel.mul(density)))
        }
        const hour = nightBloomNode.add(float(1).sub(nightVisNode).mul(POLYPS.dayLift))
        out.assign(tint.xyz.mul(colony(POLYPS.cells).add(colony(POLYPS.fine).mul(POLYPS.fineShare))).mul(level).mul(hour))
      })
      return out
    })(), vec3(0))
    applyCurve(material, 'instance')
    return material
  }

  /** The dark where a stone meets the sand: the light it keeps off the bed close to its foot. */
  private buildContactMaterial(): THREE.MeshBasicNodeMaterial {
    const material = new THREE.MeshBasicNodeMaterial({ name: 'Sky floor contact', color: 0x000000, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 })
    const out: N = attribute('floorShade', 'float')
    const fall: N = float(1).sub(smoothstep(CONTACT.foot / CONTACT.reach, 1, out))
    material.opacityNode = fall.mul(fall).mul(CONTACT.dark)
    applyCurve(material)
    return material
  }

  /** Every batch, holding at least one instance, for the covered warm up: the group is hidden until the camera is near. */
  warmMeshes(): THREE.Mesh[] {
    const all = [...this.stones, this.near, this.far]
    this.m.makeScale(0, 0, 0)
    for (const batch of all) {
      if (batch.count > 0) continue
      batch.setMatrixAt(0, this.m)
      batch.instanceMatrix.needsUpdate = true
      batch.count = 1
    }
    const contact = this.contact.geometry
    if (contact.drawRange.count === 0) contact.setDrawRange(0, CONTACT_CORNERS)
    return [...all, this.contact, this.lights.warmMesh()]
  }

  /** Lay the floor at a site of a world, or take it up with null. */
  place(site: SkyFloorSite | null, world: SkyFloorWorld | null, radius: number): void {
    this.site = site
    this.world = world
    this.radius = radius
    this.detail = -1
    for (const batch of this.stones) batch.count = 0
    this.contact.geometry.setDrawRange(0, 0)
    this.near.count = 0
    this.far.count = 0
    this.placed.length = 0
    if (!site || !world) { this.group.visible = false; this.lights.hide(); return }
    this.group.position.set(site.x, 0, site.z)
    this.group.updateMatrix()
    this.group.updateMatrixWorld(true)
    markStaticCurveTree(this.group)
  }

  private get contactAt(): THREE.BufferAttribute { return this.contact.geometry.getAttribute('position') as THREE.BufferAttribute }

  /** How far the floor reaches from its centre: the horizon ring and the shelf outside it. */
  static reach(radius: number): number { return radius * (1 + BELOW_HORIZON_SHELF) + 3 }

  private layChart(detail: number): void {
    const site = this.site!, world = this.world!
    const knobs = chartKnobs(this.radius, world.seed, detail)
    const rand = mulberry(world.seed ^ 0x77c1)
    const n = Math.min(knobs.length, KNOB_CAPACITY)
    for (let i = 0; i < n; i++) {
      const k = knobs[i]
      const y = world.heightAt(site.x + k.x, site.z + k.z)
      this.q.setFromAxisAngle(this.v.set(0, 1, 0), rand() * Math.PI * 2)
      const wide = k.size * (0.9 + rand() * 0.25)
      this.m.compose(this.v.set(k.x, y - k.size * 0.66 * SUNK, k.z), this.q, this.s.set(wide, k.size, wide * (0.85 + rand() * 0.3)).divideScalar(CORAL_RADIUS))
      this.near.setMatrixAt(i, this.m)
    }
    this.near.count = n
    this.far.count = n
    this.near.instanceMatrix.needsUpdate = true
    this.detail = detail
  }

  /**
   * Once a frame. Places the stones for the room clock while the camera is near enough to see them.
   * `sea` is the sea's level now, which glides to the settled one.
   */
  update(camera: THREE.Vector3, sea: number): void {
    const site = this.site, world = this.world
    const on = site !== null && world !== null, whole = skyFloorDrawn.value > 0
    // The world tile wraps: draw the copy of the floor nearest the camera.
    const dx = on ? wrapCoord(site.x - camera.x, world.size) : 0, dz = on ? wrapCoord(site.z - camera.z, world.size) : 0
    const distance = on ? Math.hypot(dx, dz, camera.y - site.y) : Infinity
    const gx = camera.x + dx, gz = camera.z + dz
    if (on) this.lights.update(gx, world.heightAt(site.x, site.z) + STONE_RADIUS.home * 0.5 * skyFloorStoneScale.value, gz, sea, world.seed, Math.hypot(dx, dz, Math.max(0, camera.y - sea)), dayNow())
    const visible = on && camera.y <= world.sea && distance < FLOOR_FAR
    if (this.group.visible !== visible) this.group.visible = visible
    if (!visible) return
    if (this.group.position.x !== gx || this.group.position.z !== gz) {
      this.group.position.set(gx, 0, gz)
      this.group.updateMatrix()
      this.group.updateMatrixWorld(true)
    }
    const detail = skyFloorDetail.value >= 1 ? 1 : 0
    if (detail !== this.detail) this.layChart(detail)
    const near = distance < CHART_NEAR
    this.near.visible = whole && near
    this.far.visible = whole && !near
    const stones = stonesAt(world.recipe, { x: site.x, z: site.z, size: world.size }, this.radius, this.placed)
    const scale = skyFloorStoneScale.value
    const n = whole ? Math.min(stones.length, MAX_STONES) : 1 // The centre stone is the first.
    for (const batch of this.stones) batch.count = 0
    const contactAt = this.contactAt, bedAt = (x: number, z: number): number => world.heightAt(site.x + x, site.z + z)
    for (let i = 0; i < n; i++) {
      const st = stones[i]
      const r = st.radius * scale
      const flat = st.kind === 'home' ? 0.5 : 1
      const which = outlineOf(st), batch = this.stones[which], slot = batch.count++
      const bed = bedAt(st.x, st.z)
      // Rolled, not slid: its turn is its distance travelled over its radius, on each axis.
      if (st.kind === 'home') this.q.identity()
      else {
        this.q.setFromAxisAngle(this.v.set(0, 0, 1), -st.x / r)
        this.q.premultiply(this.qx.setFromAxisAngle(this.v.set(1, 0, 0), st.z / r))
      }
      this.m.compose(this.v.set(st.x, 0, st.z), this.q, this.s.set(r, r * flat, r))
      // No outline is a ball, so how far it reaches down depends on how it lies: the same share of its height is always in the sand.
      const e = this.m.elements, hull = this.hull[which]
      let low = Infinity, high = -Infinity
      for (let k = 0; k < hull.length; k += 3) {
        const y = e[1] * hull[k] + e[5] * hull[k + 1] + e[9] * hull[k + 2]
        if (y < low) low = y
        if (y > high) high = y
      }
      e[13] = bed - low - (high - low) * STONE_SUNK
      batch.setMatrixAt(slot, this.m)
      this.stoneTint[which].setXYZW(slot, st.tint[0], st.tint[1], st.tint[2], st.glow)
      drapeContact(contactAt.array as Float32Array, i, st.x, st.z, r * CONTACT.reach, bedAt)
    }
    this.contact.geometry.setDrawRange(0, n * CONTACT_CORNERS)
    contactAt.needsUpdate = true
    for (let k = 0; k < STONE_OUTLINES; k++) {
      this.stones[k].instanceMatrix.needsUpdate = true
      this.stoneTint[k].needsUpdate = true
    }
  }

  dispose(): void {
    this.group.parent?.remove(this.group)
    unregisterAcrossWater(this.contact)
    this.lights.dispose()
    for (const batch of [...this.stones, this.near, this.far]) { batch.geometry.dispose(); batch.dispose() }
    this.contact.geometry.dispose()
    this.stoneMaterial.dispose(); this.contactMaterial.dispose(); this.coralMaterial.dispose()
  }
}
