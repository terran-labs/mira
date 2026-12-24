import { wrapHour } from './skyMath'

/** Resume the surface sky from its last sample while the room clock keeps running. */
export class VisualDayClock {
  now = 0
  hour = 0
  catchingUp = false
  private sampled = false
  private pending = false
  private elapsed = 0
  private timeOffset = 0
  private hourOffset = 0

  resume(catchUp = true): void {
    this.pending = catchUp && this.sampled
    this.catchingUp = false
  }

  update(now: number, hour: number, dt: number, duration: number): void {
    const safeNow = Number.isFinite(now) ? now : this.now
    const safeHour = wrapHour(Number.isFinite(hour) ? hour : this.hour)
    const safeDt = Number.isFinite(dt) && dt > 0 ? dt : 0
    const safeDur = Number.isFinite(duration) && duration > 0 ? duration : 0
    if (this.pending) {
      this.pending = false
      this.timeOffset = this.now - safeNow
      // Take the short way around midnight, even after a pause spanning whole days.
      this.hourOffset = wrapHour(this.hour - safeHour + 12) - 12
      this.elapsed = 0
      this.catchingUp = safeDur > 0 && (this.timeOffset !== 0 || this.hourOffset !== 0)
    } else if (this.catchingUp) {
      this.elapsed += safeDt
      this.catchingUp = safeDur > 0 && this.elapsed < safeDur
    }

    if (this.catchingUp && safeDur > 0) {
      const t = Math.min(1, Math.max(0, this.elapsed / safeDur))
      const remaining = 1 - t * t * (3 - 2 * t)
      this.now = safeNow + this.timeOffset * remaining
      this.hour = wrapHour(safeHour + this.hourOffset * remaining)
    } else {
      this.now = safeNow
      this.hour = safeHour
    }
    this.sampled = true
  }
}
