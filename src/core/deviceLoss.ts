/**
 * One way out when the WebGPU device or its instance goes away.
 *
 * A GPU process crash, a driver reset, sleep and wake or a phone reclaiming the GPU drops the
 * page's WebGPU instance. three.js wraps every pipeline creation in pushErrorScope and
 * popErrorScope().then(...) with no rejection handler, so each scope still open, and each one
 * opened later, rejects with "Instance dropped in popErrorScope" as an unhandled rejection: a
 * page error per pipeline, 2,580 in under a minute on a hosted Linux runner's software
 * WebGPU. And three only stops drawing when device.lost reports a reason other than
 * 'destroyed', so a device destroyed by anyone but the game left a frozen canvas and no notice.
 *
 * guardDevice makes every such sign one event: the renderer is marked lost (three's render,
 * compute and compile paths return early from then on), its onDeviceLost runs once with the
 * reason, and a rejected popErrorScope resolves as "no error" instead of escaping. The caller's
 * onDeviceLost shows the Reload notice (diagnostics.ts), the same path a lost WebGL context takes.
 * There is no live switch to WebGL 2: every material and target would have to be rebuilt.
 */

import { getConsoleFunction, setConsoleFunction } from 'three/webgpu'

// Three catches the native rejection, then logs the reason once for each material.
// Tag only rejections whose own device has been lost. Other renderers may be healthy.
const LOST_PIPELINE = 'Mira covered pipeline rejected on a lost device'
const LOST_DIAG_RE = /instance dropped|device (?:was )?(?:lost|destroyed)|valid external instance reference no longer exists/i
const LOST_PIPELINE_RE = /a valid external instance reference no longer exists|instance dropped/i
const GPU_CALL_RE = /on 'GPU[A-Za-z]+'/
let filteringLostPipelines = false
function silenceLostPipelineDetails(): void {
  if (filteringLostPipelines) return
  filteringLostPipelines = true
  const previous = getConsoleFunction()
  setConsoleFunction((level, message, ...args) => {
    if (level === 'error' && message.startsWith('THREE.WebGPURenderer: Async render pipeline creation failed (') &&
        message.endsWith(': ' + LOST_PIPELINE)) return
    if (previous) previous(level, message, ...args)
    else {
      const trace = args[0] as { isStackTrace?: boolean; getError?(message: string): unknown } | undefined
      if (trace?.isStackTrace && trace.getError) console[level](trace.getError(message))
      else console[level](message, ...args)
    }
  })
}

/** What three's WebGPURenderer exposes that this needs. */
export interface GuardedRenderer {
  backend: unknown
  onDeviceLost: (info: DeviceLossInfo) => void
  dispose?: () => void
  _isDeviceLost?: boolean
  /** Set while the renderer is being disposed by us: a loss then is ours. */
  __miraDisposing?: boolean
}
export interface DeviceLossInfo { api: string; message: string; reason: string | null; originalEvent?: unknown }

interface ShaderDiagnostics {
  _reportShaderDiagnostics(stages: unknown, label: string): Promise<void>
}

interface GuardableDevice {
  lost: Promise<{ reason?: string; message?: string }>
  popErrorScope: () => Promise<unknown>
  createRenderPipelineAsync?: GPUDevice['createRenderPipelineAsync']
}

/**
 * Install the guard on a WebGPU renderer's device. Does nothing on the WebGL backend. Returns
 * true when installed. Safe to call once per renderer; a second call is ignored.
 */
export function guardDevice(renderer: GuardedRenderer): boolean {
  const backend = renderer.backend as { device?: GuardableDevice; pipelineUtils?: ShaderDiagnostics; __miraGuarded?: boolean } | undefined
  const device = backend?.device
  if (!backend || !device || backend.__miraGuarded) return false
  backend.__miraGuarded = true
  let disposing = false
  const lose = (reason: string | null, message: string, originalEvent?: unknown) => {
    if (renderer._isDeviceLost) return
    renderer.onDeviceLost({ api: 'WebGPU', message, reason, originalEvent })
    // three's own handler sets this; set it here too in case onDeviceLost was replaced.
    renderer._isDeviceLost = true
  }

  const cancelled = { pipelines: 0, shaderDiagnostics: 0 }
  let reported = false
  let summaryTimer: ReturnType<typeof setTimeout> | undefined
  const recordCancellation = (kind: keyof typeof cancelled) => {
    cancelled[kind]++
    if (reported || disposing) return
    clearTimeout(summaryTimer)
    summaryTimer = setTimeout(() => {
      summaryTimer = undefined
      reported = true
      console.warn('WebGPU device lost during pipeline preparation; outstanding render pipelines and shader diagnostics were cancelled.', cancelled)
    }, 100)
  }

  // Three reads module diagnostics only after a pipeline error. Catch at that call site:
  // it includes modules created before this guard and leaves normal compilation untouched.
  const utils = backend.pipelineUtils
  if (typeof utils?._reportShaderDiagnostics === 'function') {
    const report = utils._reportShaderDiagnostics.bind(utils)
    utils._reportShaderDiagnostics = async (stages, label) => {
      try { await report(stages, label) } catch (error) {
        if (!renderer._isDeviceLost || !LOST_DIAG_RE.test(errorMessage(error))) throw error
        recordCancellation('shaderDiagnostics')
      }
    }
  }
  const create = device.createRenderPipelineAsync?.bind(device)
  if (create) {
    device.createRenderPipelineAsync = async descriptor => {
      try { return await create(descriptor) } catch (error) {
        const message = errorMessage(error)
        if (!renderer._isDeviceLost && LOST_PIPELINE_RE.test(message)) {
          lose('unknown', message, error)
        }
        if (!renderer._isDeviceLost) throw error
        silenceLostPipelineDetails()
        recordCancellation('pipelines')
        throw new Error(LOST_PIPELINE, { cause: error })
      }
    }
  }

  // A rejected scope means the instance is gone: report the loss once and answer three's
  // .then() with "no error", so nothing reaches the page as an unhandled rejection.
  const pop = device.popErrorScope.bind(device)
  const onPopFulfilled = (result: unknown) => (renderer._isDeviceLost ? null : result)
  const onPopRejected = (error: unknown) => { lose('unknown', errorMessage(error)); return null }
  device.popErrorScope = () => {
    let pending: Promise<unknown>
    try { pending = pop() } catch (error) { lose('unknown', errorMessage(error)); return Promise.resolve(null) }
    return pending.then(onPopFulfilled, onPopRejected)
  }

  // three ignores reason 'destroyed' (its own dispose destroys the device). Anything else that
  // destroys it leaves the game drawing into nothing, so count it as a loss unless the
  // renderer is being disposed.
  if (renderer.dispose) {
    const dispose = renderer.dispose.bind(renderer)
    renderer.dispose = () => {
      disposing = true
      renderer.__miraDisposing = true
      if (summaryTimer !== undefined) { clearTimeout(summaryTimer); summaryTimer = undefined }
      dispose()
    }
  }
  // Safari gives no message, and reports a GPU process that crashed or was killed with reason
  // 'destroyed' (lossRecord.ts): the message is passed on as given, never invented, and the
  // notice words that case itself (renderOptions.ts deviceLostMessage).
  device.lost.then(info => {
    if (info?.reason === 'destroyed' && !disposing) lose('destroyed', info.message ?? '', info)
  }, () => { /* A lost promise never rejects; nothing to report if one does. */ })
  return true
}

/**
 * Run one frame's work (updates and drawing) so a lost device cannot throw into the page.
 *
 * Two windows matter. Once the renderer is marked lost, three's render, compute and compile
 * return early, and the game makes no other renderer calls in `work` (Game.frame skips its
 * draw), so the frame touches the GPU not at all. Before that, between the instance dropping and
 * device.lost resolving, three may still create a buffer for something drawn for the first
 * time, and Chrome then throws synchronously ("createBuffer failed, size (48) is too large for
 * the implementation when mappedAtCreation == true", v26.11.1901's hosted check): an uncaught
 * page error out of the animation frame. Such a throw from a WebGPU call is held here instead.
 * If the loss is reported within LOSS_CONFIRM_MS it was the loss and stays silent; if not, it
 * was a real error and is thrown then, so a genuine bug is never hidden.
 */
export function runGuarded(renderer: GuardedRenderer, work: () => void): void {
  if (!renderer._isDeviceLost) {
    try { work() } catch (error) { if (!holdGpuError(renderer, error)) throw error }
    return
  }
  try { work() } catch (error) {
    // Lost already: a WebGPU call failing now is the loss, not news.
    if (!isGpuCallError(error)) throw error
  }
}

/** How long a WebGPU call's error waits for the device loss that would explain it. */
export const LOSS_CONFIRM_MS = 2000
const held = new WeakSet<GuardedRenderer>()
function holdGpuError(renderer: GuardedRenderer, error: unknown): boolean {
  if (!isGpuCallError(error)) return false
  if (held.has(renderer)) return true
  held.add(renderer)
  setTimeout(() => {
    held.delete(renderer)
    if (!renderer._isDeviceLost && !renderer.__miraDisposing) throw error
  }, LOSS_CONFIRM_MS)
  return true
}

/** An exception thrown by a WebGPU API call ("Failed to execute 'createBuffer' on 'GPUDevice': ..."). */
export function isGpuCallError(error: unknown): boolean {
  return GPU_CALL_RE.test(errorMessage(error))
}

function errorMessage(error: unknown): string {
  return (error as { message?: string } | null)?.message || String(error)
}
