import type { Vector2 } from 'three/webgpu'

/**
 * Keeps the drawing buffer and the camera's aspect on the canvas's real laid-out size.
 *
 * Sizing on the window's resize event alone could stick. On an iPhone turning between
 * portrait and landscape, Safari can fire its last resize while the window still reports a
 * half-turned size (the owner's v26.11.2201 screenshot: the world drawn for a square, aspect
 * 1, stretched 2.17 times over a landscape screen), and no later event follows to correct
 * it. The size is now measured from the canvas itself, by the resize event and by a
 * ResizeObserver that reports the settled layout, and checked again before every drawn
 * frame. Whatever order the events arrive in, the next frame converges on the true size.
 * The post chain's targets and the temporal pass follow the drawing buffer by themselves.
 *
 * Applying a size clears the canvas, so outside the resize event the change is made only
 * just before a frame is drawn: a frame in between shows the old picture, never black.
 */
export const ASPECT_SLACK = 0.01

/** The renderer's part: three's WebGPURenderer. */
export interface SizedRenderer {
  getSize(target: Vector2): Vector2
  setSize(width: number, height: number, updateStyle?: boolean): void
}

/** The camera's part: a PerspectiveCamera. */
export interface AspectCamera {
  aspect: number
  updateProjectionMatrix(): void
}

export class ViewFit {
  /** The canvas's size in CSS pixels, as last measured. Zero until measured. */
  width = 0
  height = 0
  private invWidth = 0
  constructor(private readonly renderer: SizedRenderer, private readonly camera: AspectCamera, private readonly scratch: Vector2) {}

  /** Record the canvas's size. A hidden, unlaid-out, or non-finite canvas size is ignored. */
  measure(width: number, height: number): void {
    const w = Math.round(width), h = Math.round(height)
    if (Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0) { this.width = w; this.height = h; this.invWidth = 1 / w }
  }

  /** Whether the renderer or the camera disagrees with the measured size. No allocation. */
  get stale(): boolean {
    const { width, height } = this
    if (!width || !height) return false
    const size = this.renderer.getSize(this.scratch)
    return size.x !== width || size.y !== height || !(Math.abs(this.camera.aspect * height * this.invWidth - 1) <= ASPECT_SLACK)
  }

  /**
   * Bring the renderer and the camera to the measured size. Returns whether anything changed.
   * The aspect is compared with slack: the temporal pass sets it from the whole-pixel buffer,
   * a fraction of a per cent off the CSS ratio, and that must not count as a change.
   */
  fit(): boolean {
    const { width, height } = this
    if (!width || !height) return false
    const size = this.renderer.getSize(this.scratch)
    const sizeDiff = size.x !== width || size.y !== height
    if (!sizeDiff && Math.abs(this.camera.aspect * height * this.invWidth - 1) <= ASPECT_SLACK) return false
    if (sizeDiff) this.renderer.setSize(width, height, false)
    this.camera.aspect = width / height
    this.camera.updateProjectionMatrix()
    return true
  }
}

/** Minimal laid-out canvas surface used to measure CSS dimensions. */
export interface CanvasViewportTarget {
  readonly clientWidth: number
  readonly clientHeight: number
}

export interface ViewportEventSource {
  addEventListener(type: string, listener: () => void, options?: { signal?: AbortSignal }): void
}

export interface CanvasViewportEnv {
  readonly window: ViewportEventSource & { readonly innerWidth: number; readonly innerHeight: number }
  readonly visualViewport?: (ViewportEventSource & { readonly width: number; readonly height: number }) | null
  readonly screenOrientation?: ViewportEventSource | null
  readonly observeResize?: (onResize: (width: number, height: number) => void) => (() => void)
  readonly setTimeout?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>
  readonly clearTimeout?: (id: ReturnType<typeof setTimeout>) => void
  readonly orientationSettleMs?: number
}

/**
 * Read the canvas's laid-out CSS size, falling back to the dynamic visual viewport and then
 * window inner size before the canvas has laid out.
 */
export function measureCanvasViewport(
  canvas: CanvasViewportTarget,
  env: Pick<CanvasViewportEnv, 'window' | 'visualViewport'>,
): { width: number; height: number } {
  if (canvas.clientWidth > 0 && canvas.clientHeight > 0) {
    return { width: canvas.clientWidth, height: canvas.clientHeight }
  }
  const vv = env.visualViewport
  if (vv && vv.width > 0 && vv.height > 0) {
    return { width: vv.width, height: vv.height }
  }
  return { width: env.window.innerWidth, height: env.window.innerHeight }
}

/**
 * Keep `fit` in step with the canvas across window resizes, dynamic mobile toolbar transitions
 * (`visualViewport.resize`), orientation flips (`orientationchange` + settled re-check for iOS
 * Safari's delayed layout settle), and `ResizeObserver` callbacks (#19).
 */
export function watchCanvasViewport(
  canvas: CanvasViewportTarget,
  fit: Pick<ViewFit, 'measure'>,
  onMeasured: (source: 'viewport' | 'observer') => void,
  env: CanvasViewportEnv,
): () => void {
  const abort = new AbortController()
  const opts = { signal: abort.signal }
  const schedule = env.setTimeout ?? ((fn, ms) => setTimeout(fn, ms))
  const cancel = env.clearTimeout ?? (id => clearTimeout(id))
  const settleMs = env.orientationSettleMs ?? 250
  let settleTimer: ReturnType<typeof setTimeout> | undefined

  const syncViewport = () => {
    const { width, height } = measureCanvasViewport(canvas, env)
    fit.measure(width, height)
    onMeasured('viewport')
  }
  const onOrientation = () => {
    syncViewport()
    if (settleTimer !== undefined) cancel(settleTimer)
    settleTimer = schedule(() => { settleTimer = undefined; syncViewport() }, settleMs)
  }

  env.window.addEventListener('resize', syncViewport, opts)
  env.visualViewport?.addEventListener('resize', syncViewport, opts)
  env.window.addEventListener('orientationchange', onOrientation, opts)
  env.screenOrientation?.addEventListener('change', onOrientation, opts)

  const stopObserver = env.observeResize?.((width, height) => {
    fit.measure(width, height)
    onMeasured('observer')
  })

  return () => {
    if (settleTimer !== undefined) { cancel(settleTimer); settleTimer = undefined }
    abort.abort()
    stopObserver?.()
  }
}
