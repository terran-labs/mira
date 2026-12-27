/**
 * Send an entry's shader requests to the browser's graphics process while the page is still busy asking (#904).
 *
 * An asynchronous request does not leave the page when it is made. Chrome holds it until the script yields (EnsureFlush in
 * its gpu_device.cc), and a sweep of the world asks for dozens of shaders without yielding, for up to a second:
 * the compilers sit idle meanwhile. A queue submit sends everything waiting at once (gpu_queue.cc), and an empty one does
 * nothing else. So the ground, the slowest shader, is sent the moment it is asked for, and what has gathered since every
 * SEND_EVERY_MS. Not after every request: each send is a message to another process, and more of them won nothing in a
 * replay of the phone's own visit (27 December 2026). What is asked for last leaves when the sweep yields, as always.
 *
 * Only the covered entry's discovery has one (Game.warmEntry, ?sendShaders=1). Closed, it never submits again.
 */
export const SEND_EVERY_MS = 100

interface SenderDevice { queue?: { submit(buffers: never[]): void } }

export class RequestSender {
  /** Sends made, and requests seen. */
  sends = 0
  asked = 0
  private last = -Infinity
  private open = true

  /** Null without a WebGPU device: WebGL has nothing to send. */
  static forRenderer(renderer: object): RequestSender | null {
    const { backend } = renderer as { backend?: { device?: SenderDevice | null } }
    const device = backend?.device
    if (typeof device?.queue?.submit !== 'function') return null
    return new RequestSender(device, () => (renderer as { _isDeviceLost?: boolean })._isDeviceLost === true)
  }

  private constructor(private readonly device: SenderDevice, private readonly lost: () => boolean) {}

  /** A request was just made. */
  request(ground: boolean): void {
    if (!this.open) return
    this.asked++
    const now = performance.now()
    if (!ground && now - this.last < SEND_EVERY_MS) return
    if (this.lost()) { this.open = false; return }
    this.last = now
    try { this.device.queue!.submit([]); this.sends++ } catch { this.open = false }
  }

  close(): void { this.open = false }
}
