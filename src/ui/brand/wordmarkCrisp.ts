/**
 * The in-space wordmark's letters at higher resolution than the galaxy canvas. This transparent
 * canvas runs the galaxy's own fragment shader compiled with MARK_ONLY, which keeps the camera,
 * the worlds that hide the letters, and the shafts that light them, and writes only the letters
 * with their coverage as alpha.
 *
 * The canvas is sized and positioned strictly to the letters' padded bounding box (snapped to a
 * coarse CSS grid to avoid reallocations during gentle motion), passing its pixel origin via
 * `uMarkOrigin` so the compositor blends only the letter box rather than a full-screen 3x layer.
 */
import { WordmarkField } from './wordmarkField'
import { FIELD_UNIT } from './logoRenderer'
import { flushWarmed, linkProgram } from '../galaxy/programWarm'

export interface CssBox { x: number; y: number; width: number; height: number }

const PAD_CSS = 8
const SNAP_CSS = 8

export interface CrispSubRect {
  /** Full host size in device pixels (passed as uSize). */
  fullWidth: number
  fullHeight: number
  /** Sub-canvas backing size in device pixels. */
  width: number
  height: number
  /** Bottom-up WebGL pixel origin of the sub-canvas inside the full host (passed as uMarkOrigin). */
  originX: number
  originY: number
  /** CSS placement relative to the host. */
  cssLeft: number
  cssTop: number
  cssWidth: number
  cssHeight: number
}

/** Compute the snapped sub-canvas rectangle covering `box` inside `hostWidth x hostHeight`. */
export function crispSubRect(box: CssBox, hostWidth: number, hostHeight: number, ratio: number): CrispSubRect | null {
  if (!(hostWidth > 0) || !(hostHeight > 0) || !(ratio > 0)
    || !Number.isFinite(hostWidth + hostHeight + ratio + box.x + box.y + box.width + box.height)) return null
  const fullWidth = Math.max(1, Math.round(hostWidth * ratio))
  const fullHeight = Math.max(1, Math.round(hostHeight * ratio))
  const leftCss = Math.max(0, Math.floor((box.x - PAD_CSS) / SNAP_CSS) * SNAP_CSS)
  const topCss = Math.max(0, Math.floor((box.y - PAD_CSS) / SNAP_CSS) * SNAP_CSS)
  const rightCss = Math.min(hostWidth, Math.ceil((box.x + box.width + PAD_CSS) / SNAP_CSS) * SNAP_CSS)
  const bottomCss = Math.min(hostHeight, Math.ceil((box.y + box.height + PAD_CSS) / SNAP_CSS) * SNAP_CSS)
  const x0 = Math.max(0, Math.min(fullWidth, Math.round(leftCss * ratio)))
  const x1 = Math.max(0, Math.min(fullWidth, Math.round(rightCss * ratio)))
  const yTop = Math.max(0, Math.min(fullHeight, Math.round(topCss * ratio)))
  const yBot = Math.max(0, Math.min(fullHeight, Math.round(bottomCss * ratio)))
  const width = x1 - x0
  const height = yBot - yTop
  if (width <= 0 || height <= 0) return null
  return {
    fullWidth,
    fullHeight,
    width,
    height,
    originX: x0,
    originY: fullHeight - yBot,
    cssLeft: x0 / ratio,
    cssTop: yTop / ratio,
    cssWidth: width / ratio,
    cssHeight: height / ratio,
  }
}

export class WordmarkCrisp {
  readonly canvas: HTMLCanvasElement
  readonly ok: boolean
  private readonly gl: WebGL2RenderingContext | null
  private program: WebGLProgram | null = null
  private field: WordmarkField | null = null
  private vao: WebGLVertexArrayObject | null = null
  private disposed = false
  private readonly locations: Record<string, WebGLUniformLocation | null> = {}
  private shown = false
  private bufWidth = 0
  private bufHeight = 0
  private lastFullWidth = 0
  private lastFullHeight = 0
  private lastLeft = NaN
  private lastTop = NaN
  private lastWidth = NaN
  private lastHeight = NaN
  private readonly lookupLocation = (name: string) => this.locations[name] ?? null
  private readonly bindField = () => { this.field!.bind(this.lookupLocation); this.gl!.useProgram(this.program) }

  /** The pass's canvas and context, made ahead so its programs can compile in the background (programWarm.ts). */
  static context(): { canvas: HTMLCanvasElement; gl: WebGL2RenderingContext | null } {
    const canvas = document.createElement('canvas')
    canvas.className = 'wordmark-crisp'; canvas.setAttribute('aria-hidden', 'true')
    canvas.style.cssText = 'position:absolute;left:0;top:0;width:0;height:0;pointer-events:none;visibility:hidden'
    return { canvas, gl: canvas.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false }) }
  }

  constructor(vertex: string, fragment: string, names: readonly string[], made = WordmarkCrisp.context()) {
    this.canvas = made.canvas
    const gl = this.gl = made.gl
    if (!gl) { this.ok = false; return }
    const compile = (v: string, f: string) => {
      const program = linkProgram(gl, v, f)
      if (!program) return null
      if (gl.getProgramParameter(program, gl.LINK_STATUS)) return program
      console.warn('Mira wordmark pass failed; the galaxy draws the letters.', gl.getProgramInfoLog(program)); gl.deleteProgram(program); return null
    }
    this.program = compile(vertex, fragment.replace('#version 300 es\n', '#version 300 es\n#define MARK_ONLY\n'))
    this.field = new WordmarkField(gl, compile, FIELD_UNIT)
    if (!this.program || !this.field.ok) { this.ok = false; this.dispose(); return }
    gl.useProgram(this.program)
    for (const name of names) this.locations[name] = gl.getUniformLocation(this.program, name)
    // Samplers the pass never reads, kept off the field's unit and off each other's.
    gl.uniform1i(this.locations.uMaps, 0); gl.uniform1i(this.locations.uClose, 1)
    this.vao = gl.createVertexArray()
    gl.bindVertexArray(this.vao)
    this.ok = true
  }

  hide(): void {
    if (this.shown) { this.canvas.style.visibility = 'hidden'; this.shown = false }
  }

  /**
   * Draws the letters inside `box` (CSS pixels of the host), or hides when it is null.
   * `set` sets the galaxy's frame uniforms on this context for a full host target of size
   * `fullWidth x fullHeight`; this pass shifts `uMarkOrigin` to draw into the smaller box canvas.
   */
  draw(box: CssBox | null, hostWidth: number, hostHeight: number, ratio: number, pixelsPerUnit: number, set: (gl: WebGL2RenderingContext, u: Record<string, WebGLUniformLocation | null>, width: number, height: number, bind: () => void) => void): void {
    const gl = this.gl
    if (!this.ok || !gl || gl.isContextLost()) return
    if (!box) { this.hide(); return }
    const rect = crispSubRect(box, hostWidth, hostHeight, ratio)
    if (!rect) { this.hide(); return }
    // Grow the backing WebGL2 canvas monotonically in 64 px steps (clamped to host size) so
    // dragging the 3D-anchored wordmark never triggers per-frame swapchain reallocations on Android ANGLE.
    if (rect.fullWidth !== this.lastFullWidth || rect.fullHeight !== this.lastFullHeight) {
      this.lastFullWidth = rect.fullWidth
      this.lastFullHeight = rect.fullHeight
      if (this.bufWidth > rect.fullWidth) this.bufWidth = rect.fullWidth
      if (this.bufHeight > rect.fullHeight) this.bufHeight = rect.fullHeight
    }
    if (this.bufWidth < rect.width || this.bufHeight < rect.height) {
      this.bufWidth = Math.min(rect.fullWidth, Math.max(this.bufWidth, Math.ceil((rect.width + 64) / 64) * 64))
      this.bufHeight = Math.min(rect.fullHeight, Math.max(this.bufHeight, Math.ceil((rect.height + 64) / 64) * 64))
    }
    if (this.canvas.width !== this.bufWidth || this.canvas.height !== this.bufHeight) {
      this.canvas.width = this.bufWidth
      this.canvas.height = this.bufHeight
    }
    const yTop = rect.fullHeight - rect.originY - rect.height
    const bx0 = Math.max(0, Math.min(rect.originX, rect.fullWidth - this.bufWidth))
    const byTop = Math.max(0, Math.min(yTop, rect.fullHeight - this.bufHeight))
    const cssLeft = bx0 / ratio
    const cssTop = byTop / ratio
    const cssWidth = this.bufWidth / ratio
    const cssHeight = this.bufHeight / ratio
    const leftQ = Math.round(cssLeft * 100), topQ = Math.round(cssTop * 100)
    const widthQ = Math.round(cssWidth * 100), heightQ = Math.round(cssHeight * 100)
    if (leftQ !== this.lastLeft || topQ !== this.lastTop || widthQ !== this.lastWidth || heightQ !== this.lastHeight) {
      this.lastLeft = leftQ; this.lastTop = topQ; this.lastWidth = widthQ; this.lastHeight = heightQ
      this.canvas.style.transform = `translate(${cssLeft}px, ${cssTop}px)`
      this.canvas.style.width = `${cssWidth}px`
      this.canvas.style.height = `${cssHeight}px`
    }
    this.field!.ensure(pixelsPerUnit * ratio, null)
    const vx = rect.originX - bx0
    const vy = (byTop + this.bufHeight) - (yTop + rect.height)
    const markOriginX = bx0
    const markOriginY = rect.fullHeight - (byTop + this.bufHeight)
    gl.disable(gl.SCISSOR_TEST)
    gl.viewport(0, 0, this.bufWidth, this.bufHeight)
    gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT)
    gl.enable(gl.SCISSOR_TEST)
    gl.scissor(vx, vy, rect.width, rect.height)
    gl.viewport(vx, vy, rect.width, rect.height)
    gl.useProgram(this.program)
    set(gl, this.locations, rect.fullWidth, rect.fullHeight, this.bindField)
    gl.uniform2f(this.locations.uMarkOrigin, markOriginX, markOriginY)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
    gl.disable(gl.SCISSOR_TEST)
    if (!this.shown) { this.canvas.style.visibility = 'visible'; this.shown = true }
  }

  /** The last bake of this pass's own field, in milliseconds. */
  get bakeMs(): number { return this.field?.lastBakeMs ?? 0 }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    const gl = this.gl
    this.field?.dispose(); this.field = null
    if (gl && !gl.isContextLost()) {
      if (this.vao) gl.deleteVertexArray(this.vao)
      if (this.program) gl.deleteProgram(this.program)
      flushWarmed(gl)
    }
    this.vao = null; this.program = null
    gl?.getExtension('WEBGL_lose_context')?.loseContext()
    this.canvas.remove()
  }
}
