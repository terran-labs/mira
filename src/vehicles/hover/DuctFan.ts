import * as T from 'three/webgpu'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { defineParam } from '../../../shared/params'

/** A shallow rotor contained by the existing oval duct, with no new light or material. */
export const DUCT_FAN = { blades: 7, radius: .095 }
/**
 * The duct fans' speed, revolutions per minute, idling and at full throttle (the owner on
 * v26.11.3007, issue 98: about 800 at full throttle). Between them it follows the eased throttle.
 */
export const hoverFanIdleRpm = defineParam<number>({ id: 'hover.fanIdleRpm', label: 'Duct fan idle (rpm)', group: 'Hovercraft', scope: 'world', default: 120, min: 0, max: 600, step: 10 })
export const hoverFanRpm = defineParam<number>({ id: 'hover.fanRpm', label: 'Duct fan at full throttle (rpm)', group: 'Hovercraft', scope: 'world', default: 800, min: 100, max: 3000, step: 10 })
const TWO_PI = Math.PI * 2
const RPM = TWO_PI / 60
const MAX_FAN_STEP = (TWO_PI / DUCT_FAN.blades) * .42
const HALF_FAN_STEP = MAX_FAN_STEP * .5
const INV_HALF_FAN_STEP = 1 / HALF_FAN_STEP
let sharedGeometry: T.BufferGeometry | undefined

function geometry(): T.BufferGeometry {
  if (!sharedGeometry) {
    const parts: T.BufferGeometry[] = [new T.CylinderGeometry(.019, .019, .012, 10).rotateX(Math.PI / 2)]
    for (let i = 0; i < DUCT_FAN.blades; i++) {
      const blade = new T.BoxGeometry(.022, DUCT_FAN.radius - .018, .008)
      blade.rotateZ(-.28).translate(0, (DUCT_FAN.radius + .018) / 2, 0).rotateZ(i * Math.PI * 2 / DUCT_FAN.blades)
      parts.push(blade)
    }
    sharedGeometry = mergeGeometries(parts)
    parts.forEach(g => g.dispose())
  }
  return sharedGeometry
}

const Z = new T.Vector3(0, 0, 1)
/** RotY(PI): the left fan faces the other way. */
const TURN = new T.Quaternion().setFromAxisAngle(new T.Vector3(0, 1, 0), Math.PI)

/**
 * The two fans, as plain meshes sharing one geometry and the duct's chrome. As plain meshes
 * that take shadows they build the same showroom shader as the torpedo's rotors, which an
 * instanced pair (no shadows) did not: one shader where there were two.
 */
export class DuctFan {
  readonly object = new T.Group()
  /** Left (x = -0.205, turned to face the other way) and right (x = 0.205). */
  readonly fans: readonly [T.Mesh, T.Mesh]
  private phase = 0

  constructor(material: T.Material, shared: boolean) {
    const g = shared ? geometry() : geometry().clone()
    this.object.name = 'Duct fans'
    const left = new T.Mesh(g, material), right = new T.Mesh(g, material)
    left.name = 'Duct fan left'; right.name = 'Duct fan right'
    left.position.x = -.205; right.position.x = .205
    for (const fan of [left, right]) { fan.receiveShadow = true; this.object.add(fan) }
    this.fans = [left, right]
    this.writePose()
  }

  private writePose(): void {
    // Left rotor = RotZ(-phase) * RotY(PI); right rotor = RotZ(phase).
    const [left, right] = this.fans
    left.quaternion.setFromAxisAngle(Z, -this.phase).multiply(TURN)
    right.quaternion.setFromAxisAngle(Z, this.phase)
  }

  reset(): void {
    this.phase = 0
    this.writePose()
  }

  update(dt: number, throttle: number, running: boolean): void {
    if (!this.object.visible || !running || !(dt > 0 && Number.isFinite(dt))) return
    const clampedDt = dt < .1 ? dt : .1
    const clampedThrottle = Number.isFinite(throttle) ? (throttle <= 0 ? 0 : throttle >= 1 ? 1 : throttle) : 0
    const idle = hoverFanIdleRpm.value
    const speed = (idle + clampedThrottle * (hoverFanRpm.value - idle)) * RPM
    const raw = clampedDt * speed
    if (raw <= 0) return
    // Compress fast frame steps asymptotically under half a blade pitch so 800 RPM spins forward smoothly at 30/60/120 Hz.
    const step = raw <= HALF_FAN_STEP ? raw : HALF_FAN_STEP + HALF_FAN_STEP * (1 - Math.exp(-(raw - HALF_FAN_STEP) * INV_HALF_FAN_STEP))
    let next = this.phase + step
    if (next >= TWO_PI) next -= TWO_PI
    this.phase = next
    this.writePose()
  }
}
