/** The wait's last stretch, by how many shaders are still open. On the owner's Pixel 11 Pro 12 are open about 0.4 s before its end. */
export const WAIT_DRAW_OPEN = 12

interface Waiting { readonly waitedFor: number; readonly answered: boolean }
interface WaitDraws {
  /** Draw the world once, from what is built. */
  draw(): void
  /** Whether the entry has nothing else to compute. Its own work always goes first. */
  idle(): boolean
  /** When the graphics chip has finished what it was given. */
  finished(): Promise<unknown>
}

/**
 * While the entry waits for its last shaders the graphics chip has nothing to do, and a phone turns its clock down: the
 * first half second in view is then drawn at the lowest one (#1477). This draws the real picture in that time, behind the
 * cover. Nobody waits for it: it stops with the last answer. It draws again only after another shader was answered, so it
 * gives way as soon as it holds them up, and never while the chip still has the frame before.
 * Returns what stops it, which tells how many frames were drawn.
 */
export function drawWhileWaiting(waiting: Waiting, { draw, idle, finished }: WaitDraws, failed: (error: unknown) => void): () => number {
  let on = true, busy = false, openThen = Infinity, frames = 0
  const free = () => { busy = false }
  const turn = () => {
    if (!on || waiting.answered) return
    const open = waiting.waitedFor
    if (!busy && open <= WAIT_DRAW_OPEN && open < openThen && idle()) {
      openThen = open
      const start = performance.now()
      try { draw() } catch (error) { on = false; return failed(error) }
      frames++
      try { performance.measure('mira:precompile:draw while waiting', { start, end: performance.now() }) } catch { /* Older engines. */ }
      busy = true
      void finished().then(free, free)
    }
    requestAnimationFrame(turn)
  }
  requestAnimationFrame(turn)
  return () => { on = false; return frames }
}
