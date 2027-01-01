import { nearestImage } from '../../../shared/wrap'
import type { BotTerrain } from '../BotBrain'
import { SolidAvoidBuffer, solidAvoidMargin } from '../mind/obstacleSteer'
import { jetTerrainClearance } from '../params'
import type { DriveGoal, StandingThing } from '../pilot/types'
import type { Vehicle } from '../../vehicles/Vehicle'

const angles = [0, .18, -.18, .4, -.4, .75, -.75, 1.2, -1.2, 1.8, -1.8]

/** A rolling look ahead. Hold the chosen line between scans so the pilot can
 * settle into the turn instead of chasing a new heading every physics tick. */
export class TowRun {
  private readonly solids = new SolidAvoidBuffer()
  private readonly structures: StandingThing[] = []
  private readonly goal: DriveGoal = { x: 0, z: 0, speed: 0 }
  private until = 0
  private heading = NaN
  private elapsed = 0
  private initialYaw = 0

  constructor(private readonly terrain: BotTerrain, private readonly kind: Vehicle['kind']) {}

  next(dt: number, p: { x: number; z: number }, yaw: number): DriveGoal {
    if (!this.elapsed) this.initialYaw = yaw
    this.elapsed += dt
    this.until -= dt
    if (this.until > 0) return this.goal
    this.until = .2
    const t = this.terrain, jet = this.kind === 'jet', skim = this.kind === 'hovercraft'
    const reach = Math.min(jet ? 180 : 75, t.size * .4)
    const stride = reach / 12
    const wrap = t.wrapSize
    const fx = Math.cos(yaw), fz = Math.sin(yaw)
    if (!jet) this.solids.collect(t, p.x, p.z, reach + 5, solidAvoidMargin(this.kind))
    this.structures.length = 0
    for (const o of t.staticObstacles?.() ?? []) {
      if (jet ? o.groundOnly : o.airOnly) continue
      const x = wrap ? nearestImage(o.x, p.x, wrap) : o.x
      const z = wrap ? nearestImage(o.z, p.z, wrap) : o.z
      const r = o.radius + (jet ? 8 : 3)
      const d = Math.hypot(x - p.x, z - p.z)
      if (d > (jet ? 600 : reach) + r || d < o.radius) continue
      this.structures.push({ x, z, r, topY: o.topY, far: true })
    }
    let best = -Infinity, line = yaw, room = 0
    // Follow the shoreline, not each passing wave. The pads and board
    // still sample the moving surface for support and wake impulses.
    const here = Math.max(t.heightAt(p.x, p.z), t.liquidLevelAt?.(p.x, p.z) ?? t.liquidHeightAt?.(p.x, p.z) ?? -Infinity)
    // On a plain, draw long shallow S bends. Ease back into them after a
    // detour instead of steering across a road or away from open water.
    const bend = this.initialYaw + (jet ? 0 : .32 * Math.sin(this.elapsed * .43))
    // A tow can yaw the hull sideways. Anchor the scan to the course rather
    // than feeding each twitch of the hitch back into the next steering goal.
    const course = Math.cos(yaw - bend) > .5 ? bend : yaw
    for (const turn of angles) {
      const angle = course + turn, ux = Math.cos(angle), uz = Math.sin(angle)
      let limit = jet ? Infinity : this.solids.arcHit(fx, fz, ux, uz, reach)
      for (const o of this.structures) {
        const dx = o.x - p.x, dz = o.z - p.z
        const along = dx * ux + dz * uz, side = dx * uz - dz * ux
        if (along > 0 && Math.abs(side) < o.r) limit = Math.min(limit, along - Math.sqrt(o.r * o.r - side * side))
      }
      let score = -Math.abs(turn) * 5
      if (Number.isFinite(this.heading)) score -= 6 * (1 - Math.cos(angle - this.heading))
      let prev = here, grade = 0, clear = 0
      for (let i = 1; i <= 12; i++) {
        const d = i * stride
        if (d >= limit) break
        const x = p.x + d * ux, z = p.z + d * uz
        if (!wrap && Math.max(Math.abs(x), Math.abs(z)) > t.size / 2 - 8) break
        const y = t.heightAt(x, z), water = t.liquidLevelAt?.(x, z) ?? t.liquidHeightAt?.(x, z) ?? -Infinity
        const wet = water > y
        if (!jet && wet && (!skim || t.liquidKindAt?.(x, z) === 'lava')) break
        const h = Math.max(y, water), slope = (h - prev) / stride
        if (!Number.isFinite(slope) || (!jet && Math.abs(slope) > .52)) break
        score -= Math.abs(slope) * (jet ? 5 : 2) + Math.abs(slope - grade) * 3
        if (skim && wet) score += 1.6
        if (!skim && !jet && i % 2 === 0) {
          const surface = t.surfaceAt?.(x, z)
          if (surface === 'road' || surface === 'track') score += 1
        }
        clear = d
        grade = slope
        prev = h
      }
      // A long clear run beats even an enticing patch of water before a cliff.
      if (clear < reach - .01) score -= 25 + 40 * (1 - clear / reach)
      if (score > best) { best = score; line = angle; room = clear }
    }
    this.heading = line
    const goal = this.goal
    goal.x = p.x + Math.cos(line) * reach
    goal.z = p.z + Math.sin(line) * reach
    if (jet) {
      goal.tow = goal.keepWings = goal.special = goal.lowPass = true
      goal.altitude = jetTerrainClearance.value + 4
      goal.standing = this.structures
      // The pilot scales the winged cruise request down under a tow.
      goal.speed = goal.matchSpeed = 48
    } else {
      goal.tow = skim
      goal.speed = Math.min(skim ? 40 : 34, Math.sqrt(18 * room))
    }
    return goal
  }
}
