import { reportRescue } from '../core/rescueLog'
import type { System } from '../core/Game'
import type { Vehicle } from '../vehicles/Vehicle'
import type { Terrain } from '../world/Terrain'

export { ItMarker as TagMarker } from '../net/ItMarker'

const _halvedVel = { x: 0, y: 0, z: 0 }

/** Puts the local vehicle back if it falls off the world, and tames runaway speed. */
export class BoundsGuard implements System {
  /** Spawn slot to return to. */
  slot = 0
  onReset: () => void = () => {}
  private readonly maxCoord: number

  constructor(private readonly player: Vehicle, private readonly terrain: Terrain) {
    // A wrapping world has no edge to leave by: only falling through it counts.
    this.maxCoord = terrain.wrapSize ? Infinity : (terrain.size * 0.5 + 200) * 4
  }

  postPhysics(): void {
    if (this.player.detached) return
    const b = this.player.body
    if (!b || (typeof b.isValid === 'function' && !b.isValid())) return
    const p = b.translation()
    const nonFinitePos = !Number.isFinite(p.x) || !Number.isFinite(p.y) || !Number.isFinite(p.z)
    const maxCoord = this.maxCoord
    const outside = !nonFinitePos && maxCoord !== Infinity && (p.x > maxCoord || p.x < -maxCoord || p.z > maxCoord || p.z < -maxCoord)
    if (nonFinitePos || p.y < -300 || outside) {
      const s = this.terrain.spawnPoint(this.slot)
      this.player.teleport(s.position, s.heading)
      // On every other screen too it is there at once, and pushes nobody on the way (#1201).
      this.player.teleportSeq++
      // A broken state, never a consequence of driving: logged as a bug (src/core/rescueLog.ts).
      reportRescue(nonFinitePos ? 'nonfinite' : outside ? 'outside' : 'fell')
      this.onReset()
      return
    }
    const v = b.linvel()
    if (!Number.isFinite(v.x) || !Number.isFinite(v.y) || !Number.isFinite(v.z)) {
      _halvedVel.x = 0; _halvedVel.y = 0; _halvedVel.z = 0
      b.setLinvel(_halvedVel, true)
    } else if (v.x * v.x + v.y * v.y + v.z * v.z > 250000) {
      _halvedVel.x = v.x * 0.5; _halvedVel.y = v.y * 0.5; _halvedVel.z = v.z * 0.5
      b.setLinvel(_halvedVel, true)
    }
    if (typeof b.angvel === 'function') {
      const w = b.angvel()
      if (!Number.isFinite(w.x) || !Number.isFinite(w.y) || !Number.isFinite(w.z)) {
        _halvedVel.x = 0; _halvedVel.y = 0; _halvedVel.z = 0
        b.setAngvel(_halvedVel, true)
      }
    }
  }
}
