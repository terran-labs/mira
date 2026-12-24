import { InstancedBufferAttribute, InstancedBufferGeometry, Mesh, PlaneGeometry, Scene } from 'three/webgpu'
import type { System } from '../core/Game'
import { qualityBudget } from '../core/quality'
import { PARTICLE_SHARES, flameBody, flameHeight, flameTurbulence, particleBudget, windX, windZ } from './params'
import { windDrift } from '../world/weather'
import { retire } from '../core/retire'
import { registerAcrossWater, unregisterAcrossWater } from '../world/water/acrossSurface'
import {
  acquireLavaParticleMaterial, createLavaParticleState, releaseLavaParticleMaterial,
  type LavaParticleKind, type LavaParticleMaterial,
} from './lavaParticleMaterials'

export type VentKind = LavaParticleKind
export interface VentOptions { kind: VentKind; radius: number; height: number; intensity: number }
interface Vent extends VentOptions { x: number; y: number; z: number; birth: number }
/** Stable integer hash for repeatable particle placement, independent of frame rate. */
function seed(i: number) { let n = Math.imul(i + 1, 0x45d9f3b); n = Math.imul(n ^ n >>> 16, 0x45d9f3b); return ((n ^ n >>> 16) >>> 0) / 4294967296 }

export class Emitters implements System {
  private readonly vents: Vent[] = []
  private readonly materials = new Map<VentKind, LavaParticleMaterial>()
  private readonly meshes: Mesh<InstancedBufferGeometry, LavaParticleMaterial>[] = []
  private readonly state = createLavaParticleState(0)
  private dirty = false
  private budget = -1
  private disposed = false
  /** At most 48 particles per vent, 2400 globally by default, and three draws. */
  particleCount = 0
  get ventCount() { return this.vents.length }
  constructor(private readonly scene: Scene) {}
  addVent(position: { x: number; y: number; z: number }, options: VentOptions) {
    if (this.disposed) return
    if (!Number.isFinite(position.x) || !Number.isFinite(position.y) || !Number.isFinite(position.z) ||
        !Number.isFinite(options.radius) || !Number.isFinite(options.height) || !Number.isFinite(options.intensity)) throw new Error('Vent values must be finite')
    if (options.radius <= 0 || options.height <= 0 || options.intensity < 0) throw new Error('Invalid vent dimensions')
    this.vents.push({ ...options, ...position, birth: this.state.clock }); this.dirty = true; this.cachedNear = null; this.lastNearX = NaN
  }
  private release() {
    for (const mesh of this.meshes) { unregisterAcrossWater(mesh); this.scene.remove(mesh); mesh.geometry.dispose(); retire(mesh) }
    this.meshes.length = 0; this.particleCount = 0
  }
  clear() { this.vents.length = 0; this.release(); this.dirty = false; this.cachedNear = null; this.lastNearX = NaN }
  private rebuild(budget: number) {
    this.release()
    this.budget = budget
    // Equal allocation avoids starving late vents when the budget is reduced on phones.
    const perVent = Math.min(48, Math.floor(this.budget / Math.max(1, this.vents.length)))
    for (const kind of ['flame', 'embers', 'smoke'] as const) {
      let activeVents = 0
      for (let vi = 0; vi < this.vents.length; vi++) {
        const vent = this.vents[vi]
        if (vent.kind === kind && vent.intensity !== 0) activeVents++
      }
      const count = activeVents * perVent
      if (!count) continue
      const slotA = new Float32Array(count * 4)
      const slotB = new Float32Array(count * 4)
      const slotC = new Float32Array(count * 2)
      let a4 = 0, b4 = 0, c2 = 0
      for (let index = 0; index < this.vents.length; index++) {
        const vent = this.vents[index]
        if (vent.kind !== kind || vent.intensity === 0) continue
        const intensity = Math.min(vent.intensity, 4)
        const baseSeed = index * 48
        for (let i = 0; i < perVent; i++) {
          slotA[a4++] = vent.x; slotA[a4++] = vent.y; slotA[a4++] = vent.z; slotA[a4++] = vent.birth
          slotB[b4++] = vent.radius; slotB[b4++] = vent.height; slotB[b4++] = intensity; slotB[b4++] = seed(baseSeed + i)
          slotC[c2++] = seed(baseSeed + i + 10007); slotC[c2++] = 0
        }
      }
      const plane = new PlaneGeometry(1, 1)
      // Flames stand on their lower edge (sprites.ts uprightQuad); embers and smoke are centred sprites.
      if (kind === 'flame') plane.translate(0, 0.5, 0)
      const geometry = new InstancedBufferGeometry().copy(plane as unknown as InstancedBufferGeometry)
      plane.dispose(); geometry.instanceCount = count
      geometry.setAttribute('lavaSlotA', new InstancedBufferAttribute(slotA, 4))
      geometry.setAttribute('lavaSlotB', new InstancedBufferAttribute(slotB, 4))
      geometry.setAttribute('lavaSlotC', new InstancedBufferAttribute(slotC, 2))
      const material = this.material(kind)
      const mesh = new Mesh(geometry, material)
      // The vertex shader moves particles outside the base quad's CPU bounds.
      mesh.name = `lava-vent-${kind}`
      mesh.userData.lavaParticle = this.state
      mesh.frustumCulled = false; mesh.renderOrder = kind === 'smoke' ? 2 : 1
      registerAcrossWater(mesh, 'above')
      this.scene.add(mesh); this.meshes.push(mesh); this.particleCount += count
    }
    this.dirty = false
  }
  private material(kind: VentKind): LavaParticleMaterial {
    const cached = this.materials.get(kind)
    if (cached) return cached
    const material = acquireLavaParticleMaterial(kind)
    this.materials.set(kind, material)
    return material
  }
  /** Where the wind is sampled: the vent nearest this point (the camera), set by the owner. */
  readonly listener = { x: 0, y: 0, z: 0 }
  private readonly drift = { x: 0, y: 0, z: 0 }
  private cachedNear: Vent | null = null
  private lastNearX = NaN
  private lastNearZ = NaN
  prepareBatches(): void {
    if (this.disposed || !this.vents.length) return
    const rawBudget = Math.min(particleBudget.value, qualityBudget().particles)
    const budget = Number.isFinite(rawBudget) ? Math.max(0, Math.floor(rawBudget * PARTICLE_SHARES.vents)) : 0
    if (this.dirty || budget !== this.budget) this.rebuild(budget)
  }
  update(dt: number) {
    if (this.disposed) return
    if (this.vents.length === 0 && !this.dirty && this.meshes.length === 0) return
    // The weather's wind at the vent nearest the camera (one sample: all vents share one
    // uniform, and the nearest is the one that is seen), plus the old lava.windX and windZ
    // sliders as an offset so saved worlds keep their lean.
    const lx = Number.isFinite(this.listener.x) ? this.listener.x : 0
    const ly = Number.isFinite(this.listener.y) ? this.listener.y : 0
    const lz = Number.isFinite(this.listener.z) ? this.listener.z : 0
    const ldx = lx - this.lastNearX, ldz = lz - this.lastNearZ
    if (!(ldx * ldx + ldz * ldz < 16)) {
      this.lastNearX = lx
      this.lastNearZ = lz
      let near: Vent | null = null, best = Infinity
      for (let i = 0; i < this.vents.length; i++) {
        const v = this.vents[i]
        const dx = v.x - lx, dz = v.z - lz, d = dx * dx + dz * dz
        if (d < best) { best = d; near = v }
      }
      this.cachedNear = near
    }
    const at = this.cachedNear
    windDrift(at ? at.x : lx, at ? at.y : ly, at ? at.z : lz, this.drift)
    const safeDt = Number.isFinite(dt) && dt > 0 ? dt : 0
    this.state.clock += safeDt
    this.state.wind.set(
      (Number.isFinite(this.drift.x) ? this.drift.x : 0) + windX.value,
      (Number.isFinite(this.drift.z) ? this.drift.z : 0) + windZ.value,
    )
    this.state.tall = flameHeight.value
    this.state.turbulence = flameTurbulence.value
    this.state.body = flameBody.value
    this.prepareBatches()
  }
  dispose() {
    if (this.disposed) return
    this.disposed = true
    this.clear()
    for (const kind of this.materials.keys()) releaseLavaParticleMaterial(kind)
    this.materials.clear()
  }
}
