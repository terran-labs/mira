import { holdGain } from './holdGain'

/** Ordinary level changes glide. Entering vacuum fades to an exact zero on the audio
 * clock, even if the game stops ticking. Reentry cancels that endpoint before opening. */
export class AirLevel {
  private previous = NaN
  private inVacuum = false

  update(param: AudioParam, target: number, now: number, tau: number, vacuum: boolean): void {
    if (vacuum !== this.inVacuum) {
      holdGain(param, now)
      this.inVacuum = vacuum
      if (vacuum) {
        this.previous = 0
        param.linearRampToValueAtTime(0, now + .15)
        return
      }
    } else if (vacuum || target === this.previous || (target > 0 && Math.abs(target - this.previous) <= 1e-4)) return
    this.previous = target
    param.setTargetAtTime(target, now, tau)
  }
}
