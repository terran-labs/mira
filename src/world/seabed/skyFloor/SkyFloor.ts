/**
 * The whales' sky floor (issue #1089): what is drawn.
 *
 * Three instanced draws at most, one material. The marker stones (one draw) are placed every
 * frame from the ephemeris while the camera is near. The fixed coral chart is placed once per
 * world, in a near shape and a far one, switched by distance (discrete levels of detail,
 * docs/PERFORMANCE-STANDARDS.md).
 *
 * Everything is opaque, so it is drawn before the water and takes the surface's refraction, tint
 * and depth absorption like the bed it lies on. Nothing here is transparent; a halo added later
 * must register with registerAcrossWater (src/world/water/acrossSurface.ts).
 *
 * A look only: no collider. A stone that moves must never push or pin a vehicle (AGENTS.md,
 * "nothing but physics moves a player").
 */
import * as THREE from 'three/webgpu'
import { attribute, positionGeometry, renderGroup, uniform, vec3 } from 'three/tsl'
import { wrapCoord } from '../../../../shared/wrap'
import { skyFloorDetail, skyFloorDrawn, skyFloorGlow, skyFloorStoneScale } from '../../../../shared/skyFloorParams'
import { skipInNormalsPrePass } from '../../../core/prePassSkip'
import { fastNoise3 } from '../../../core/shaderF16'
import { applyCurve, markStaticCurveTree } from '../../curve'
import { freezeMatrix } from '../../staticMatrix'
import { nightBloomNode } from '../../terrain/bioGlow'
import { BELOW_HORIZON_SHELF, chartKnobs, mulberry } from './layout'
import { coralGeometry, stoneGeometry } from './shape'
import type { SkyFloorSite } from './site'
import { MAX_STONES, stonesAt, type Stone } from './stones'

type N = any // TSL node

/** Coral heads drawn in their near shape within this many metres of the floor's centre, and at all within the far one. */
export const CHART_NEAR = 90, FLOOR_FAR = 360
const KNOB_CAPACITY = 320
/** How deep a stone or head sits in the sand, as a share of its height. */
const SUNK = 0.14

export interface SkyFloorWorld {
  seed: number
  size: number
  recipe: string
  heightAt(x: number, z: number): number
}

export class SkyFloor {
  readonly group = new THREE.Group()
  readonly stones: THREE.InstancedMesh
  readonly near: THREE.InstancedMesh
  readonly far: THREE.InstancedMesh
  /** The stones as last placed, for anything that wants to stand at one (a carrier, a lesson). */
  readonly placed: Stone[] = []
  private readonly material: THREE.MeshStandardNodeMaterial
  private readonly stoneTint: THREE.InstancedBufferAttribute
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
    this.material = this.buildMaterial()
    const tint = (count: number, usage: THREE.Usage) => new THREE.InstancedBufferAttribute(new Float32Array(count * 4), 4).setUsage(usage)
    const mesh = (geometry: THREE.BufferGeometry, count: number, name: string, tintAttribute: THREE.InstancedBufferAttribute) => {
      geometry.setAttribute('floorTint', tintAttribute)
      const out = new THREE.InstancedMesh(geometry, this.material, count)
      out.name = name
      out.count = 0
      out.frustumCulled = false
      out.castShadow = false
      out.receiveShadow = false
      freezeMatrix(out)
      this.group.add(out)
      return out
    }
    this.stoneTint = tint(MAX_STONES, THREE.DynamicDrawUsage)
    this.stones = mesh(stoneGeometry(), MAX_STONES, 'sky-floor-stones', this.stoneTint)
    this.stones.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
    // The chart's two shapes share one set of matrices and tints.
    const knobTint = tint(KNOB_CAPACITY, THREE.StaticDrawUsage)
    this.near = mesh(coralGeometry(false), KNOB_CAPACITY, 'sky-floor-chart-near', knobTint)
    this.far = mesh(coralGeometry(true), KNOB_CAPACITY, 'sky-floor-chart-far', knobTint)
    this.far.instanceMatrix = this.near.instanceMatrix
    this.group.visible = false
    freezeMatrix(this.group)
    parent.add(this.group)
    markStaticCurveTree(this.group)
  }

  private buildMaterial(): THREE.MeshStandardNodeMaterial {
    const material = new THREE.MeshStandardNodeMaterial({ roughness: 0.84, metalness: 0 })
    material.name = 'Sky floor'
    material.userData.leanFog = 'underwater'
    const tint: N = attribute('floorTint', 'vec4') // pale colour, glow 0..1
    const glow = (uniform(1) as N).setGroup(renderGroup).onRenderUpdate(() => Math.max(0, skyFloorGlow.value))
    // A faint mottle that rides with the stone as it rolls: the shape's own coordinates, not the world's.
    const mottle = (fastNoise3((positionGeometry as N).mul(3.1).add(tint.xyz.mul(37))) as N).mul(0.5).add(0.5)
    const colour = tint.xyz.mul(mottle.mul(0.22).add(0.86))
    material.colorNode = skipInNormalsPrePass(colour, vec3(0.5))
    // Living glow (docs/ART-STYLE.md): dim and steady, never pulsing together. Not for the night
    // only: the floor lies on the deep plain where no daylight reaches (site.ts), and its own light
    // is what a diver finds it by. Brighter after dark with every other glow in the sea.
    material.emissiveNode = skipInNormalsPrePass(colour.mul(tint.w).mul(glow).mul(nightBloomNode).mul(0.3), vec3(0))
    applyCurve(material)
    return material
  }

  /** Lay the floor at a site of a world, or take it up with null. */
  place(site: SkyFloorSite | null, world: SkyFloorWorld | null, radius: number): void {
    this.site = site
    this.world = world
    this.radius = radius
    this.detail = -1
    this.stones.count = 0
    this.near.count = 0
    this.far.count = 0
    this.placed.length = 0
    if (!site || !world) { this.group.visible = false; return }
    this.group.position.set(site.x, 0, site.z)
    this.group.updateMatrix()
    this.group.updateMatrixWorld(true)
    markStaticCurveTree(this.group)
  }

  /** How far the floor reaches from its centre: the horizon ring and the shelf outside it. */
  static reach(radius: number): number { return radius * (1 + BELOW_HORIZON_SHELF) + 3 }

  private layChart(detail: number): void {
    const site = this.site!, world = this.world!
    const knobs = chartKnobs(this.radius, world.seed, detail)
    const rand = mulberry(world.seed ^ 0x77c1)
    const tint = this.near.geometry.getAttribute('floorTint') as THREE.InstancedBufferAttribute
    const n = Math.min(knobs.length, KNOB_CAPACITY)
    for (let i = 0; i < n; i++) {
      const k = knobs[i]
      const y = world.heightAt(site.x + k.x, site.z + k.z)
      this.q.setFromAxisAngle(this.v.set(0, 1, 0), rand() * Math.PI * 2)
      const wide = k.size * (0.9 + rand() * 0.25)
      this.m.compose(this.v.set(k.x, y - k.size * 0.66 * SUNK, k.z), this.q, this.s.set(wide, k.size, wide * (0.85 + rand() * 0.3)))
      this.near.setMatrixAt(i, this.m)
      // Pale coral: bone to a breath of rose or sea green, head by head.
      const warm = rand(), shade = 0.72 + rand() * 0.14
      // Each head a little light of its own, none quite alike, so the chart can be read in the dark.
      tint.setXYZW(i, shade * (1 + 0.04 * warm), shade * (0.97 + 0.03 * (1 - warm)), shade * (0.9 + 0.06 * (1 - warm)), (k.part === 'north' ? 0.3 : 0.1) + rand() * 0.08)
    }
    this.near.count = n
    this.far.count = n
    this.near.instanceMatrix.needsUpdate = true
    tint.needsUpdate = true
    this.detail = detail
  }

  /** Once a frame. Places the stones for the room clock while the camera is near enough to see them. */
  update(camera: THREE.Vector3): void {
    const site = this.site, world = this.world
    const on = site !== null && world !== null && skyFloorDrawn.value > 0
    // The world tile wraps: draw the copy of the floor nearest the camera.
    const dx = on ? wrapCoord(site.x - camera.x, world.size) : 0, dz = on ? wrapCoord(site.z - camera.z, world.size) : 0
    const distance = Math.hypot(dx, dz)
    const visible = on && distance < FLOOR_FAR
    if (this.group.visible !== visible) this.group.visible = visible
    if (!visible) return
    const gx = camera.x + dx, gz = camera.z + dz
    if (this.group.position.x !== gx || this.group.position.z !== gz) {
      this.group.position.set(gx, 0, gz)
      this.group.updateMatrix()
      this.group.updateMatrixWorld(true)
    }
    const detail = skyFloorDetail.value >= 1 ? 1 : 0
    if (detail !== this.detail) this.layChart(detail)
    const near = distance < CHART_NEAR
    this.near.visible = near
    this.far.visible = !near
    const stones = stonesAt(world.recipe, { x: site.x, z: site.z, size: world.size }, this.radius, this.placed)
    const scale = skyFloorStoneScale.value
    for (let i = 0; i < stones.length && i < MAX_STONES; i++) {
      const st = stones[i]
      const r = st.radius * scale
      const flat = st.kind === 'home' ? 0.5 : 1
      const y = world.heightAt(site.x + st.x, site.z + st.z) + r * 0.92 * flat * (1 - 2 * SUNK)
      // Rolled, not slid: its turn is its distance travelled over its radius, on each axis.
      if (st.kind === 'home') this.q.identity()
      else {
        this.q.setFromAxisAngle(this.v.set(0, 0, 1), -st.x / r)
        this.q.premultiply(this.qx.setFromAxisAngle(this.v.set(1, 0, 0), st.z / r))
      }
      this.m.compose(this.v.set(st.x, y, st.z), this.q, this.s.set(r, r * flat, r))
      this.stones.setMatrixAt(i, this.m)
      this.stoneTint.setXYZW(i, st.tint[0], st.tint[1], st.tint[2], st.glow)
    }
    this.stones.count = Math.min(stones.length, MAX_STONES)
    this.stones.instanceMatrix.needsUpdate = true
    this.stoneTint.needsUpdate = true
  }

  dispose(): void {
    this.group.parent?.remove(this.group)
    this.stones.geometry.dispose(); this.near.geometry.dispose(); this.far.geometry.dispose()
    this.stones.dispose(); this.near.dispose(); this.far.dispose()
    this.material.dispose()
  }
}
