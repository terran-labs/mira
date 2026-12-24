import { captureRoomSeconds, capturing } from '../core/clock'

/**
 * Estimate of the server's clock, in seconds, from ping/pong round trips.
 * Keeps the offset from the lowest round trip seen recently: that sample has the least
 * queueing delay, so half its round trip is the best guess at one way latency.
 */
const SAMPLE_CAP = 8

export class ServerClock {
  /** Server ms minus local ms. */
  private offset = 0
  private readonly sampleRtt = new Float64Array(SAMPLE_CAP)
  private readonly sampleOffset = new Float64Array(SAMPLE_CAP)
  private sampleCount = 0
  private sampleCursor = 0
  synced = false
  /** Smoothed round trip time in seconds, for the HUD. */
  rtt = 0

  constructor(private readonly localNow: () => number = () => performance.now()) {}

  /**
   * Server seconds now. During a capture (core/clock.ts), the capture's own room seconds: a fixed
   * epoch plus capture time, so the day, the wind and the sea run on the capture's timeline and
   * agree between runs, and no sync landing mid-shot can step them.
   */
  now(): number {
    if (capturing()) return captureRoomSeconds()
    return (this.localNow() + this.offset) * 0.001
  }

  /** A first, rough sync from a message that carries the server time but no round trip. */
  seed(serverTime: number): void {
    if (this.synced || capturing() || !Number.isFinite(serverTime)) return
    this.offset = serverTime * 1000 - this.localNow()
  }

  /** `sentAt` is the local ms the ping left; `serverTime` is the server's seconds in the pong. */
  pong(sentAt: number, serverTime: number): void {
    // A capture's local clock is not wall time: a round trip measured on it would be nonsense.
    if (capturing() || !Number.isFinite(sentAt) || !Number.isFinite(serverTime)) return
    const now = this.localNow()
    const rtt = now - sentAt
    if (!Number.isFinite(rtt) || rtt < 0 || rtt > 10000) return
    const idx = this.sampleCursor
    this.sampleRtt[idx] = rtt
    this.sampleOffset[idx] = serverTime * 1000 + rtt * 0.5 - now
    this.sampleCursor = (idx + 1) & (SAMPLE_CAP - 1)
    if (this.sampleCount < SAMPLE_CAP) this.sampleCount++
    const start = this.sampleCount < SAMPLE_CAP ? 0 : this.sampleCursor
    let bestRtt = this.sampleRtt[start]
    let bestOffset = this.sampleOffset[start]
    for (let i = 1; i < this.sampleCount; i++) {
      const slot = (start + i) & (SAMPLE_CAP - 1)
      const sRtt = this.sampleRtt[slot]
      if (sRtt < bestRtt) {
        bestRtt = sRtt
        bestOffset = this.sampleOffset[slot]
      }
    }
    this.offset = bestOffset
    const rttSec = rtt * 0.001
    this.rtt = this.synced ? this.rtt + (rttSec - this.rtt) * 0.3 : rttSec
    this.synced = true
  }

  reset(): void {
    this.sampleCount = 0
    this.sampleCursor = 0
    this.synced = false
  }
}
