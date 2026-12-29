/** The wait's last stretch, by how many shaders are still open. On the owner's Pixel 11 Pro 12 are open about 0.4 s before its end. */
export const BUSY_OPEN = 12
/** It ends after this long, whatever the wait does. */
export const BUSY_MS = 600
/** About how long the chip works on one submission. */
export const BUSY_TURN_MS = 9
export const BUSY_PASSES = 64
/** GPUTextureUsage.RENDER_ATTACHMENT, fixed by the WebGPU specification: this module loads where WebGPU does not exist. */
const RENDER_ATTACHMENT = 0x10

/** One full-screen pass of the picture that is ready to draw: its shader, what it reads, and what it is drawn into. */
export interface ReadyPass {
  readonly name: string
  readonly format: GPUTextureFormat; readonly width: number; readonly height: number
  /** The format of the depth it is drawn with, if it has one. */
  readonly depth?: GPUTextureFormat
  /** What records its one draw. Nothing when three no longer has it, or has replaced something it reads. */
  draw(): ((pass: GPURenderPassEncoder) => void) | undefined
}
interface Waiting { readonly waitedFor: number; readyPass(): ReadyPass | undefined }
/** What it did, for the entry's measures and a browser check. */
export interface BusyChip { pass: string; at: number; submissions: number; passes: number; most: number; scriptMs: number; chipMs: number; longestMs: number; ms: number }

/**
 * While the entry waits for its last shaders the graphics chip has nothing to do, and a phone may turn its clock down: the
 * first half second in view would then be drawn at the lowest one (#1477). This gives the chip work that costs the page
 * almost nothing: one full-screen pass that is built already, into a spare texture nobody reads, some times over in one
 * submission, and the next when the chip has finished that. Nothing is built for it, and nobody waits for it.
 * Returns what stops it, which tells what was done.
 */
export function keepChipBusy(device: GPUDevice, waiting: Waiting, go: () => boolean, failed: (error: unknown) => void): () => BusyChip {
  const did: BusyChip = { pass: '', at: 0, submissions: 0, passes: 0, most: 0, scriptMs: 0, chipMs: 0, longestMs: 0, ms: 0 }
  let on = true, target: GPURenderPassDescriptor | undefined, ready: ReadyPass | undefined
  const spares: GPUTexture[] = []
  const spare = (format: GPUTextureFormat) => {
    const texture = device.createTexture({ label: 'busy chip', size: [ready!.width, ready!.height], format, usage: RENDER_ATTACHMENT })
    spares.push(texture)
    return texture.createView()
  }
  /** Choose a pass and make what it is drawn into. False when none is ready. */
  const choose = (): boolean => {
    ready = waiting.readyPass()
    if (!ready) return false
    for (const texture of spares.splice(0)) texture.destroy()
    did.pass = `${ready.name} ${ready.width}x${ready.height} ${ready.format}`
    target = { colorAttachments: [{ view: spare(ready.format), loadOp: 'clear', storeOp: 'store' }],
      depthStencilAttachment: ready.depth && { view: spare(ready.depth), depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'discard' } }
    return true
  }
  const stop = () => {
    if (on && did.at) did.ms = performance.now() - did.at
    on = false
    // The device keeps them until the submission that uses them is through.
    for (const texture of spares.splice(0)) texture.destroy()
    return did
  }
  const submit = (passes: number): boolean => {
    const start = performance.now(), draw = ready!.draw()
    if (!draw) return false
    const encoder = device.createCommandEncoder({ label: 'busy chip' })
    // A pass each: a phone's chip shades only the last of several opaque layers within one.
    for (let i = 0; i < passes; i++) {
      const pass = encoder.beginRenderPass(target!)
      draw(pass)
      pass.end()
    }
    device.queue.submit([encoder.finish()])
    did.submissions++
    did.passes += passes
    did.most = Math.max(did.most, passes)
    did.scriptMs += performance.now() - start
    return true
  }
  const work = async () => {
    // How long an answer takes that has next to no work before it, so that it is not taken for work. At most 6 ms of it.
    let answer = 6
    for (let passes = 1; on && go() && performance.now() - did.at < BUSY_MS;) {
      const start = performance.now()
      device.pushErrorScope('validation')
      let error: Promise<GPUError | null>, drawn: boolean
      try { drawn = submit(passes) } finally { error = device.popErrorScope() }
      const [refused] = await Promise.all([error, device.queue.onSubmittedWorkDone()])
      if (refused) throw new Error(refused.message)
      if (!drawn) {
        // The game replaced something this pass reads. Another may do.
        if (on && choose()) continue
        break
      }
      const took = performance.now() - start
      answer = Math.min(answer, took)
      const chip = Math.max(0.1, took - answer)
      did.chipMs += chip
      did.longestMs = Math.max(did.longestMs, took)
      passes = Math.min(BUSY_PASSES, Math.ceil(passes * Math.min(4, BUSY_TURN_MS / chip)))
    }
    stop()
  }
  const turn = () => {
    if (!on) return
    try {
      if (go() && waiting.waitedFor <= BUSY_OPEN && choose()) {
        did.at = performance.now()
        return void work().catch(error => { stop(); failed(error) })
      }
    } catch (error) { stop(); return failed(error) }
    requestAnimationFrame(turn)
  }
  requestAnimationFrame(turn)
  return stop
}
