/**
 * The light a firework throws on the ground under it at night, without a light: a soft additive
 * disc made as a grid whose points take the terrain's height when the burst comes, so it lies on
 * hills and in hollows instead of being buried by them (a flat disc at one height shows only on
 * flat ground). A real light would cost every lit pixel of every frame, and the light set is part
 * of every lit material's shader key, for an effect that lasts a few seconds.
 *
 * A pool of SLOTS meshes, the oldest reused. Each is shaped once per burst on the CPU (a few
 * hundred height samples) and fades by a uniform; nothing is uploaded while it fades, and an idle
 * slot is hidden. Grid detail by graphics level.
 */
import * as T from 'three/webgpu'
import type { Game } from '../../core/Game'
import { attachWaterHalf } from '../../world/water/sideOfSurface'
import { createPulseGlowMaterial } from '../pulse'

const SLOTS = 3
/** Grid cells across, by graphics level (0 Minimal, 1 Low and Medium, 2 High and up). */
const CELLS = [8, 14, 22] as const
/** Metres above the ground the glow lies, with a polygon offset, so the terrain does not cut it. */
const LIFT = 0.6
const IDENTITY = new T.Matrix4()
const BLACK = new T.Color(0, 0, 0)

interface Slot {
  mesh: T.InstancedMesh<T.PlaneGeometry, T.MeshBasicNodeMaterial>
  beyond: T.InstancedMesh<T.PlaneGeometry, T.MeshBasicNodeMaterial>
  detachHalf: () => void
  litTint: T.Color
  baseTint: T.Color
  start: number
  seconds: number
  invSeconds: number
}

export class GroundGlow {
  private slots: Slot[] = []
  private material: T.MeshBasicNodeMaterial | null = null
  private cursor = 0
  private clock = 0
  private maxEnd = -Infinity
  private anyVisible = false
  private level = -1

  constructor(private readonly game: Game) {}

  /** Make the pool for a graphics level (the owner calls it when the level changes). */
  build(level: number): void {
    if (level === this.level) return
    this.reset()
    this.level = level
    const cells = CELLS[Math.max(0, Math.min(2, level))]
    if (!this.material) {
      // Share ImpactPulses' exact instanced pulse/glow shader so both compile one native WebGPU pipeline (#151).
      this.material = createPulseGlowMaterial('glow', 'firework ground glow')
    }
    const mat = this.material
    for (let i = 0; i < SLOTS; i++) {
      const geometry = new T.PlaneGeometry(2, 2, cells, cells)
      geometry.rotateX(-Math.PI / 2)
      const existing = this.slots[i]
      if (existing) {
        existing.mesh.geometry.dispose()
        existing.mesh.geometry = geometry
        existing.beyond.geometry = geometry
        continue
      }
      const mesh = new T.InstancedMesh(geometry, mat, 1)
      mesh.setMatrixAt(0, IDENTITY)
      mesh.setColorAt(0, BLACK)
      mesh.instanceColor!.setUsage(T.StreamDrawUsage)
      mesh.frustumCulled = false; mesh.visible = false; mesh.renderOrder = 3
      const beyond = new T.InstancedMesh(geometry, mat, 1)
      beyond.instanceMatrix = mesh.instanceMatrix
      beyond.instanceColor = mesh.instanceColor
      const detachHalf = attachWaterHalf(mesh, beyond, 3)
      this.game.scene.add(mesh)
      this.slots.push({ mesh, beyond, detachHalf, litTint: new T.Color(), baseTint: new T.Color(), start: -Infinity, seconds: 1, invSeconds: 1 })
    }
  }

  /**
   * A glow of `radius` metres centred on (x, z), lying on the ground `heightAt` gives (or flat at
   * `ground` without one), in `color`, fading over `seconds` from `delay` seconds from now.
   */
  emit(x: number, z: number, ground: number, radius: number, color: T.Color, seconds: number, delay: number, heightAt?: (x: number, z: number) => number): void {
    const slot = this.slots[this.cursor]
    if (!slot) return
    if (!Number.isFinite(x) || !Number.isFinite(z) || !Number.isFinite(ground)
      || !Number.isFinite(radius) || !(radius > 0)
      || !Number.isFinite(seconds) || !(seconds > 1e-4)
      || !Number.isFinite(delay)) return
    const safeDelay = Math.max(0, delay)
    this.cursor = (this.cursor + 1) % this.slots.length
    const position = slot.mesh.geometry.getAttribute('position') as T.BufferAttribute
    const arr = position.array as Float32Array
    const n = slot.mesh.geometry.parameters.widthSegments + 1
    const radiusStep = (2 / (n - 1)) * radius
    const xStart = x - radius
    const zStart = z - radius
    const flatY = ground + LIFT
    let off = 0
    if (heightAt) {
      for (let row = 0; row < n; row++) {
        const wz = zStart + row * radiusStep
        for (let col = 0; col < n; col++, off += 3) {
          // The grid's own corners are -1..1; place each point on the terrain under it.
          const wx = xStart + col * radiusStep
          const h = heightAt(wx, wz)
          arr[off] = wx
          arr[off + 1] = (Number.isFinite(h) ? h : ground) + LIFT
          arr[off + 2] = wz
        }
      }
    } else {
      for (let row = 0; row < n; row++) {
        const wz = zStart + row * radiusStep
        for (let col = 0; col < n; col++, off += 3) {
          arr[off] = xStart + col * radiusStep
          arr[off + 1] = flatY
          arr[off + 2] = wz
        }
      }
    }
    position.needsUpdate = true
    slot.baseTint.copy(color)
    slot.litTint.setRGB(0, 0, 0)
    slot.mesh.setColorAt(0, BLACK)
    slot.mesh.instanceColor!.needsUpdate = true
    slot.start = this.clock + safeDelay; slot.seconds = seconds; slot.invSeconds = 1 / seconds
    const end = slot.start + seconds
    if (end > this.maxEnd) this.maxEnd = end
    slot.mesh.visible = false
  }

  update(dt: number): void {
    const safeDt = Number.isFinite(dt) && dt > 0 ? Math.min(0.1, dt) : 0
    this.clock += safeDt
    if (this.clock > this.maxEnd && !this.anyVisible) {
      // Idle: every slot's fade is 0, so none may draw. The gear warm-up shows them for its warm
      // draws and puts back what it found; a slot it found shown by another warm draw (and so put
      // back shown) would otherwise draw nothing, in every pass, until the next firework.
      for (let i = 0; i < this.slots.length; i++) if (this.slots[i].mesh.visible) this.slots[i].mesh.visible = false
      return
    }
    let visible = false
    for (let i = 0; i < this.slots.length; i++) {
      const s = this.slots[i]
      const t = (this.clock - s.start) * s.invSeconds
      const on = t >= 0 && t < 1
      s.mesh.visible = on
      if (on) {
        const f = t === 0 ? 1 : (1 - t) ** 1.6
        // Shared pulse material evaluates additive `(instanceColor * sw * hotExposure) * sw`;
        // scaling instanceColor by f * f preserves the exact former `(baseTint * f) * (sw * f)` fade curve.
        const f2 = f * f
        s.litTint.setRGB(s.baseTint.r * f2, s.baseTint.g * f2, s.baseTint.b * f2)
        s.mesh.setColorAt(0, s.litTint)
        s.mesh.instanceColor!.needsUpdate = true
        visible = true
      } else if (s.litTint.r !== 0 || s.litTint.g !== 0 || s.litTint.b !== 0) {
        s.litTint.setRGB(0, 0, 0)
        s.mesh.setColorAt(0, BLACK)
        s.mesh.instanceColor!.needsUpdate = true
      }
    }
    this.anyVisible = visible
  }

  /** Move every glow by (dx, dz), for a world seam. */
  shift(dx: number, dz: number): void {
    if (this.clock >= this.maxEnd) return
    for (let i = 0; i < this.slots.length; i++) {
      const s = this.slots[i]
      if (this.clock >= s.start + s.seconds) continue
      const p = s.mesh.geometry.getAttribute('position') as T.BufferAttribute
      const arr = p.array as Float32Array
      for (let j = 0; j < arr.length; j += 3) { arr[j] += dx; arr[j + 2] += dz }
      p.needsUpdate = true
    }
  }

  reset(): void {
    this.maxEnd = -Infinity
    this.anyVisible = false
    for (let i = 0; i < this.slots.length; i++) {
      const s = this.slots[i]
      s.start = -Infinity; s.litTint.setRGB(0, 0, 0); s.mesh.setColorAt(0, BLACK); s.mesh.instanceColor!.needsUpdate = true; s.mesh.visible = false
    }
  }

  /** Every slot's meshes, hidden until a burst: drawn under the world entry's cover (Game.precompile). */
  *precompileMeshes(): Iterable<T.Mesh> { for (const s of this.slots) { yield s.mesh; yield s.beyond } }

  dispose(): void {
    for (let i = 0; i < this.slots.length; i++) {
      const s = this.slots[i]
      s.detachHalf(); s.beyond.dispose(); s.mesh.removeFromParent(); s.mesh.dispose(); s.mesh.geometry.dispose()
    }
    this.material?.dispose()
    this.material = null
    this.slots = []; this.level = -1
  }
}
