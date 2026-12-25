/**
 * The whales' sky floor (issue #1089): what is drawn.
 *
 * Two instanced draws at a time. The marker stones (one draw, a material of their own) are placed every
 * frame from the ephemeris while the camera is near. The fixed coral chart is placed once per
 * world, in a near shape and a far one, switched by distance (discrete levels of detail,
 * docs/PERFORMANCE-STANDARDS.md), in the reef's own coral material.
 *
 * Everything is opaque, so it is drawn before the water and takes the surface's refraction, tint
 * and depth absorption like the bed it lies on. Nothing here is transparent; a halo added later
 * must register with registerAcrossWater (src/world/water/acrossSurface.ts).
 *
 * A look only: no collider. A stone that moves must never push or pin a vehicle (AGENTS.md,
 * "nothing but physics moves a player").
 */
import * as THREE from 'three/webgpu'
import { Fn, If, abs, attribute, float, instanceIndex, positionGeometry, renderGroup, smoothstep, uniform, vec3 } from 'three/tsl'
import { wrapCoord } from '../../../../shared/wrap'
import { skyFloorDetail, skyFloorDrawn, skyFloorGlow, skyFloorStoneScale } from '../../../../shared/skyFloorParams'
import { skipInNormalsPrePass } from '../../../core/prePassSkip'
import { fastNoise3 } from '../../../core/shaderF16'
import { applyCurve, markStaticCurveTree } from '../../curve'
import { freezeMatrix } from '../../staticMatrix'
import { createOpaqueStoneMaterial, stoneLook } from '../../terrain/BenthicReef'
import { bioSwell, nightBloomNode, nightVisNode } from '../../terrain/bioGlow'
import { useAdaptiveRoughEnvironment } from '../../terrain/vegBlend'
import { BELOW_HORIZON_SHELF, chartKnobs, mulberry } from './layout'
import { CORAL_RADIUS, coralGeometry, stoneGeometry } from './shape'
import type { SkyFloorSite } from './site'
import { MAX_STONES, stonesAt, type Stone } from './stones'

type N = any // TSL node

/** Coral heads drawn in their near shape within this many metres of the floor's centre, and at all within the far one. */
export const CHART_NEAR = 90, FLOOR_FAR = 360
const KNOB_CAPACITY = 320
/** How deep a stone or head sits in the sand, as a share of its height. */
const SUNK = 0.14
/**
 * The light in a stone's cracks. The eye is about seven times less sensitive by day than by night
 * (the sky's auto exposure), so the light is lifted by day to stay readable through the water.
 */
const CRACK = { level: 0.45, dayLift: 1.5 } as const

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
  private readonly stoneMaterial = this.buildStoneMaterial()
  /** The reef's own coral: the same shader and pipeline, so the chart compiles nothing new. */
  private readonly coralMaterial = createOpaqueStoneMaterial({ isPolyp: 1, name: 'benthic-polyp' })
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
    this.stoneTint = new THREE.InstancedBufferAttribute(new Float32Array(MAX_STONES * 4), 4).setUsage(THREE.DynamicDrawUsage)
    const stone = stoneGeometry()
    stone.setAttribute('floorTint', this.stoneTint)
    this.stones = mesh(stone, this.stoneMaterial, MAX_STONES, 'sky-floor-stones')
    this.stones.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
    // The chart's two shapes share one set of matrices.
    this.near = mesh(coralGeometry(false), this.coralMaterial, KNOB_CAPACITY, 'sky-floor-chart-near')
    this.far = mesh(coralGeometry(true), this.coralMaterial, KNOB_CAPACITY, 'sky-floor-chart-far')
    this.far.instanceMatrix = this.near.instanceMatrix
    this.group.visible = false
    freezeMatrix(this.group)
    parent.add(this.group)
    markStaticCurveTree(this.group)
  }

  /**
   * A marker stone: the seabed's weathered stone, paler, with living light in its cracks. The
   * light is small and local, never the whole surface (docs/ART-STYLE.md, #1056). Everything is
   * read at the shape's own coordinates, so it turns with the stone as it rolls.
   */
  private buildStoneMaterial(): THREE.MeshStandardNodeMaterial {
    const material = new THREE.MeshStandardNodeMaterial({ roughness: 0.88, metalness: 0.03 })
    material.name = 'Sky floor stone'
    material.userData.leanFog = 'underwater'
    useAdaptiveRoughEnvironment(material, 0.84)
    const tint: N = attribute('floorTint', 'vec4') // pale colour, light 0..1
    const strength = (uniform(1) as N).setGroup(renderGroup).onRenderUpdate(() => Math.max(0, skyFloorGlow.value))
    const organ: N = (float(instanceIndex) as N).mul(0.6180339887).fract().toVarying('vSkyStone')
    // Each stone its own piece of the pattern. About metres: a marker is 0.4 to 1.9 across its radius.
    const at: N = (positionGeometry as N).mul(1.3).add(organ.mul(23))
    const stone = stoneLook(at, { scale: 1.7, relief: 1.1, bedding: 0, silt: 0.45 })
    material.colorNode = skipInNormalsPrePass(Fn(() => {
      const out = vec3(stone.anchor, stone.anchor, stone.anchor).toVar()
      out.assign(stone.paint(tint.xyz))
      return out
    })(), vec3(0.5))
    material.roughnessNode = skipInNormalsPrePass(stone.roughness, float(1))
    material.normalNode = stone.normal()
    material.emissiveNode = skipInNormalsPrePass(Fn(() => {
      const out = vec3(0).toVar()
      const level = tint.w.mul(strength).toVar()
      If(level.greaterThan(0.001), () => {
        // Cracks lie where a slow noise crosses zero: a bright thread in a soft margin.
        const off = abs(fastNoise3(at.mul(0.95).add(7.3)) as N).toVar()
        const thread = float(1).sub(smoothstep(0.012, 0.07, off))
        const margin = float(1).sub(smoothstep(0, 0.3, off))
        const lit = thread.add(margin.mul(margin).mul(0.22)).toVar()
        If(lit.greaterThan(0.001), () => {
          // Slow, and each stone in its own time: never so low that a risen world looks set.
          const rise = (bioSwell(organ, at.y.mul(0.5)) as N).mul(0.3).add(0.7)
          const hour = nightBloomNode.add(float(1).sub(nightVisNode).mul(CRACK.dayLift))
          out.assign(tint.xyz.mul(lit).mul(level).mul(rise).mul(hour).mul(CRACK.level))
        })
      })
      return out
    })(), vec3(0))
    applyCurve(material, 'instance')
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
    this.stoneMaterial.dispose(); this.coralMaterial.dispose()
  }
}
