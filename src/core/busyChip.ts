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
  /** Record its one draw. False when three no longer has it. */
  record(pass: GPURenderPassEncoder): boolean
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
  let on = true, spare: GPUTexture | undefined, view: GPUTextureView | undefined, ready: ReadyPass | undefined
  const stop = () => {
    if (on && did.at) did.ms = performance.now() - did.at
    on = false
    // The device keeps it until the submission that uses it is through.
    spare?.destroy()
    spare = undefined
    return did
  }
  const submit = (passes: number): boolean => {
    const start = performance.now(), encoder = device.createCommandEncoder({ label: 'busy chip' })
    let drawn = true
    // A pass each: a phone's chip shades only the last of several opaque layers within one.
    for (let i = 0; i < passes && drawn; i++) {
      const pass = encoder.beginRenderPass({ colorAttachments: [{ view: view!, loadOp: 'clear', storeOp: 'store' }] })
      drawn = ready!.record(pass)
      pass.end()
    }
    if (!drawn) return false
    device.queue.submit([encoder.finish()])
    did.submissions++
    did.passes += passes
    did.most = Math.max(did.most, passes)
    did.scriptMs += performance.now() - start
    return true
  }
  const work = async () => {
    // How long the answer itself takes, so that it is not taken for work. At most 6 ms of it: something else may be running.
    let start = performance.now()
    await device.queue.onSubmittedWorkDone()
    const answer = Math.min(6, performance.now() - start)
    for (let passes = 1; on && go() && performance.now() - did.at < BUSY_MS;) {
      start = performance.now()
      device.pushErrorScope('validation')
      let error: Promise<GPUError | null>, drawn: boolean
      try { drawn = submit(passes) } finally { error = device.popErrorScope() }
      const [refused] = await Promise.all([error, device.queue.onSubmittedWorkDone()])
      if (refused) throw new Error(refused.message)
      if (!drawn) break
      const chip = Math.max(0.1, performance.now() - start - answer)
      did.chipMs += chip
      did.longestMs = Math.max(did.longestMs, performance.now() - start)
      if (chip < BUSY_TURN_MS) passes = Math.min(BUSY_PASSES, Math.ceil(passes * Math.min(4, BUSY_TURN_MS / chip)))
    }
    stop()
  }
  const turn = () => {
    if (!on) return
    if (go() && waiting.waitedFor <= BUSY_OPEN && (ready = waiting.readyPass())) {
      did.at = performance.now()
      did.pass = `${ready.name} ${ready.width}x${ready.height} ${ready.format}`
      try {
        spare = device.createTexture({ label: 'busy chip', size: [ready.width, ready.height], format: ready.format, usage: RENDER_ATTACHMENT })
        view = spare.createView()
      } catch (error) { stop(); return failed(error) }
      return void work().catch(error => { stop(); failed(error) })
    }
    requestAnimationFrame(turn)
  }
  requestAnimationFrame(turn)
  return stop
}
