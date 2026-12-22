/**
 * Life over open lava (issue 160: the owner called the earlier flames, small plain cones in one
 * orange, unacceptably poor). Four layers, all from one set of seeds:
 *
 *  - Fires: upright quads that turn to the camera about the vertical, each one thin layer of
 *    glowing gas (material.ts flameWisp; issue 210 replaced the teardrop tongues, which read as
 *    stickers). They stand close together, so a fire is many soft layers adding up. A few are
 *    great fires, twice the size.
 *  - Fire lines: wide, low curtains of uneven height, the fire that runs along a crack.
 *  - Embers and sparks: pinpoints that cool from yellow white to dull red as they rise and curl
 *    in the heat, and sparks that hop where the lava laps the shore and pop over open lava.
 *  - Veils of smoke along the edge, lit orange from below.
 *
 * Shares its three compiled NodeMaterials (`lava-flame`, `lava-embers`, `lava-smoke`) with
 * Emitters.ts via lavaParticleMaterials.ts so Volcanic worlds compile 3 pipelines instead of 6.
 */
import * as T from 'three/webgpu'
import type { System } from '../core/Game'
import { qualityBudget } from '../core/quality'
import { retire } from '../core/retire'
import { NO_BED, type WaterBed } from '../world/water/bed'
import { applyCurve } from '../world/curve'
import { registerAcrossWater, unregisterAcrossWater } from '../world/water/acrossSurface'
import type { WaveField } from '../world/water/surface'
import { PARTICLE_SHARES, flameBody, flameHeight, flameTurbulence, lavaEmbers, lavaFire, particleBudget, windX, windZ } from './params'
import {
  acquireLavaParticleMaterial, createLavaParticleState, releaseLavaParticleMaterial,
} from './lavaParticleMaterials'

/** Largest batch: the ambient share of the largest budget. */
export const AMBIENT_CAPACITY = Math.floor(4800 * PARTICLE_SHARES.ambient)
/**
 * Shares of the seeds, as upper bounds on a seed's fourth value: great flames, tongues, fire
 * lines, embers, sparks, and the rest smoke wisps.
 */
const KIND = { great: 0.05, tongue: 0.38, line: 0.5, ember: 0.84, spark: 0.93 } as const

/** Particles to draw for a total lava budget and the two amount sliders, never above the ambient share. */
export function ambientCount(budget: number, fire = 1, embers = 1): number {
  const safeBudget = Number.isFinite(budget) ? Math.max(0, budget) : 0
  const safeFire = Number.isFinite(fire) ? Math.max(0, fire) : 0
  const safeEmbers = Number.isFinite(embers) ? Math.max(0, embers) : 0
  const share = Math.floor(safeBudget * PARTICLE_SHARES.ambient)
  const amount = Math.max(0, Math.min(1, (safeFire + safeEmbers) / 2))
  return Math.min(AMBIENT_CAPACITY, share, Math.floor(share * amount))
}

function attachAmbientSlots(geometry: T.InstancedBufferGeometry, seeds: number[]): void {
  const count = seeds.length >> 2
  geometry.setAttribute('lavaSlotA', new T.InstancedBufferAttribute(new Float32Array(seeds), 4))
  geometry.setAttribute('lavaSlotB', new T.InstancedBufferAttribute(new Float32Array(count * 4), 4))
  geometry.setAttribute('lavaSlotC', new T.InstancedBufferAttribute(new Float32Array(count * 2), 2))
  geometry.instanceCount = 0
}

export class LavaAmbient implements System {
  readonly glow: T.Mesh<T.InstancedBufferGeometry, T.SpriteNodeMaterial>
  readonly smoke: T.Mesh<T.InstancedBufferGeometry, T.SpriteNodeMaterial>
  /** Upright flames that turn to the camera about the vertical only. */
  readonly flames: T.Mesh<T.InstancedBufferGeometry, T.MeshBasicNodeMaterial>
  private readonly state = createLavaParticleState(1)
  private readonly flamePrefix = new Uint16Array(AMBIENT_CAPACITY + 1)
  private readonly glowPrefix = new Uint16Array(AMBIENT_CAPACITY + 1)
  private readonly smokePrefix = new Uint16Array(AMBIENT_CAPACITY + 1)
  private totalCount = 0
  private lastFlameCount = 0
  private lastGlowCount = 0
  private lastSmokeCount = 0
  private wasEmptySwell = true
  private disposed = false
  on = false

  constructor(private readonly scene: T.Scene) {
    const plane = new T.PlaneGeometry(1, 1)
    const g = new T.InstancedBufferGeometry().copy(plane as unknown as T.InstancedBufferGeometry)
    const flamePlane = new T.PlaneGeometry(1, 1)
    flamePlane.translate(0, 0.5, 0)
    const flameGeometry = new T.InstancedBufferGeometry().copy(flamePlane as unknown as T.InstancedBufferGeometry)
    plane.dispose()
    flamePlane.dispose()
    // Partition seeds by particle kind so each of the 3 meshes draws only its own live
    // instances instead of scaling 50-93% of instances to zero in the vertex shader.
    const flameList: number[] = []
    const glowList: number[] = []
    const smokeList: number[] = []
    let s = 4093
    const next = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296)
    for (let i = 0; i < AMBIENT_CAPACITY; i++) {
      const a = next(), b = next(), c = next(), d = next()
      if (d < KIND.line) flameList.push(a, b, c, d)
      else if (d < KIND.spark) glowList.push(a, b, c, d)
      else smokeList.push(a, b, c, d)
      this.flamePrefix[i + 1] = flameList.length >> 2
      this.glowPrefix[i + 1] = glowList.length >> 2
      this.smokePrefix[i + 1] = smokeList.length >> 2
    }
    const smokeGeometry = g.clone()
    attachAmbientSlots(flameGeometry, flameList)
    attachAmbientSlots(g, glowList)
    attachAmbientSlots(smokeGeometry, smokeList)

    this.flames = new T.Mesh(flameGeometry, acquireLavaParticleMaterial('flame') as T.MeshBasicNodeMaterial)
    this.glow = new T.Mesh(g, acquireLavaParticleMaterial('embers') as T.SpriteNodeMaterial)
    this.smoke = new T.Mesh(smokeGeometry, acquireLavaParticleMaterial('smoke') as T.SpriteNodeMaterial)

    for (const [mesh, name, order] of [[this.flames, 'lava-flames', 1], [this.glow, 'lava-ambient', 2], [this.smoke, 'lava-ambient-smoke', 3]] as const) {
      mesh.name = name
      mesh.userData.lavaParticle = this.state
      mesh.frustumCulled = false
      mesh.renderOrder = order
      mesh.visible = false
      applyCurve(mesh.material)
      // Over the lava, never under water: drawn after the water, and before it while the camera
      // is under water, like the vents' flames (Emitters.ts; #736).
      registerAcrossWater(mesh, 'above')
      scene.add(mesh)
    }
  }

  setBed(bed: WaterBed | null): void {
    this.state.bedTexture = bed?.texture ?? NO_BED
    const size = bed && Number.isFinite(bed.size) && bed.size > 0 ? bed.size : 2048
    const width = (bed?.texture?.image as { width?: number } | undefined)?.width ?? 0
    const halfTexel = bed && Number.isFinite(width) && width > 0 ? 0.5 / width : 0
    const ref = bed && Number.isFinite(bed.reference) ? bed.reference : 0
    this.state.bedFrame.set(1 / size, halfTexel, ref)
  }

  prepareBatches(active: boolean): void {
    if (this.disposed) return
    if (!active && this.totalCount === 0) return
    const budget = active ? Math.min(particleBudget.value, qualityBudget().particles) : 0
    const count = active ? ambientCount(budget, lavaFire.value, lavaEmbers.value) : 0
    if (count === 0 && this.totalCount === 0) return
    this.totalCount = count
    const flameCount = count > 0 && lavaFire.value > 0 ? this.flamePrefix[count] : 0
    const glowCount = count > 0 && lavaEmbers.value > 0 ? this.glowPrefix[count] : 0
    const smokeCount = count > 0 && lavaEmbers.value > 0 ? this.smokePrefix[count] : 0
    if (flameCount !== this.lastFlameCount) {
      this.lastFlameCount = flameCount
      this.flames.geometry.instanceCount = flameCount
      this.flames.visible = flameCount > 0
    }
    if (glowCount !== this.lastGlowCount) {
      this.lastGlowCount = glowCount
      this.glow.geometry.instanceCount = glowCount
      this.glow.visible = glowCount > 0
    }
    if (smokeCount !== this.lastSmokeCount) {
      this.lastSmokeCount = smokeCount
      this.smoke.geometry.instanceCount = smokeCount
      this.smoke.visible = smokeCount > 0
    }
  }

  /** Per frame. Drawn while `on` and the sea is lava (`seaActive`): every layer lives on the sea. */
  update(_dt: number, level = 0, dim = 1, wind?: { x: number; z: number }, swell?: WaveField | null, seaActive = true): void {
    if (this.disposed) return
    this.prepareBatches(this.on && seaActive)
    if (this.totalCount === 0) return
    if (swell) {
      this.wasEmptySwell = false
      const comps = swell.components
      for (let i = 0; i < this.state.swell.length; i++) {
        const c = comps[i]
        const kx = c && Number.isFinite(c.kx) ? c.kx : 0
        const kz = c && Number.isFinite(c.kz) ? c.kz : 0
        const phase = c && Number.isFinite(c.phase) ? c.phase : 0
        const amp = c && c.active !== false && Number.isFinite(c.amplitude) ? c.amplitude : 0
        this.state.swell[i].set(kx, kz, phase, amp)
      }
    } else if (!this.wasEmptySwell) {
      this.wasEmptySwell = true
      for (let i = 0; i < this.state.swell.length; i++) this.state.swell[i].set(0, 0, 0, 0)
    }
    this.state.level = Number.isFinite(level) ? level : 0
    this.state.fire = lavaFire.value
    this.state.embers = lavaEmbers.value
    this.state.tall = flameHeight.value
    this.state.turbulence = flameTurbulence.value
    this.state.body = flameBody.value
    this.state.dim = Number.isFinite(dim) ? Math.max(0, dim) : 1
    const wx = wind && Number.isFinite(wind.x) ? wind.x : 0
    const wz = wind && Number.isFinite(wind.z) ? wind.z : 0
    this.state.wind.set(wx + windX.value, wz + windZ.value)
  }

  get count(): number { return this.totalCount }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.on = false
    this.totalCount = 0
    this.state.bedTexture = NO_BED
    for (const mesh of [this.flames, this.glow, this.smoke]) { unregisterAcrossWater(mesh); this.scene.remove(mesh); mesh.geometry.dispose(); retire(mesh) }
    releaseLavaParticleMaterial('flame')
    releaseLavaParticleMaterial('embers')
    releaseLavaParticleMaterial('smoke')
  }
}
