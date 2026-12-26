import { defineParam } from '../../../shared/params'
import { newLean, recover, type Lean } from './sceneryContact'

export const treeFlex = defineParam({
  id: 'trees.impactFlex', label: 'Tree impact flex (0 off, 1 desktop, 2 all)', group: 'Graphics', scope: 'client',
  // Opt in while whole-frame timings vary across repeated impact flights.
  default: 0, min: 0, max: 2, step: 1,
})

/** A visual spring only. Timber keeps its stable collision surface and cannot
 * feed energy back into the Jet. No work per untouched tree. */
export class TreeFlex {
  private readonly active = new Map<number, Lean>()
  get size(): number { return this.active.size }

  strike(i: number, ix: number, iz: number): void {
    const impulse = Math.hypot(ix, iz)
    if (!(impulse > 0) || !Number.isFinite(impulse)) return
    let lean = this.active.get(i)
    if (!lean) {
      if (this.size >= 6) return
      this.active.set(i, lean = newLean())
    }
    const kick = Math.min(0.25, impulse / 24000) / impulse
    lean.vx += ix * kick
    lean.vz += iz * kick
  }

  step(dt: number): void {
    for (const lean of this.active.values()) recover(lean, dt, 26, 3.8, 0.035)
  }

  draw(forest: { flex(i: number, x: number, z: number): void }): void {
    for (const [i, lean] of this.active) {
      forest.flex(i, lean.x, lean.z)
      // Restore the exact rest matrix once, even when several steps precede a draw.
      if (!(lean.x || lean.z || lean.vx || lean.vz)) this.active.delete(i)
    }
  }

  clear(): void { this.active.clear() }
}
