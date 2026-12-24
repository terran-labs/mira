/**
 * The wake in the sea's plants (issue 465): a memory of what has pushed through them.
 *
 * Before it, kelp, seaweed, plumes and seagrass leaned away from one point, the player's
 * vehicle, by a function of distance alone. A wide hull went through fronds its middle was
 * clear of, a bot or another player bent nothing, and a plant stood straight back up the
 * frame the vehicle left, with nothing trailing behind it.
 *
 * This is a small map of the water round the camera, WAKE_N cells of WAKE_CELL metres, each a
 * damped spring: how far the plants over it lean (x, z), how fast that is changing, and the
 * height they were last pushed at. Whatever moves through the sea presses its own footprint in
 * (a capsule as long and as wide as its hull): plants part round the hull's sides and are swept
 * along with it. When it has gone the springs let go, swing back past upright and settle, so a
 * bed sways in the wake. A blast, a gust or a pull is a kick to the springs' speed.
 *
 * The plant shaders read it as a texture addressed by world position modulo its size, as the
 * grass reads its tracks (swish.ts): nothing scrolls, and the cells that come into the window
 * as the camera moves are cleared. It is plain arrays and one small texture: no vertex buffer
 * is written, so nothing here is a dynamic buffer (tests/core/buffer-usage.test.ts).
 *
 * The lean is in the plant shader's own units: 1 is a full lean beside a slow vehicle.
 */
import * as THREE from 'three/webgpu'
import { deferTextureDispose } from '../../core/textureLifecycle'
import { abs, clamp, float, max, renderGroup, texture, uniform, vec4 } from 'three/tsl'
import { defineParam } from '../../../shared/params'

/** Cells across the map and metres a cell: 96 m square, the camera at its centre. */
export const WAKE_N = 64
export const WAKE_CELL = 1.5
export const WAKE_SPAN = WAKE_N * WAKE_CELL
/** The most a cell leans, in the shader's units. */
export const WAKE_LEAN_MOST = 1.6
/** How far past a hull's side its push reaches, metres. */
export const WAKE_REACH = 5.5

export const waterWakeSpring = defineParam({ id: 'water.wakeSpring', label: 'Sea plants: how quickly they swing back', group: 'Water', scope: 'client', default: 1, min: 0.3, max: 3, step: 0.05 })
export const waterWakeDamping = defineParam({ id: 'water.wakeDamping', label: 'Sea plants: how soon the swaying settles', group: 'Water', scope: 'client', default: 1, min: 0.3, max: 3, step: 0.05 })
export const waterWakeDance = defineParam({ id: 'water.wakeDance', label: 'Sea plants: how much a wake stirs them', group: 'Water', scope: 'client', default: 1, min: 0, max: 2, step: 0.05 })

/** Something moving through the sea this frame: a capsule along its heading, as long and as wide as its hull. */
export interface WakeMover {
  x: number; y: number; z: number
  vx: number; vy: number; vz: number
  /** Its heading on the level, a unit vector (any length is normalised; none means its velocity's). */
  fx: number; fz: number
  /** Half the hull's length along the heading, half its width, and half its height, metres. */
  halfLength: number; halfWidth: number; halfHeight: number
  /** How firmly it counts, 0..1. */
  w: number
}

const mod = (a: number, n: number): number => ((a % n) + n) % n
const smooth = (t: number) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t))

/** The springs' natural rate (rad / s) and damping ratio at the settings' 1: about a 2.4 s swing, three swings to settle. */
const OMEGA = 2.6, ZETA = 0.3
/** How fast a pressed cell takes up the hull's push, 1 / s. */
const PRESS = 9
/** A cell quieter than this, in lean and in speed, is at rest. */
const REST = 0.004

export class SeaWake {
  /** RGBA half floats: lean x/z, touch height, and span. A negative span marks direct shaft load. */
  readonly data = new Uint16Array(WAKE_N * WAKE_N * 4)
  readonly texture = new THREE.DataTexture(this.data, WAKE_N, WAKE_N, THREE.RGBAFormat, THREE.HalfFloatType)
  /** The window's centre in world metres, for the shader's fade at its edge. */
  readonly centre = new THREE.Vector2()
  private readonly lean = new Float32Array(WAKE_N * WAKE_N * 2)
  private readonly speed = new Float32Array(WAKE_N * WAKE_N * 2)
  private readonly touchY = new Float32Array(WAKE_N * WAKE_N)
  private readonly span = new Float32Array(WAKE_N * WAKE_N)
  private readonly pressed = new Uint8Array(WAKE_N * WAKE_N)
  private readonly contacts = new Map<number, { x: number; y: number; z: number; load: number; keel: number }>()
  /**
   * How much of each cell lies under a hull this step, 0..1 (issue 710): 1 under its footprint,
   * easing to 0 a little past its side. The wake's push reaches metres beyond a hull, and a plant
   * there parts and sways; only a plant a keel is actually over is bowed down to it (keelBend.ts).
   * Rebuilt every step from the hulls present; a direct shaft touch counts as under.
   */
  private readonly cover = new Float32Array(WAKE_N * WAKE_N)
  private readonly coverList: number[] = []
  readonly coverData = new Uint16Array(WAKE_N * WAKE_N)
  readonly coverTexture = new THREE.DataTexture(this.coverData, WAKE_N, WAKE_N, THREE.RedFormat, THREE.HalfFloatType)
  private readonly activeList = new Int32Array(WAKE_N * WAKE_N)
  private readonly activePos = new Int32Array(WAKE_N * WAKE_N).fill(-1)
  private activeCount = 0
  private memory = true
  private ox = NaN
  private oz = NaN

  constructor() {
    for (const t of [this.texture, this.coverTexture]) {
      t.wrapS = t.wrapT = THREE.RepeatWrapping
      t.magFilter = t.minFilter = THREE.LinearFilter
      t.generateMipmaps = false
      t.needsUpdate = true
    }
  }

  /** How much of the cell over a world point a hull covers now, 0..1. For tests. */
  coverAt(x: number, z: number): number { return this.cover[this.cell(x, z)] }

  private covered(i: number, amount: number): void {
    if (!(amount > this.cover[i])) return
    if (this.cover[i] === 0) this.coverList.push(i)
    this.cover[i] = Math.min(1, amount)
  }

  /** True while any cell is leaning or moving. */
  get hasActive(): boolean { return this.activeCount > 0 }
  get active(): number { return this.activeCount }

  private cell(x: number, z: number): number { return mod(Math.floor(z / WAKE_CELL), WAKE_N) * WAKE_N + mod(Math.floor(x / WAKE_CELL), WAKE_N) }
  /** The lean at a world point, in the shader's units. For tests and for whatever else asks. */
  leanAt(x: number, z: number, out = { x: 0, z: 0 }): { x: number; z: number } {
    const i = this.cell(x, z); out.x = this.lean[i * 2]; out.z = this.lean[i * 2 + 1]
    return out
  }
  /** The height the plants over a world point were last pushed at. */
  touchAt(x: number, z: number): number { return this.touchY[this.cell(x, z)] }
  /** Half the height of what last pushed the plants over a world point: with `touchAt`, where its keel is (keelBend.ts). */
  spanAt(x: number, z: number): number { return Math.abs(this.span[this.cell(x, z)]) }

  /** Keep the strongest real shaft touch per cell until the next rendered update. */
  contact(x: number, y: number, z: number, alongX: number, alongZ: number, load: number, keel: number): void {
    const direction = Math.hypot(alongX, alongZ)
    if (!(load > 0 && direction > 1e-6) || !Number.isFinite(x + y + z + load + direction + keel) || !this.inside(x, z, WAKE_CELL)) return
    // Drive all four texels sampled at the shaft's root, including where it lies on a cell seam.
    const i = Math.floor(x / WAKE_CELL - 0.5), j = Math.floor(z / WAKE_CELL - 0.5)
    for (let dz = 0; dz < 2; dz++) for (let dx = 0; dx < 2; dx++) {
      const cell = mod(j + dz, WAKE_N) * WAKE_N + mod(i + dx, WAKE_N)
      if ((this.contacts.get(cell)?.load ?? 0) >= load) continue
      this.contacts.set(cell, { x: alongX / direction, y, z: alongZ / direction, load, keel })
    }
  }

  private wake(i: number): void {
    if (this.activePos[i] !== -1) return
    this.activePos[i] = this.activeCount; this.activeList[this.activeCount++] = i
  }
  private rest(i: number): void {
    const pos = this.activePos[i]
    if (pos === -1) return
    const last = --this.activeCount
    if (pos !== last) { const moved = this.activeList[last]; this.activeList[pos] = moved; this.activePos[moved] = pos }
    this.activePos[i] = -1
    this.lean[i * 2] = this.lean[i * 2 + 1] = this.speed[i * 2] = this.speed[i * 2 + 1] = 0
    this.span[i] = 0
    const d = this.data, k = i * 4
    d[k] = d[k + 1] = d[k + 2] = d[k + 3] = 0
  }
  private write(i: number): void {
    const d = this.data, k = i * 4, half = THREE.DataUtils.toHalfFloat
    d[k] = half(this.lean[i * 2]); d[k + 1] = half(this.lean[i * 2 + 1]); d[k + 2] = half(this.touchY[i]); d[k + 3] = half(this.span[i])
  }

  /** Forget everything: a new world, or a jump further than the window is wide. */
  clear(): void {
    this.contacts.clear()
    this.activeCount = 0; this.activePos.fill(-1)
    this.lean.fill(0); this.speed.fill(0); this.touchY.fill(0); this.span.fill(0); this.data.fill(0)
    this.cover.fill(0); this.coverData.fill(0); this.coverList.length = 0
    this.texture.needsUpdate = true; this.coverTexture.needsUpdate = true
  }

  /** Move the window so the camera is at its centre, clearing the rows and columns it takes on. */
  private follow(camX: number, camZ: number): boolean {
    const half = WAKE_N * 0.5
    const ox = Math.floor(camX / WAKE_CELL) - half, oz = Math.floor(camZ / WAKE_CELL) - half
    this.centre.set((ox + half) * WAKE_CELL, (oz + half) * WAKE_CELL)
    if (ox === this.ox && oz === this.oz) return false
    const dx = ox - this.ox, dz = oz - this.oz
    this.ox = ox; this.oz = oz
    if (this.activeCount === 0) return false
    if (!Number.isFinite(dx) || !Number.isFinite(dz) || Math.abs(dx) >= WAKE_N || Math.abs(dz) >= WAKE_N) { this.clear(); return true }
    let dirty = false
    const prevOx = ox - dx, prevOz = oz - dz
    for (let k = 0; k < Math.abs(dx); k++) {
      const col = mod(dx > 0 ? prevOx + WAKE_N + k : ox + k, WAKE_N)
      for (let r = 0; r < WAKE_N; r++) { const i = r * WAKE_N + col; if (this.activePos[i] !== -1) { this.rest(i); dirty = true } }
    }
    for (let k = 0; k < Math.abs(dz); k++) {
      const row = mod(dz > 0 ? prevOz + WAKE_N + k : oz + k, WAKE_N) * WAKE_N
      for (let c = 0; c < WAKE_N; c++) { const i = row + c; if (this.activePos[i] !== -1) { this.rest(i); dirty = true } }
    }
    return dirty
  }

  /** Whether a world point is inside the window, with `margin` metres to spare. */
  private inside(x: number, z: number, margin: number): boolean {
    const reach = WAKE_SPAN * 0.5 - margin
    return Math.abs(x - this.centre.x) < reach && Math.abs(z - this.centre.y) < reach
  }

  /**
   * One frame: follow the camera, press each mover's hull in, then let every stirred cell
   * swing on its spring. `bend` is water.frondBend: the size of a full lean. Without `memory`
   * (water.plantWake off) nothing is remembered: plants lean beside a hull while it is there and
   * stand the frame it has gone, as they did before there was a wake.
   */
  update(dt: number, camX: number, camZ: number, movers: readonly WakeMover[], count: number, bend = 1, memory = true): void {
    if (!Number.isFinite(camX + camZ)) return
    let dirty = this.follow(camX, camZ)
    if (!(dt > 0) || !Number.isFinite(dt)) { if (dirty) this.texture.needsUpdate = true; return }
    const step = Math.min(dt, 1 / 20)
    this.pressed.fill(0)
    // Last step's cover is gone: the hulls present now lay theirs.
    const hadCover = this.coverList.length > 0
    for (const i of this.coverList) { this.cover[i] = 0; this.coverData[i] = 0 }
    this.coverList.length = 0
    this.memory = memory
    if (!memory && this.activeCount > 0) { while (this.activeCount > 0) this.rest(this.activeList[this.activeCount - 1]); dirty = true }
    for (let m = 0; m < count; m++) this.press(movers[m], step, bend)
    const take = Math.min(1, PRESS * step)
    for (const [cell, touch] of this.contacts) {
      const a = cell * 2
      const target = Math.min(WAKE_LEAN_MOST, touch.load * Math.max(0, bend))
      const vx = (touch.x * target - this.lean[a]) * take
      const vz = (touch.z * target - this.lean[a + 1]) * take
      this.lean[a] += vx; this.lean[a + 1] += vz
      this.speed[a] = vx / step * 0.35; this.speed[a + 1] = vz / step * 0.35
      this.touchY[cell] = touch.y
      this.span[cell] = -Math.max(0.01, touch.y - touch.keel)
      this.pressed[cell] = 1
      this.covered(cell, 1)
      this.wake(cell)
    }
    this.contacts.clear()
    if (this.activeCount > 0) {
      const omega = OMEGA * Math.max(0.3, waterWakeSpring.value), damp = 2 * ZETA * Math.max(0.3, waterWakeDamping.value) * omega
      const k = omega * omega, lean = this.lean, speed = this.speed
      for (let idx = this.activeCount - 1; idx >= 0; idx--) {
        const i = this.activeList[idx], a = i * 2
        // A cell under a hull is held by it; the spring takes over when the hull has gone.
        if (!memory) { this.write(i); continue }
        if (!this.pressed[i]) {
          for (let c = 0; c < 2; c++) {
            // Semi-implicit Euler: stable for any step this short.
            speed[a + c] += (-k * lean[a + c] - damp * speed[a + c]) * step
            lean[a + c] += speed[a + c] * step
          }
        }
        const size = Math.hypot(lean[a], lean[a + 1])
        if (size > WAKE_LEAN_MOST) { lean[a] *= WAKE_LEAN_MOST / size; lean[a + 1] *= WAKE_LEAN_MOST / size }
        if (!Number.isFinite(lean[a] + lean[a + 1] + speed[a] + speed[a + 1])) { this.rest(i); continue }
        if (!this.pressed[i] && size < REST && Math.hypot(speed[a], speed[a + 1]) < REST * 2) { this.rest(i); continue }
        this.write(i)
      }
      dirty = true
    }
    if (dirty) this.texture.needsUpdate = true
    if (hadCover || this.coverList.length) {
      const half = THREE.DataUtils.toHalfFloat
      for (const i of this.coverList) this.coverData[i] = half(this.cover[i])
      this.coverTexture.needsUpdate = true
    }
  }

  /** Press a hull's footprint in: plants beside it lean out from its sides and forward with it. */
  private press(m: WakeMover, dt: number, bend: number): void {
    if (!(m.w > 0) || !Number.isFinite(m.x + m.y + m.z + m.vx + m.vy + m.vz + m.halfLength + m.halfWidth + m.halfHeight)) return
    const margin = WAKE_REACH + m.halfLength + m.halfWidth
    if (!this.inside(m.x, m.z, Math.min(margin, WAKE_SPAN * 0.25))) return
    const pace = Math.hypot(m.vx, m.vz)
    let fx = m.fx, fz = m.fz
    const heading = Math.hypot(fx, fz)
    if (heading > 1e-4) { fx /= heading; fz /= heading } else if (pace > 1e-3) { fx = m.vx / pace; fz = m.vz / pace } else { fx = 0; fz = -1 }
    const tx = pace > 1e-3 ? m.vx / pace : 0, tz = pace > 1e-3 ? m.vz / pace : 0
    // The straight part of the capsule: the hull's length less its rounded ends.
    const along = Math.max(0, m.halfLength - m.halfWidth), reach = m.halfWidth + WAKE_REACH
    const full = (0.85 + Math.min(0.65, pace * 0.03)) * Math.max(0, Math.min(2, bend)) * Math.min(1, m.w)
    const swept = Math.min(1, pace)
    const box = along + reach
    const i0 = Math.floor((m.x - box) / WAKE_CELL), i1 = Math.floor((m.x + box) / WAKE_CELL)
    const j0 = Math.floor((m.z - box) / WAKE_CELL), j1 = Math.floor((m.z + box) / WAKE_CELL)
    const take = this.memory ? Math.min(1, PRESS * dt) : 1, dance = this.memory ? Math.max(0, waterWakeDance.value) : 0
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const cx = (i + 0.5) * WAKE_CELL, cz = (j + 0.5) * WAKE_CELL
      const rx = cx - m.x, rz = cz - m.z
      // The nearest point of the hull's axis to this cell, and the cell's distance out from it.
      const s = Math.max(-along, Math.min(along, rx * fx + rz * fz))
      let ox = rx - fx * s, oz = rz - fz * s
      const dist = Math.hypot(ox, oz)
      if (dist >= reach) continue
      if (dist > 1e-4) { ox /= dist; oz /= dist } else { ox = -fz; oz = fx }
      // Full under the hull and a little past its side, easing to nothing at the reach.
      const fall = 1 - smooth((dist - m.halfWidth - 0.4) / (WAKE_REACH - 0.4))
      if (fall <= 0) continue
      // Under it: inside the hull's footprint (a capsule round its axis), easing out over 0.6 m.
      const under = 1 - smooth((dist - m.halfWidth) / 0.6)
      if (under > 0) this.covered(mod(j, WAKE_N) * WAKE_N + mod(i, WAKE_N), under * Math.min(1, m.w))
      // Out from the hull's side; moving, the part of that along its travel becomes a sweep forward with it.
      const alongTravel = ox * tx + oz * tz
      let px = ox - swept * tx * alongTravel + swept * tx, pz = oz - swept * tz * alongTravel + swept * tz
      const size = Math.hypot(px, pz)
      if (size > 1) { px /= size; pz /= size }
      px *= full * fall; pz *= full * fall
      const c = mod(j, WAKE_N) * WAKE_N + mod(i, WAKE_N), a = c * 2
      // Let the direct touch recover on its spring instead of replacing it with a broad wake
      // while the vehicle is still nearby.
      if (this.span[c] < 0 || this.contacts.has(c)) continue
      const lean = this.lean, speed = this.speed
      // A hull only ever adds lean: where another has pushed harder, that stands.
      const had = Math.hypot(lean[a], lean[a + 1]), want = Math.hypot(px, pz)
      const before0 = lean[a], before1 = lean[a + 1]
      if (want >= had * 0.6) { lean[a] += (px - lean[a]) * take; lean[a + 1] += (pz - lean[a + 1]) * take }
      // The speed the lean is left with when the hull lets go: what it was doing, plus a swirl in
      // behind the hull, turning in toward its track. That is the dance.
      const behind = Math.max(0, -(rx * tx + rz * tz)) / Math.max(1, box)
      const side = ox * -tz + oz * tx
      speed[a] = (lean[a] - before0) / dt * 0.35 + -tz * -side * behind * pace * 0.05 * dance * fall
      speed[a + 1] = (lean[a + 1] - before1) / dt * 0.35 + tx * -side * behind * pace * 0.05 * dance * fall
      this.touchY[c] = m.y; this.span[c] = m.halfHeight
      // Under the hull itself the cell is held; out in the reach the spring already answers.
      if (dist < m.halfWidth + 1.2) this.pressed[c] = 1
      this.wake(c)
    }
  }

  /** Kick every cell within `radius` of a point by a speed along (kx, kz) per cell, as `shape` gives it. */
  private kick(x: number, y: number, z: number, radius: number, shape: (rx: number, rz: number, dist: number, out: { x: number; z: number }) => void): number {
    if (!Number.isFinite(x + y + z + radius) || !(radius > 0) || !this.inside(x, z, 0)) return 0
    const reach = Math.min(radius, WAKE_SPAN * 0.45), out = { x: 0, z: 0 }
    const i0 = Math.floor((x - reach) / WAKE_CELL), i1 = Math.floor((x + reach) / WAKE_CELL)
    const j0 = Math.floor((z - reach) / WAKE_CELL), j1 = Math.floor((z + reach) / WAKE_CELL)
    let stirred = 0
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const rx = (i + 0.5) * WAKE_CELL - x, rz = (j + 0.5) * WAKE_CELL - z, dist = Math.hypot(rx, rz)
      if (dist > reach) continue
      out.x = out.z = 0
      shape(rx, rz, dist, out)
      if (!Number.isFinite(out.x + out.z) || (out.x === 0 && out.z === 0)) continue
      const c = mod(j, WAKE_N) * WAKE_N + mod(i, WAKE_N), a = c * 2
      this.speed[a] += out.x; this.speed[a + 1] += out.z
      // Held to a speed the spring can carry without the lean pinning at its most for long.
      const most = 9, size = Math.hypot(this.speed[a], this.speed[a + 1])
      if (size > most) { this.speed[a] *= most / size; this.speed[a + 1] *= most / size }
      this.touchY[c] = y; this.span[c] = Math.max(this.span[c], 1.5)
      this.wake(c); stirred++
    }
    return stirred
  }

  /** A burst at a point: plants within `radius` are thrown out from it, hardest near it. Returns the cells stirred. */
  blast(x: number, y: number, z: number, radius: number, strength: number): number {
    if (!Number.isFinite(strength) || strength === 0) return 0
    return this.kick(x, y, z, radius, (rx, rz, dist, out) => {
      const fall = 1 - smooth(dist / radius), k = strength * 4.5 * fall
      if (dist > 1e-3) { out.x = rx / dist * k; out.z = rz / dist * k }
    })
  }

  /** A gust from a point along a direction, inside a cone: plants in it are swept along it. A negative strength pulls. */
  gust(x: number, y: number, z: number, dx: number, dz: number, range: number, cosHalfAngle: number, strength: number): number {
    const length = Math.hypot(dx, dz)
    if (!Number.isFinite(strength + length + cosHalfAngle) || strength === 0 || !(length > 1e-6)) return 0
    const ux = dx / length, uz = dz / length
    return this.kick(x, y, z, range, (rx, rz, dist, out) => {
      const cos = dist > 1e-3 ? (rx * ux + rz * uz) / dist : 1
      if (cos < cosHalfAngle) return
      const k = strength * 4 * (1 - smooth(dist / range)) * smooth((cos - cosHalfAngle) / Math.max(1e-3, 1 - cosHalfAngle) + 0.25)
      out.x = ux * k; out.z = uz * k
    })
  }

  /** A push at one point along a direction: a laser's strike, a grapple's tug. */
  impulse(x: number, y: number, z: number, dx: number, dz: number, strength: number, radius = 3.5): number {
    const length = Math.hypot(dx, dz)
    if (!Number.isFinite(strength + length) || strength === 0) return 0
    const ux = length > 1e-6 ? dx / length : 0, uz = length > 1e-6 ? dz / length : 0
    return this.kick(x, y, z, radius, (rx, rz, dist, out) => {
      const k = strength * 4 * (1 - smooth(dist / radius))
      // With no direction given it is a small burst.
      if (length > 1e-6) { out.x = ux * k; out.z = uz * k } else if (dist > 1e-3) { out.x = rx / dist * k; out.z = rz / dist * k }
    })
  }

  dispose(): void { deferTextureDispose(this.texture); deferTextureDispose(this.coverTexture) }
}

/** The sea's one wake, shared by the seabed's plants and the reef's soft ones. */
export const seaWake = new SeaWake()

const wakeCentre = uniform(seaWake.centre).setGroup(renderGroup).onRenderUpdate(() => seaWake.centre)
/**
 * The wake over a world point (x, z), for a plant's vertex shader: a vec4 of the lean (x, z, in
 * the shader's units, fading to nothing at the window's edge), the world height of the last
 * push, and its span (negative for direct shaft load). One texture and one uniform, shared by every material
 * that reads it, so no setting builds a shader.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function wakeNode(xz: any, signedSpan = false): any {
  const sample = texture(seaWake.texture, xz.mul(1 / WAKE_SPAN)).level(float(0))
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const off: any = abs(xz.sub(wakeCentre))
  const fade = clamp(float(WAKE_SPAN * 0.5 - 1.5).sub(max(off.x, off.y)).mul(1 / 6), 0, 1)
  return vec4(sample.xy.mul(fade), sample.z, signedSpan ? sample.w : abs(sample.w))
}

/**
 * How much of the water over a world point (x, z) a hull covers now, 0..1 (issue 710): 1 under
 * its footprint, easing to 0 just past its side. Gates the keel bow, so a plant beside a hull
 * parts and sways but is only bowed down where a keel is actually over it.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function wakeCoverNode(xz: any): any {
  return texture(seaWake.coverTexture, xz.mul(1 / WAKE_SPAN)).level(float(0)).x
}
