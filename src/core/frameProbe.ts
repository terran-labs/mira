/**
 * ?frameProbe=1: what our own passes produced, frame by frame, read on the GPU (WebGPU only).
 *
 * The owner's iPhone shows whole-screen black flashes with sun shadows on, and the frame canary
 * (frameCanary.ts) counts no dropped command buffer while it does: everything we submitted ran.
 * So either our passes drew a black frame, or the browser presented a good one badly. This tells
 * the two apart without reading the canvas through 2D (blind on Safari).
 *
 * After every drawn frame in play, one small encoder of our own copies a 4 by 4 grid of texels
 * from two places into a mappable buffer:
 *   scene    the scene pass colour the post chain drew (half float, before sun rays, tone
 *            mapping and the look), when the frame went through the chain;
 *   output   the texture handed to the canvas, after everything.
 * The canvas is already configured by three with COPY_SRC (WebGPUBackend: RENDER_ATTACHMENT |
 * COPY_SRC), so reading it changes nothing about how the browser presents it.
 *
 * When the buffer is mapped the frame is classified: the scene all black, or any texel NaN or
 * infinite; the output all black, or all transparent (alpha 0: the page's near-black background
 * shows through a premultiplied canvas). Where the black first appears says where to look:
 *   scene black or NaN      the lighting (sun shadows feed it);
 *   scene fine, output bad  the post chain or tone mapping;
 *   both fine, a flash seen  presentation, after our work.
 *
 * And every frame, on the CPU: whether any of the values the frame's lighting rests on is not a
 * finite number: the sun shadow cascades' matrices and split distances, the shadow's settings,
 * the sun light, the world camera (a canvas of zero height makes its aspect NaN, and
 * Environment.ts then rebuilds the cascades from it every frame) and the tone mapping exposure
 * (Environment.ts eye adaptation, where the sky's side colour enters unsanitised). One NaN there blanks every lit pixel at
 * once, which fits a whole-screen flash better than a fault in one pixel.
 *
 * Test controls, so a zero can be trusted on the phone itself: blackNext() clears the canvas to
 * transparent black after the next frame draws (what a black flash is), and nanNext() draws the
 * next frame with the sun's intensity NaN (the value check must see it) and writes a half float
 * NaN into one texel of that frame's scene image (the image check must see it). Writing it is
 * needed: on desktop Chrome a NaN sun reached none of the sampled texels. Each must be counted.
 */
import type * as THREE from 'three/webgpu'
import { RecentEvents, now } from './recentEvents'

/** Grid of texels read from each image. */
const GRID = 4
const POINTS = GRID * GRID
/** copyTextureToBuffer rows must start 256 bytes apart. */
const ROW = 256
const SLOTS = 4
const RECENT_S = 15
/** GPUBufferUsage, GPUTextureUsage and GPUMapMode bits, fixed by the WebGPU specification. */
const U = { MAP_READ: 0x1, COPY_DST: 0x8 }, MAP_READ_MODE = 0x1

export interface ProbeHost {
  frames(): number
  pixelRatio(): number
  /** The scene pass colour this frame's post graph drew, or null (post chain off or not drawn). */
  sceneTexture(): GPUTexture | null
  /** The sun: its shadow node, matrices and intensity are checked each frame. */
  sun(): THREE.DirectionalLight | null
  exposure(): number
  /** The world camera: a zero-size canvas makes its aspect, and every cascade built from it, NaN. */
  camera(): THREE.PerspectiveCamera
}

export interface BadFrame { frame: number; at: number; what: string; recent: string[] }

interface Slot { buffer: GPUBuffer; busy: boolean }
type Kind = 'output black' | 'output clear' | 'scene black' | 'scene NaN'

export class FrameProbe {
  /** Frames read back, and frames not read because every buffer was still being read. */
  probed = 0
  skipped = 0
  /** Frames the scene image was in (the frame went through the post chain). */
  withScene = 0
  readonly counts: Record<Kind, number> = { 'output black': 0, 'output clear': 0, 'scene black': 0, 'scene NaN': 0 }
  /** Frames with a bad image of any kind, and how many of them the test controls caused. */
  bad = 0
  testBad = 0
  /** Frames whose CPU-side values were not all finite, by where. */
  nonFiniteFrames = 0
  readonly nonFinite: Record<string, number> = {}
  readonly lastBad: BadFrame[] = []
  testsAsked = 0
  private readonly events = new RecentEvents()
  private readonly slots: Slot[] = []
  private readonly badTimes: number[] = []
  private black = 0
  private nan = 0
  private nanRestore: (() => void) | null = null
  private lastTestFrame = -1
  private nanWrite = false
  private disposed = false

  constructor(private readonly device: GPUDevice, private readonly context: GPUCanvasContext, private readonly host: ProbeHost) {
    for (let i = 0; i < SLOTS; i++) this.slots.push({ buffer: device.createBuffer({ label: `frame probe readback ${i}`, size: 2 * POINTS * ROW, usage: U.MAP_READ | U.COPY_DST }), busy: false })
  }

  note(what: string): void { this.events.note(what) }

  /** Test: the next frame drawn in play is cleared to transparent black after it draws. */
  blackNext(): void { this.black++; this.testsAsked++ }
  /** Test: the next frame drawn in play is drawn with the sun's intensity NaN. */
  nanNext(): void { this.nan++; this.testsAsked++ }

  /** Just before a frame is drawn in play. */
  beforeDraw(): void {
    if (this.disposed || !this.nan) return
    const sun = this.host.sun()
    if (!sun) return
    this.nan--
    this.nanWrite = true
    const intensity = sun.intensity
    sun.intensity = NaN
    this.nanRestore = () => { sun.intensity = intensity }
  }

  /** Just after a frame is drawn in play: check its values, and copy its texels to be read. */
  afterDraw(): void {
    if (this.disposed) {
      this.nanRestore?.(); this.nanRestore = null
      return
    }
    const frame = this.host.frames()
    this.events.pixelRatio(this.host.pixelRatio())
    const test = this.nanRestore !== null || this.black > 0
    this.checkValues(frame, test)
    this.nanRestore?.(); this.nanRestore = null
    let slot: Slot | undefined
    for (let i = 0; i < this.slots.length; i++) {
      if (!this.slots[i].busy) { slot = this.slots[i]; break }
    }
    if (!slot) { this.skipped++; if (this.black) this.black--; return }
    let output: GPUTexture
    try { output = this.context.getCurrentTexture() } catch { return }
    if (!(output.width > 0 && output.height > 0)) { if (this.black) this.black--; return }
    const rawScene = this.host.sceneTexture()
    const scene = rawScene && rawScene.width > 0 && rawScene.height > 0 ? rawScene : null
    const encoder = this.device.createCommandEncoder({ label: 'frame probe' })
    if (test && this.nanWrite && scene && scene.format === 'rgba16float' && (scene.usage & 0x02) !== 0) {
      this.nanWrite = false
      // Half float NaN (0x7e00) in every channel of the grid's first texel, queued before the copy.
      const x = Math.min(scene.width - 1, Math.floor(0.5 / GRID * scene.width))
      const y = Math.min(scene.height - 1, Math.floor(0.5 / GRID * scene.height))
      this.device.queue.writeTexture({ texture: scene, origin: { x, y } }, new Uint16Array([0x7e00, 0x7e00, 0x7e00, 0x7e00]), { bytesPerRow: 8 }, { width: 1, height: 1 })
    } else if (test && this.nanWrite) {
      this.nanWrite = false
    }
    if (this.black) {
      this.black--
      const pass = encoder.beginRenderPass({ colorAttachments: [{ view: output.createView(), loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 0 } }] })
      pass.end()
    }
    const copy = (texture: GPUTexture, base: number) => {
      for (let i = 0; i < POINTS; i++) {
        const x = Math.min(texture.width - 1, Math.floor(((i % GRID) + 0.5) / GRID * texture.width))
        const y = Math.min(texture.height - 1, Math.floor((Math.floor(i / GRID) + 0.5) / GRID * texture.height))
        encoder.copyTextureToBuffer({ texture, origin: { x, y } }, { buffer: slot.buffer, offset: (base + i) * ROW, bytesPerRow: ROW }, { width: 1, height: 1 })
      }
    }
    copy(output, 0)
    if (scene) copy(scene, POINTS)
    this.device.queue.submit([encoder.finish()])
    slot.busy = true
    void this.read(slot, frame, output.format, scene?.format ?? null, test)
  }

  private async read(slot: Slot, frame: number, outputFormat: GPUTextureFormat, sceneFormat: GPUTextureFormat | null, test: boolean): Promise<void> {
    let mapped = false
    try {
      await slot.buffer.mapAsync(MAP_READ_MODE)
      mapped = true
      if (this.disposed) return
      const bytes = new Uint8Array(slot.buffer.getMappedRange().slice(0))
      slot.buffer.unmap()
      mapped = false
      this.probed++
      const kinds: Kind[] = []
      const out = readTexels(bytes, 0, outputFormat)
      if (out) {
        if (out.every(t => t[3] === 0)) kinds.push('output clear')
        else if (out.every(t => Math.max(t[0], t[1], t[2]) <= 1 / 255)) kinds.push('output black')
      }
      const scene = sceneFormat ? readTexels(bytes, POINTS, sceneFormat) : null
      if (scene) {
        this.withScene++
        if (scene.some(t => t.some(v => !Number.isFinite(v)))) kinds.push('scene NaN')
        else if (scene.every(t => Math.max(t[0], t[1], t[2]) <= 0)) kinds.push('scene black')
      }
      if (kinds.length) this.record(frame, kinds.join(', '), test, kinds)
    } catch { /* A lost device: the loss record says so. */ } finally {
      if (mapped) { try { slot.buffer.unmap() } catch { /* already unmapped or lost */ } }
      slot.busy = false
    }
  }

  private record(frame: number, what: string, test: boolean, kinds: Kind[] = []): void {
    for (const k of kinds) this.counts[k]++
    this.bad++
    // A test frame is counted once, whether its values, its image or both show it.
    if (test && frame !== this.lastTestFrame) { this.testBad++; this.lastTestFrame = frame }
    const t = now()
    this.badTimes.push(t)
    while (this.badTimes.length && t - this.badTimes[0] > 60) this.badTimes.shift()
    this.lastBad.push({ frame, at: t, what: test ? `${what} (test)` : what, recent: this.events.within(RECENT_S, t) })
    if (this.lastBad.length > 5) this.lastBad.shift()
  }

  /** Restore any pending test override and destroy readback GPU buffers. */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.nanRestore?.()
    this.nanRestore = null
    this.badTimes.length = 0
    for (const slot of this.slots) slot.buffer.destroy()
  }

  /** Not-finite values the frame's lighting rests on, by where. Cheap: a few matrices. */
  private checkValues(frame: number, test: boolean): void {
    let where: string[] | null = null
    if (!Number.isFinite(this.host.exposure())) (where ??= []).push('exposure')
    const camera = this.host.camera()
    if (!Number.isFinite(camera.aspect) || !finite(camera.projectionMatrix.elements) || !finite(camera.matrixWorld.elements)) (where ??= []).push('camera')
    const sun = this.host.sun()
    if (sun) {
      const c = sun.color, sp = sun.position, tp = sun.target.position
      if (!Number.isFinite(sun.intensity) ||
          !Number.isFinite(c.r) || !Number.isFinite(c.g) || !Number.isFinite(c.b) ||
          !Number.isFinite(sp.x) || !Number.isFinite(sp.y) || !Number.isFinite(sp.z) ||
          !Number.isFinite(tp.x) || !Number.isFinite(tp.y) || !Number.isFinite(tp.z)) {
        (where ??= []).push('sun light')
      }
      const csm = (sun.shadow as { shadowNode?: CascadeNode }).shadowNode
      if (sun.castShadow && csm) {
        if (csm.breaks && !finite(csm.breaks)) (where ??= []).push('cascade splits')
        const lights = csm.lights
        if (lights) {
          for (let i = 0; i < lights.length; i++) {
            const shadow = lights[i].shadow
            if (!shadow) continue
            if (!finite(shadow.camera.projectionMatrix.elements) || !finite(shadow.camera.matrixWorldInverse.elements) || !finite(shadow.matrix.elements)) { (where ??= []).push('cascade matrices'); break }
          }
        }
        if (!finite(sun.shadow.matrix.elements)) (where ??= []).push('shadow matrix')
        const s = sun.shadow
        if (!Number.isFinite(s.bias) || !Number.isFinite(s.normalBias) || !Number.isFinite(s.radius) || !Number.isFinite(s.intensity)) (where ??= []).push('shadow settings')
      }
    }
    if (!where) return
    this.nonFiniteFrames++
    for (let i = 0; i < where.length; i++) {
      const w = where[i]
      this.nonFinite[w] = (this.nonFinite[w] ?? 0) + 1
    }
    this.record(frame, `non-finite ${where.join(', ')}`, test)
  }

  /** Bad frames in the last minute. */
  lastMinute(): number { const t = now(); while (this.badTimes.length && t - this.badTimes[0] > 60) this.badTimes.shift(); return this.badTimes.length }

  /**
   * For the on-screen counter (ui/flashCounter.ts): four lines of at most 22 characters, whole on a
   * 320 px phone with five-digit frame counts and three-digit counts. Rates, test counts and the
   * 15 s notes are in the report.
   */
  counterLines(): string {
    const c = this.counts
    const sceneBad = c['scene black'] + c['scene NaN'], outBad = c['output black'] + c['output clear']
    const last = this.lastBad.at(-1)
    return `Black ${sceneBad + outBad} of ${this.probed}\n` +
      `scene ${sceneBad}  output ${outBad}\n` +
      `NaN ${c['scene NaN']}  clear ${c['output clear']}\n` +
      `values ${this.nonFiniteFrames}${last ? `  #${last.frame}` : ''}`
  }

  /** For the copied report. */
  reportLines(): string[] {
    const c = this.counts
    const where = Object.entries(this.nonFinite).map(([w, n]) => `${w} ${n}`).join(', ')
    return [
      `Frame probe: ${this.probed} frames read (${this.withScene} with the scene image, ${this.skipped} not read); output black ${c['output black']}, output transparent ${c['output clear']}, scene black ${c['scene black']}, scene NaN or infinite ${c['scene NaN']}`,
      `  non-finite values: ${this.nonFiniteFrames} frames${where ? ` (${where})` : ''}${this.testsAsked ? `; ${this.testBad} of ${this.testsAsked} test frames counted` : ''}`,
      ...this.lastBad.map(b => `  frame ${b.frame}: ${b.what}; last ${RECENT_S} s: ${b.recent.join('; ') || 'nothing noted'}`),
    ]
  }
}

interface CascadeNode {
  breaks?: number[]
  lights?: { shadow?: { camera: THREE.Camera; matrix: THREE.Matrix4 } }[]
}

function finite(values: ArrayLike<number>): boolean {
  for (let i = 0; i < values.length; i++) if (!Number.isFinite(values[i])) return false
  return true
}

/** The grid's texels as [r, g, b, a] in 0..1 (8-bit formats) or as stored (half float); null for a format not read. */
function readTexels(bytes: Uint8Array, base: number, format: GPUTextureFormat): number[][] | null {
  const isBgra = format === 'bgra8unorm' || format === 'bgra8unorm-srgb'
  const isRgba = format === 'rgba8unorm' || format === 'rgba8unorm-srgb'
  const isF16 = format === 'rgba16float'
  const isF32 = format === 'rgba32float'
  if (!isBgra && !isRgba && !isF16 && !isF32) return null
  const out: number[][] = new Array(POINTS)
  const view = (isF16 || isF32) ? new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength) : null
  const inv255 = 1 / 255
  for (let i = 0; i < POINTS; i++) {
    const o = (base + i) * ROW
    if (isBgra) out[i] = [bytes[o + 2] * inv255, bytes[o + 1] * inv255, bytes[o] * inv255, bytes[o + 3] * inv255]
    else if (isRgba) out[i] = [bytes[o] * inv255, bytes[o + 1] * inv255, bytes[o + 2] * inv255, bytes[o + 3] * inv255]
    else if (isF16) out[i] = [half(view!.getUint16(o, true)), half(view!.getUint16(o + 2, true)), half(view!.getUint16(o + 4, true)), half(view!.getUint16(o + 6, true))]
    else out[i] = [view!.getFloat32(o, true), view!.getFloat32(o + 4, true), view!.getFloat32(o + 8, true), view!.getFloat32(o + 12, true)]
  }
  return out
}

/** IEEE half float to number, NaN and infinity kept. */
export function half(h: number): number {
  const s = h & 0x8000 ? -1 : 1, e = (h >> 10) & 0x1f, f = h & 0x3ff
  if (e === 0) return s * f * 2 ** -24
  if (e === 31) return f ? NaN : s * Infinity
  return s * (1 + f / 1024) * 2 ** (e - 15)
}
