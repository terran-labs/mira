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
import { Fn, If, float, positionWorld, uniform, uv } from 'three/tsl'
import type { Game } from '../../core/Game'
import { hotExposureNode } from '../../vehicles/skins/hotExposure'
import { attachWaterHalf, waterHalfWeight } from '../../world/water/sideOfSurface'

type N = any // TSL's arithmetic nodes are dynamically typed.
const SLOTS = 3
/** Grid cells across, by graphics level (0 Minimal, 1 Low and Medium, 2 High and up). */
const CELLS = [8, 14, 22] as const
/** Metres above the ground the glow lies, with a polygon offset, so the terrain does not cut it. */
const LIFT = 0.6

interface Slot {
  mesh: T.Mesh<T.PlaneGeometry, T.MeshBasicNodeMaterial>
  beyond: T.Mesh<T.PlaneGeometry, T.MeshBasicNodeMaterial>
  detachHalf: () => void
  fade: { value: number }
  tint: { value: T.Color }
  start: number
  seconds: number
  invSeconds: number
}

export class GroundGlow {
  private slots: Slot[] = []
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
      const fade = uniform(0), tint = uniform(new T.Color())
      const makeMaterial = (half: 'near' | 'far') => {
        const material = new T.MeshBasicNodeMaterial({
          name: half === 'far' ? 'firework ground glow beyond water' : 'firework ground glow',
          transparent: true, depthWrite: false, blending: T.AdditiveBlending,
        })
        const vGlowTint: N = (tint as N).mul(fade).mul(hotExposureNode()).toVarying(half === 'far' ? 'vGgFarTint' : 'vGgNearTint')
        // Skip 10-wave-sine waterHalfWeight, sqrt(), and pow(2.2) on the 21.5% outer disc corners (r >= 1) and inactive water half.
        const shape: N = Fn(() => {
          const out = float(0).toVar()
          const p: N = uv().mul(2).sub(1).toVar()
          const rSq: N = p.dot(p).toVar()
          If(rSq.lessThan(1.0), () => {
            const w = waterHalfWeight(positionWorld, half).toVar()
            If(w.greaterThan(0.001), () => {
              out.assign(float(1).sub(rSq.sqrt()).pow(2.2).mul(w))
            })
          })
          return out
        })().toVar()
        material.colorNode = vGlowTint.mul(shape)
        material.opacityNode = shape.mul(fade)
        material.fog = false
        material.polygonOffset = true; material.polygonOffsetFactor = -2; material.polygonOffsetUnits = -2
        return material
      }
      const mesh = new T.Mesh(geometry, makeMaterial('near'))
      mesh.frustumCulled = false; mesh.visible = false; mesh.renderOrder = 3
      const beyond = new T.Mesh(geometry, makeMaterial('far'))
      const detachHalf = attachWaterHalf(mesh, beyond, 3)
      this.game.scene.add(mesh)
      this.slots.push({ mesh, beyond, detachHalf, fade, tint, start: -Infinity, seconds: 1, invSeconds: 1 })
    }
  }

  /**
   * A glow of `radius` metres centred on (x, z), lying on the ground `heightAt` gives (or flat at
   * `ground` without one), in `color`, fading over `seconds` from `delay` seconds from now.
   */
  emit(x: number, z: number, ground: number, radius: number, color: T.Color, seconds: number, delay: number, heightAt?: (x: number, z: number) => number): void {
    const slot = this.slots[this.cursor]
    if (!slot) return
    this.cursor = (this.cursor + 1) % this.slots.length
    const position = slot.mesh.geometry.getAttribute('position') as T.BufferAttribute
    const arr = position.array as Float32Array
    const n = slot.mesh.geometry.parameters.widthSegments + 1
    const step = 2 / (n - 1)
    let off = 0
    for (let row = 0; row < n; row++) {
      const wz = z + (row * step - 1) * radius
      for (let col = 0; col < n; col++, off += 3) {
        // The grid's own corners are -1..1; place each point on the terrain under it.
        const wx = x + (col * step - 1) * radius
        const h = heightAt ? heightAt(wx, wz) : ground
        arr[off] = wx
        arr[off + 1] = (Number.isFinite(h) ? h : ground) + LIFT
        arr[off + 2] = wz
      }
    }
    position.needsUpdate = true
    slot.tint.value.copy(color)
    slot.start = this.clock + delay; slot.seconds = seconds; slot.invSeconds = 1 / seconds
    const end = slot.start + seconds
    if (end > this.maxEnd) this.maxEnd = end
    slot.fade.value = 0; slot.mesh.visible = false
  }

  update(dt: number): void {
    this.clock += Math.min(0.1, dt)
    if (this.clock > this.maxEnd && !this.anyVisible) return
    let visible = false
    for (let i = 0; i < this.slots.length; i++) {
      const s = this.slots[i]
      const t = (this.clock - s.start) * s.invSeconds
      const on = t >= 0 && t < 1
      s.mesh.visible = on
      s.fade.value = on ? (t === 0 ? 1 : (1 - t) ** 1.6) : 0
      if (on) visible = true
    }
    this.anyVisible = visible
  }

  /** Move every glow by (dx, dz), for a world seam. */
  shift(dx: number, dz: number): void {
    if (this.clock >= this.maxEnd) return
    for (const s of this.slots) {
      if (this.clock >= s.start + s.seconds) continue
      const p = s.mesh.geometry.getAttribute('position') as T.BufferAttribute
      const arr = p.array as Float32Array
      for (let i = 0; i < arr.length; i += 3) { arr[i] += dx; arr[i + 2] += dz }
      p.needsUpdate = true
    }
  }

  reset(): void {
    this.maxEnd = -Infinity
    this.anyVisible = false
    for (const s of this.slots) { s.start = -Infinity; s.fade.value = 0; s.mesh.visible = false }
  }

  /** Every slot's meshes, hidden until a burst: drawn under the world entry's cover (Game.precompile). */
  *precompileMeshes(): Iterable<T.Mesh> { for (const s of this.slots) { yield s.mesh; yield s.beyond } }

  dispose(): void {
    for (const s of this.slots) { s.detachHalf(); s.beyond.dispose(); s.beyond.material.dispose(); s.mesh.removeFromParent(); s.mesh.geometry.dispose(); s.mesh.material.dispose() }
    this.slots = []; this.level = -1
  }
}
