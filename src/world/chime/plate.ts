/**
 * One Chime ash plate (issue 1095): the glass, its ash, and the notes that drive it.
 *
 * `setNotes` is the whole input: plain frequencies and when, in shared room seconds. A song
 * engine, a test tone or an engine's pitch can drive it; the plate does not know which.
 *
 * Ash takes a second or two to gather and a little longer to drift loose. A note that arrives
 * while the ash is still moving waits for it to finish, so nothing ever jumps; of several that
 * arrive in that time only the last is written.
 */
import * as THREE from 'three/webgpu'
import { retire } from '../../core/retire'
import { freezeMatrix } from '../staticMatrix'
import { registerAcrossWater, unregisterAcrossWater } from '../water/acrossSurface'
import { HOME_STRIDE, NOTE_STRIDE, REST_STRIDE, figureFor, grainHomes, settleGrains, type Figure, type PlateNote, type PlateTuning } from './figure'
import { PIVOT_HEIGHT, buildGrainGeometry, createPlateDraw, type ChimeLook, type PlateDraw } from './look'
import { GRAIN_MAX } from './params'

/** Seconds for every grain to reach its line, and to drift home again when the note ends. */
export const GATHER_SECONDS = 2.2, LOOSEN_SECONDS = 3.7
/** A grain's size in metres at this many grains a plate; fewer grains are drawn larger, so the ash looks as thick. */
const GRAIN_SIZE = 0.022, GRAIN_SIZE_AT = 5000

/** Where each grain rests under a figure, kept for the few figures a word uses. */
const restCache = new Map<string, Float32Array>()
const homeCache = new Map<string, Float32Array>()
const REST_CACHE_MOST = 24

function homesFor(count: number, seed: number): Float32Array {
  const key = `${seed}#${count}`
  let homes = homeCache.get(key)
  if (!homes) {
    if (homeCache.size >= 16) homeCache.clear()
    homes = grainHomes(count, seed)
    homeCache.set(key, homes)
  }
  return homes
}

function restFor(figure: Figure, count: number, seed: number): Float32Array {
  const key = `${figure.key}#${seed}#${count}`
  let rest = restCache.get(key)
  if (!rest) {
    if (restCache.size >= REST_CACHE_MOST) restCache.delete(restCache.keys().next().value as string)
    rest = settleGrains(figure, homesFor(count, seed))
    restCache.set(key, rest)
  }
  return rest
}

function writeFigure(figure: Figure, into: THREE.Vector4[], base: number): void {
  const d = figure.data
  for (let i = 0; i < 4; i++) {
    const o = i * NOTE_STRIDE
    into[base + i].set(d[o], d[o + 1], d[o + 2], d[o + 3])
    into[base + 4 + i].set(d[o + 4], d[o + 5], d[o + 6], d[o + 7])
  }
}

export interface PlateFrame {
  /** Shared room seconds now. */
  now: number
  /** Grains to draw on this plate, 0 for none: the level's budget, or 0 when the plate is far. */
  grains: number
  /** The grains' fade with distance, 0..1. */
  fade: number
  /** Draw the full shape (near) or the plain one (far). */
  near: boolean
}

export class AshPlate {
  /** The ash lies in XZ. Only the yaw may change when placing a drum. */
  readonly group = new THREE.Group()
  readonly near: THREE.Mesh
  readonly far: THREE.Mesh
  readonly grains: THREE.Mesh
  private readonly draw: PlateDraw = createPlateDraw()
  private readonly grainGeometry = buildGrainGeometry()
  private from: Figure
  private to: Figure
  private pending: { figure: Figure; at: number; span?: number } | null = null
  /** Room seconds at which the ash began moving toward `to`, and how long that takes. */
  private at = -1e9
  private span = GATHER_SECONDS
  /** Smoothed frequency tint (0..1) and live acoustic excitation (0..1) for shader plasma glow. */
  private tint = 0.32
  private energy = 0.25
  /** The grain count and figures the grain buffers were last filled for. */
  private filled = ''

  /** Each plate scatters its loose ash from its own seed. */
  constructor(
    private readonly look: ChimeLook,
    private readonly tuning: PlateTuning,
    geometries: { near: THREE.BufferGeometry; far: THREE.BufferGeometry },
    private readonly grainSeed: number,
    private readonly maxSpan = Infinity,
  ) {
    this.from = this.to = figureFor(tuning, [])
    this.near = new THREE.Mesh(geometries.near, look.plate)
    this.far = new THREE.Mesh(geometries.far, look.plate)
    this.grains = new THREE.Mesh(this.grainGeometry, look.grains)
    this.near.name = 'chime-plate'
    this.far.name = 'chime-plate-far'
    this.grains.name = 'chime-ash-grains'
    this.near.castShadow = true
    // Both shapes alike: a shader that receives shadows and one that does not are two to build (#1477).
    this.near.receiveShadow = this.far.receiveShadow = true
    this.far.visible = false
    this.grains.visible = false
    this.grains.position.set(0, PIVOT_HEIGHT, 0)
    // Over the glass in every sort: the plate is drawn, then its ash.
    this.near.renderOrder = this.far.renderOrder = 0
    this.grains.renderOrder = 1
    for (const mesh of [this.near, this.far, this.grains]) {
      mesh.userData.chime = this.draw
      freezeMatrix(mesh)
      this.group.add(mesh)
    }
    // Every blended draw takes part in the water's draw order (AGENTS.md).
    registerAcrossWater(this.grains, 'above')
    this.draw.shine.set(this.tint, this.energy, 0, 0)
    this.writeUniforms(0)
  }

  /** The three draws, for the covered preparation. */
  *meshes(): Iterable<THREE.Mesh> { yield this.near; yield this.far; yield this.grains }

  /** The key of the figure the ash is in or gathering into: '' when silent. For tests and diagnostics. */
  get figureKey(): string { return this.to.key }

  /**
   * Drive the plate. `notes`: at most four, an empty list ends the note. `at`: shared room
   * seconds at which the note sounds; the ash starts then, or as soon as it has finished moving.
   * Optional `spanOverride` accelerates transitions for live vehicle RPM / horn listening (#1702).
   */
  setNotes(notes: readonly PlateNote[], at: number, spanOverride?: number): void {
    const figure = figureFor(this.tuning, notes)
    if (figure.key === (this.pending ? this.pending.figure.key : this.to.key)) return
    if (figure.key === this.to.key) { this.pending = null; return }
    const span = spanOverride !== undefined && Number.isFinite(spanOverride) && spanOverride > 0.05 ? spanOverride : undefined
    this.pending = { figure, at: Number.isFinite(at) ? at : this.at + this.span, span }
  }

  /** Smoothly steer the plate's frequency spectrum tint (0..1) and live acoustic excitation (0..1). */
  setSignal(tint: number, energy: number, dt = 0.05): void {
    const targetTint = Number.isFinite(tint) ? Math.min(1, Math.max(0, tint)) : 0.32
    const targetEnergy = Number.isFinite(energy) ? Math.min(1, Math.max(0, energy)) : 0.25
    const alpha = 1 - Math.exp(-8 * Math.max(0.001, Number.isFinite(dt) ? dt : 0.05))
    this.tint += (targetTint - this.tint) * alpha
    this.energy += (targetEnergy - this.energy) * alpha
    this.draw.shine.x = this.tint
    this.draw.shine.y = this.energy
  }

  update(frame: PlateFrame): void {
    const now = Number.isFinite(frame.now) ? frame.now : 0
    // A clock that stepped back (the room's clock arriving after our own): treat the ash as at rest.
    if (now < this.at - 1) this.at = now - this.span
    if (this.pending) {
      // Live listening overrides can preempt an in-flight slow transition so revving feels responsive.
      const waitEnd = this.pending.span !== undefined ? this.at + Math.min(this.span, this.pending.span) : this.at + this.span
      const start = Math.max(this.pending.at, waitEnd)
      if (now >= start) {
        this.from = this.to
        this.to = this.pending.figure
        const override = this.pending.span
        this.pending = null
        // A note from long ago (a player who has just arrived) is already written.
        this.at = now - start > 30 ? now - 30 : start
        const baseSpan = this.to.count ? GATHER_SECONDS : LOOSEN_SECONDS
        this.span = Math.min(this.maxSpan, override !== undefined ? Math.min(baseSpan, override) : baseSpan)
        this.filled = ''
      }
    }
    const count = Math.max(0, Math.min(GRAIN_MAX, Math.floor(Number.isFinite(frame.grains) ? frame.grains : 0)))
    this.near.visible = frame.near
    this.far.visible = !frame.near
    this.grains.visible = frame.near && count > 0 && frame.fade > 0.003
    if (this.grains.visible) this.fillGrains(count)
    this.draw.meta.w = Math.max(0, Math.min(1, frame.fade))
    this.writeUniforms(Math.min(100, Math.max(0, now - this.at)))
  }

  private writeUniforms(since: number): void {
    const d = this.draw
    writeFigure(this.from, d.figures, 0)
    writeFigure(this.to, d.figures, 8)
    const t = Math.min(1, Math.max(0, (since - 0.1) / (this.span * 0.85)))
    d.meta.x = t * t * (3 - 2 * t)
    d.meta.y = this.from.count ? 1 : 0
    d.meta.z = this.to.count ? 1 : 0
    // Grain delays are authored in seconds for the ordinary drums. Keep
    // them in step with the faster face blend on the master.
    d.grain.x = since * ((this.to.count ? GATHER_SECONDS : LOOSEN_SECONDS) / this.span)
    d.grain.y = this.from.count ? 0 : 1
    d.grain.z = this.to.count ? 0 : 1
  }

  /** Fill the grain buffers for the current pair of figures: once a note, not once a frame. */
  private fillGrains(count: number): void {
    const key = `${count}|${this.from.key}|${this.to.key}`
    if (key === this.filled) return
    this.filled = key
    const homes = homesFor(count, this.grainSeed)
    const from = restFor(this.from, count, this.grainSeed), to = restFor(this.to, count, this.grainSeed)
    const fromTo = this.grainGeometry.getAttribute('aChimeFromTo') as THREE.InstancedBufferAttribute
    const seed = this.grainGeometry.getAttribute('aChimeSeed') as THREE.InstancedBufferAttribute
    const ft = fromTo.array as Float32Array, sd = seed.array as Float32Array
    const gathering = this.to.count > 0
    for (let i = 0; i < count; i++) {
      const r = i * REST_STRIDE, h = i * HOME_STRIDE, o = i * 4
      const a = homes[h + 2], b = homes[h + 3]
      ft[o] = from[r]; ft[o + 1] = from[r + 1]; ft[o + 2] = to[r]; ft[o + 3] = to[r + 1]
      sd[o] = a
      // Gathering: ash on the loudest glass leaves first. Loosening: each grain in its own time.
      sd[o + 1] = gathering ? (0.1 + 0.6 * (1 - to[r + 2])) * (0.4 + 0.6 * a) : 1.2 * a
      sd[o + 2] = gathering ? 0.7 + 0.7 * b : 1.2 + 1.2 * b
      sd[o + 3] = b
    }
    for (const attribute of [fromTo, seed]) {
      attribute.clearUpdateRanges()
      attribute.addUpdateRange(0, count * 4)
      attribute.needsUpdate = true
    }
    this.grainGeometry.instanceCount = count
    this.draw.grain.w = GRAIN_SIZE * Math.min(2.2, Math.max(0.8, Math.sqrt(GRAIN_SIZE_AT / Math.max(1, count))))
  }

  /** Give the covered preparation something to draw in each of the three draws, then put it back on the next update. */
  prepareCovered(): void {
    this.near.visible = this.far.visible = this.grains.visible = true
    if (this.grainGeometry.instanceCount < 1) {
      this.filled = ''
      this.fillGrains(64)
    }
  }

  dispose(): void {
    for (const mesh of [this.near, this.far, this.grains]) {
      unregisterAcrossWater(mesh)
      mesh.parent?.remove(mesh)
      retire(mesh)
    }
    this.group.parent?.remove(this.group)
    this.grainGeometry.dispose()
  }
}
