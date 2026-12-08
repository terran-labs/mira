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
 * into view must not vanish with its caster. Unless the shadow light travels against the view
 * (the sun or moon ahead of the camera, its direction of travel `d` with d . look <= 0): every
 * point of a shadow lies on a ray from the caster along d, and along such a ray the distance
 * ahead of the camera only falls, so the whole shadow of a vehicle behind the camera plane is
 * behind it too, at any height and over any ground, and the vehicle is skipped as if shadows
 * were off. Never use this for the local player's vehicle.
 */
import { Vector3, type Camera, type Object3D } from 'three/webgpu'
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
  private readonly travel = new Vector3()
  private readonly lightAt = new Vector3()

  /**
   * Read the camera once a frame. Without a camera, or on a flat world, only the horizon test
   * applies (and it is false when flat). `scene` gives the shadow light (shadowTravel); without
   * it, vehicles within shadow reach behind the camera stay drawn whatever the light.
   */
  begin(camera: Camera | null | undefined, scene?: Object3D | null): void {
    this.camera = curveFactor() > 0 && !!camera
    if (!this.camera || !camera) return
    camera.getWorldDirection(this.look)
    const rx = -this.look.z, rz = this.look.x
    const inv = 1 / (Math.sqrt(rx * rx + rz * rz) || 1)
    this.rx = rx * inv; this.rz = rz * inv
    const p = camera.position
    this.cx = p.x; this.cy = p.y; this.cz = p.z
    const shadows = Number(params.get('gfx.shadowQuality')?.value ?? 1) !== 0
    // A shadow light travelling against the view throws every shadow of a vehicle behind the
    // camera further behind it: then those vehicles are skipped as if shadows were off.
    const away = shadows && !!scene && shadowTravel(scene, this.travel, this.lightAt) && this.travel.dot(this.look) <= 0
    const keep = shadows && !away ? Math.max(0, vehicleShadowFar.value) : 0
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

/**
 * The direction the scene's shadow casting directional light travels (from its position toward
 * its target), normalised, into `out`; false when the scene has none or it is degenerate. Looks
 * at the scene's own children, where the environment puts its light (Environment.ts).
 */
export function shadowTravel(scene: Object3D, out: Vector3, scratch = new Vector3()): boolean {
  const children = scene.children
  for (let i = 0; i < children.length; i++) {
    const l = children[i] as Object3D & { isDirectionalLight?: boolean; castShadow: boolean; target?: Object3D }
    if (!l.isDirectionalLight || !l.castShadow || !l.visible || !l.target) continue
    l.target.getWorldPosition(scratch)
    l.getWorldPosition(out)
    out.subVectors(scratch, out)
    const len = out.length()
    if (!(len > 1e-6)) return false
    out.multiplyScalar(1 / len)
    return true
  }
  return false
}
