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

interface GlowState {
  fade: number
  litTint: T.Color
}

const DEFAULT_GLOW_TINT = new T.Color(0, 0, 0)

interface Slot {
  mesh: T.Mesh<T.PlaneGeometry, T.MeshBasicNodeMaterial>
  beyond: T.Mesh<T.PlaneGeometry, T.MeshBasicNodeMaterial>
  detachHalf: () => void
  state: GlowState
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
      const read = (object: T.Object3D | null | undefined) => object?.userData?.groundGlow as GlowState | undefined
      const fade: N = uniform(0).onObjectUpdate(({ object }) => read(object)?.fade ?? 0)
      const litTint: N = uniform(DEFAULT_GLOW_TINT).onObjectUpdate(({ object }) => read(object)?.litTint ?? DEFAULT_GLOW_TINT)
      const material = new T.MeshBasicNodeMaterial({
        name: 'firework ground glow',
        transparent: true, depthWrite: false, blending: T.AdditiveBlending,
      })
      // Skip 10-wave-sine waterHalfWeight, sqrt(), and pow(2.2) on faded slots, the 21.5% outer disc corners (r >= 1), and inactive water half.
      const shape: N = Fn(() => {
        const out = float(0).toVar()
        const p: N = uv().mul(2).sub(1).toVar()
        const rSq: N = p.dot(p).toVar()
        If(fade.greaterThan(0.001).and(rSq.lessThan(1.0)), () => {
          const w = waterHalfWeight(positionWorld, 'auto').toVar()
          If(w.greaterThan(0.001), () => {
            out.assign(float(1).sub(rSq.sqrt()).pow(2.2).mul(w))
          })
        })
        return out
      })().toVar()
      const vGlowCol: N = litTint.mul(hotExposureNode()).toVarying('vFwGlowCol')
      material.colorNode = vGlowCol.mul(shape)
      material.opacityNode = shape.mul(fade)
      material.fog = false
      material.polygonOffset = true; material.polygonOffsetFactor = -2; material.polygonOffsetUnits = -2
      this.material = material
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
      const state: GlowState = { fade: 0, litTint: new T.Color() }
      const mesh = new T.Mesh(geometry, mat)
      mesh.userData.groundGlow = state
      mesh.frustumCulled = false; mesh.visible = false; mesh.renderOrder = 3
      const beyond = new T.Mesh(geometry, mat)
      beyond.userData.groundGlow = state
      const detachHalf = attachWaterHalf(mesh, beyond, 3)
      this.game.scene.add(mesh)
      this.slots.push({ mesh, beyond, detachHalf, state, baseTint: new T.Color(), start: -Infinity, seconds: 1, invSeconds: 1 })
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
    slot.state.litTint.setRGB(0, 0, 0)
    slot.start = this.clock + delay; slot.seconds = seconds; slot.invSeconds = 1 / seconds
    const end = slot.start + seconds
    if (end > this.maxEnd) this.maxEnd = end
    slot.state.fade = 0; slot.mesh.visible = false
  }

  update(dt: number): void {
    this.clock += Math.min(0.1, dt)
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
      const f = on ? (t === 0 ? 1 : (1 - t) ** 1.6) : 0
      s.state.fade = f
      if (on) {
        s.state.litTint.setRGB(s.baseTint.r * f, s.baseTint.g * f, s.baseTint.b * f)
        visible = true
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
      s.start = -Infinity; s.state.fade = 0; s.state.litTint.setRGB(0, 0, 0); s.mesh.visible = false
    }
  }

  /** Every slot's meshes, hidden until a burst: drawn under the world entry's cover (Game.precompile). */
  *precompileMeshes(): Iterable<T.Mesh> { for (const s of this.slots) { yield s.mesh; yield s.beyond } }

  dispose(): void {
    for (let i = 0; i < this.slots.length; i++) {
      const s = this.slots[i]
      s.detachHalf(); s.mesh.removeFromParent(); s.mesh.geometry.dispose()
    }
    this.material?.dispose()
    this.material = null
    this.slots = []; this.level = -1
  }
}
