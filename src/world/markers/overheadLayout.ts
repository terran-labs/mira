import { MathUtils, Quaternion, Vector3 } from 'three/webgpu'
import type { Game } from '../../core/Game'
import { CLEAR_LIFT_MAX, localMarkerLift, ownMarkerClear, REMOTE_LIFT, stepOwnMarker, type OwnMarker } from '../../net/itMarkerRules'
import { renderedEnvelope } from '../../ui/nameplates/anchors'
import type { Vehicle } from '../../vehicles/Vehicle'
import { EMBLEM_DEPTH, EMBLEM_RADIUS } from './glyphs'
import type { Hologram } from './hologram'

const layouts = new WeakMap<Game, OverheadLayout>()
export function overheadLayout(game: Game): OverheadLayout {
  let layout = layouts.get(game)
  if (!layout) layouts.set(game, layout = new OverheadLayout(game))
  return layout
}

/**
 * Search runs in the shell before the network's Tag update. The lower slot always
 * belongs to the compass, so a vertical filament above the upper slot can never
 * pass through it. Match the actual vehicle, including after swaps and respawns.
 */
class OverheadLayout {
  private readonly centre = new Vector3()
  private readonly rotation = new Quaternion()
  private readonly offset = new Vector3()
  private readonly envelope = { radius: 0, rise: 0, reach: 0, top: 0 }
  private readonly foot = new Vector3()
  private readonly probe = new Vector3()
  private readonly screen: [number, number] = [0, 0]
  private guide: Hologram | null = null
  private driver: Vehicle | null = null
  private compass: OwnMarker | null = null
  private carrier: Vehicle | null = null
  private emblem: OwnMarker | null = null
  private guideRadius = 0

  constructor(private readonly game: Game) {}

  private readonly screenOf = (lift: number) => {
    const c = this.game.camera
    const p = this.probe.copy(this.foot)
    p.y += lift
    p.applyMatrix4(c.matrixWorldInverse)
    if (p.z >= -0.05) return null
    p.applyMatrix4(c.projectionMatrix)
    this.screen[0] = p.x * c.aspect * 0.5
    this.screen[1] = p.y * 0.5
    return this.screen
  }

  private roof(v: Vehicle): number {
    this.game.camera.updateMatrixWorld()
    this.foot.copy(v.object.position)
    renderedEnvelope(v, this.centre, this.rotation, this.offset, this.envelope, 0)
    return this.envelope.top - this.foot.y
  }

  clearGuide(): void {
    this.guide = this.compass = this.driver = null
  }

  placeGuide(v: Vehicle, mesh: Hologram, size: number, dt: number): number {
    const radius = this.guideRadius = mesh.geometry.boundingSphere!.radius * size
    const floor = this.roof(v) + radius + 0.22
    this.compass = stepOwnMarker(v === this.driver ? this.compass : null, floor,
      ownMarkerClear.value, this.screenOf, dt, { bottom: radius, top: radius })
    this.driver = v
    this.guide = mesh
    mesh.position.copy(this.foot)
    mesh.position.y += this.compass.lift
    return this.compass.lift >= floor ? this.compass.opacity : 0
  }

  clearMode(): void {
    this.carrier = this.emblem = null
  }

  placeMode(v: Vehicle, mesh: Hologram, eye: Vector3, local: boolean, dt: number): void {
    const floor = this.roof(v) + EMBLEM_RADIUS + 0.22
    const back = Math.hypot(eye.x - this.foot.x, eye.z - this.foot.z)
    const rise = eye.y - this.foot.y
    const base = Math.max(floor, local ? localMarkerLift(back, rise, this.game.camera.fov) : REMOTE_LIFT)
    const guide = this.driver === v && this.guide?.visible ? this.guide : null
    let limit = floor
    if (guide) {
      // The upper tangent to the dart must clear both faces of the diamond.
      // Which face is higher on screen changes with the camera pitch.
      const lift = guide.position.y - this.foot.y
      const r = this.guideRadius
      const angle = Math.atan2(lift - rise, back) + Math.asin(Math.min(1, r / Math.hypot(back, lift - rise)))
      const slope = Math.tan(angle)
      const tangent = angle < Math.PI / 2 && back > EMBLEM_DEPTH
        ? rise + back * slope + EMBLEM_DEPTH * Math.abs(slope) : Infinity
      limit = Math.max(lift + r, tangent) + EMBLEM_RADIUS + 0.08
    }
    const last = this.carrier === v ? this.emblem : null
    const target = Math.max(base, Math.min(limit + 0.32, CLEAR_LIFT_MAX))
    const eased = last ? MathUtils.damp(last.lift, target, 14, dt) : target
    const slot = stepOwnMarker(last, Math.max(floor, eased), local ? ownMarkerClear.value : 0,
      this.screenOf, dt, { bottom: EMBLEM_RADIUS, top: EMBLEM_RADIUS })
    this.emblem = local ? slot : null
    this.carrier = v
    mesh.position.copy(this.foot)
    mesh.position.y += slot.lift
    mesh.rotation.y = Math.atan2(eye.x - this.foot.x, eye.z - this.foot.z)
    mesh.light.x = slot.lift >= floor ? slot.opacity : 0
    mesh.light.y = slot.beam
    // While Tag moves out of the way, reveal Search only in free space. If the
    // orbit looks straight down there is no upper slot. Keep the bearing instead.
    if (guide && limit >= CLEAR_LIFT_MAX) mesh.light.x = 0
    else if (guide && mesh.light.x > 0.01) {
      guide.light.x *= MathUtils.smoothstep(slot.lift - limit, 0, 0.26)
      guide.visible = guide.light.x > 0.01
    }
    mesh.visible = mesh.light.x > 0.01
  }
}
