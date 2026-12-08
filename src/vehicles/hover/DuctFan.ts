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

export class DuctFan {
  readonly object: T.InstancedMesh
  private readonly matArr: Float32Array
  private phase = 0

  constructor(material: T.Material, shared: boolean) {
    this.object = new T.InstancedMesh(shared ? geometry() : geometry().clone(), material, 2)
    this.object.name = 'Duct fans'
    this.object.instanceMatrix.setUsage(T.StreamDrawUsage)
    // Initialise static identity/mirror elements once; writePose only updates the 4 cos/sin entries per fan.
    const a = this.matArr = this.object.instanceMatrix.array as Float32Array
    a.fill(0)
    a[10] = -1; a[12] = -.205; a[15] = 1
    a[26] = 1; a[28] = .205; a[31] = 1
    this.writePose()
  }

  private writePose(): void {
    // Left rotor = RotZ(-phase) * RotY(PI) at x=-0.205; right rotor = RotZ(phase) at x=+0.205.
    const c = Math.cos(this.phase), s = Math.sin(this.phase)
    const a = this.matArr
    a[0] = -c; a[1] = s; a[4] = s; a[5] = c
    a[16] = c; a[17] = s; a[20] = -s; a[21] = c
    this.object.instanceMatrix.needsUpdate = true
  }

  reset(): void {
    this.phase = 0
    this.writePose()
  }

  update(dt: number, throttle: number, running: boolean): void {
    if (!this.object.visible || !running || !(dt > 0)) return
    const clampedDt = dt < .1 ? dt : .1
    const clampedThrottle = throttle <= 0 ? 0 : throttle >= 1 ? 1 : throttle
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
