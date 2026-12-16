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
    if (this.pending) {
      this.pending = false
      this.timeOffset = this.now - now
      // Take the short way around midnight, even after a pause spanning whole days.
      this.hourOffset = wrapHour(this.hour - hour + 12) - 12
      this.elapsed = 0
      this.catchingUp = duration > 0 && (this.timeOffset !== 0 || this.hourOffset !== 0)
    } else if (this.catchingUp) {
      this.elapsed += dt
      this.catchingUp = this.elapsed < duration
    }

    if (this.catchingUp) {
      const t = this.elapsed / duration
      const remaining = 1 - t * t * (3 - 2 * t)
      this.now = now + this.timeOffset * remaining
      this.hour = wrapHour(hour + this.hourOffset * remaining)
    } else {
      this.now = now
      this.hour = hour
    }
    this.sampled = true
  }
}
