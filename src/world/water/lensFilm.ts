import type { Camera, Color } from 'three/webgpu'
import { defineParam } from '../../../shared/params'

export const surfacingDetail = defineParam<number>({
  id: 'water.surfacingDetail', label: 'Waterline and surfacing detail', group: 'Water', scope: 'client',
  default: 1, min: 0, max: 1, step: 0.1,
})

/** Share the live waterline with post without making a reflection camera inherit the player's film. */
const films = new WeakMap<Camera, LensFilm>()
export function lensFilmFor(camera: Camera): LensFilm | undefined { return films.get(camera) }

const DRAIN_SECONDS = 0.68

export class LensFilm {
  private camera?: Camera
  private immersion = 0
  private age = DRAIN_SECONDS
  tint?: Color

  update(camera: Camera, water: boolean, height: number, tint: Color, dt: number): void {
    if (!water || !Number.isFinite(height)) {
      if (this.camera) this.reset()
      return
    }
    if (this.camera !== camera) {
      this.reset()
      films.set(camera, this)
      this.camera = camera
    }
    this.tint = tint
    // A bobbing crest that just grazes the eye must not keep restarting the drain.
    if (height < 0) {
      this.immersion += dt
      this.age = DRAIN_SECONDS
    } else {
      if (this.immersion >= 0.12) this.age = 0
      this.immersion = 0
      this.age = Math.min(DRAIN_SECONDS, this.age + dt)
    }
  }

  /** Zero at rest and on both endpoints. Only the air side can show runoff. */
  drain(reducedMotion: boolean): number {
    return reducedMotion || this.age >= DRAIN_SECONDS ? 0 : this.age / DRAIN_SECONDS
  }

  reset(): void {
    if (this.camera && films.get(this.camera) === this) films.delete(this.camera)
    this.camera = undefined
    this.tint = undefined
    this.immersion = 0
    this.age = DRAIN_SECONDS
  }
}
