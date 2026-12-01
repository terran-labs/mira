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
const RPM = Math.PI * 2 / 60
const ROT_Y_PI = new T.Matrix4().makeRotationY(Math.PI)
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
  private phase = 0
  private readonly matrix = new T.Matrix4()

  constructor(material: T.Material, shared: boolean) {
    this.object = new T.InstancedMesh(shared ? geometry() : geometry().clone(), material, 2)
    this.object.name = 'Duct fans'
    this.object.instanceMatrix.setUsage(T.StreamDrawUsage)
    this.writePose()
  }

  private writePose(): void {
    // Rotate the left rotor 180 deg about Y (determinant +1, no face culling flip) so both fans mirror each other cleanly.
    this.matrix.makeRotationZ(-this.phase).multiply(ROT_Y_PI).setPosition(-.205, 0, 0)
    this.object.setMatrixAt(0, this.matrix)
    this.matrix.makeRotationZ(this.phase).setPosition(.205, 0, 0)
    this.object.setMatrixAt(1, this.matrix)
    this.object.instanceMatrix.needsUpdate = true
  }

  reset(): void {
    this.phase = 0
    this.writePose()
  }

  update(dt: number, throttle: number, running: boolean): void {
    if (!running) return
    const idle = hoverFanIdleRpm.value
    const speed = (idle + Math.max(0, Math.min(1, throttle)) * (hoverFanRpm.value - idle)) * RPM
    const raw = Math.max(0, Math.min(dt, .1)) * speed
    const maxStep = (Math.PI * 2 / DUCT_FAN.blades) * .42
    const half = maxStep * .5
    // Compress fast frame steps asymptotically under half a blade pitch so 800 RPM spins forward smoothly at 30/60/120 Hz.
    const step = raw <= half ? raw : half + half * (1 - Math.exp(-(raw - half) / half))
    this.phase = (this.phase + step) % (Math.PI * 2)
    this.writePose()
  }
}
