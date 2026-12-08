/**
 * Which other vehicles need not be drawn this frame on a round world.
 *
 * On a round world three's own frustum culling is off (the bend moves geometry after three would
 * have tested it, see curve.ts walkCurve), so a vehicle behind the camera or over the horizon is
 * still submitted to every pass. This is the test BotManager has used for the bots it simulates,
 * shared so remote players and bots simulated elsewhere get it too:
 *
 * - behind: more than BEHIND_SLACK metres behind the camera plane (the slack covers a vehicle's
 *   size and the bend up close);
 * - off to the side: beyond SIDE_FROM metres and outside a wedge 1.65 times its forward distance
 *   plus 16 metres wide, generous against any field of view the game uses;
 * - over the horizon: curve.ts overHorizon, conservative for a sphere.
 *
 * A vehicle behind the camera but within shadow reach stays drawn while shadows are on: other
 * vehicles cast within `vehicle.shadowFar` metres (mergeStatic.ts), and a shadow cast forward
 * into view must not vanish with its caster. Never use this for the local player's vehicle.
 */
import { Vector3, type Camera } from 'three/webgpu'
import { params } from '../../shared/params'
import { curveFactor, overHorizon } from '../world/curve'
import { vehicleShadowFar } from './skins/mergeStatic'

export const BEHIND_SLACK = 8
const SIDE_FROM = 60
const SIDE_FROM_SQ = SIDE_FROM * SIDE_FROM

export class RoundCull {
  private readonly look = new Vector3()
  private rx = 1
  private rz = 0
  private cx = 0
  private cy = 0
  private cz = 0
  private camera = false
  private keepSq = 0

  /** Read the camera once a frame. Without a camera, or on a flat world, only the horizon test applies (and it is false when flat). */
  begin(camera: Camera | null | undefined): void {
    this.camera = curveFactor() > 0 && !!camera
    if (!this.camera || !camera) return
    camera.getWorldDirection(this.look)
    const rx = -this.look.z, rz = this.look.x
    const inv = 1 / (Math.sqrt(rx * rx + rz * rz) || 1)
    this.rx = rx * inv; this.rz = rz * inv
    const p = camera.position
    this.cx = p.x; this.cy = p.y; this.cz = p.z
    const shadows = Number(params.get('gfx.shadowQuality')?.value ?? 1) !== 0
    const keep = shadows ? Math.max(0, vehicleShadowFar.value) : 0
    this.keepSq = keep * keep
  }

  /** Whether a vehicle at `p` (its drawn position) can be skipped this frame. */
  hidden(p: { x: number; y: number; z: number }): boolean {
    if (this.camera) {
      const dx = p.x - this.cx, dy = p.y - this.cy, dz = p.z - this.cz
      const flat2 = dx * dx + dz * dz
      const fwd = dx * this.look.x + dy * this.look.y + dz * this.look.z
      let off = fwd < -BEHIND_SLACK && flat2 + dy * dy > this.keepSq
      if (!off && flat2 > SIDE_FROM_SQ) off = Math.abs(dx * this.rx + dz * this.rz) > Math.max(0, fwd) * 1.65 + 16
      if (off) return true
    }
    return overHorizon(p.x, p.z, 4, p.y + 3)
  }
}
