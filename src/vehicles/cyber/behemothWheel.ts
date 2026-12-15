import { Euler, Group, Quaternion, Vector3 } from 'three/webgpu'
import { buildCyberWheel } from './stockHardware'
import type { Point } from '../omega/stockGeometry'

/** Behemoth and Leviathan share the authored beadlock wheel. The mount sets its scale for each chassis. */
export function buildCyberBehemothWheel() {
  const hw = 0.175, rim = 0.228, radius = 0.45
  return buildCyberWheel(hw, rim, (spin, face, lathe) => {
    const axle = new Vector3(1, 0, 0)
    const turn = new Quaternion(), orientation = new Quaternion(), euler = new Euler(), centre = new Vector3()
    function radialBox(role: string, size: Point, at: Point, angle: number, tilt: Point = [0, 0, 0]) {
      turn.setFromAxisAngle(axle, angle)
      centre.fromArray(at).applyQuaternion(turn)
      orientation.setFromEuler(euler.set(...tilt, 'ZYX')).premultiply(turn)
      euler.setFromQuaternion(orientation, 'ZYX')
      spin.box(role, size, [centre.x, centre.y, centre.z], 0, [euler.x, euler.y, euler.z], 0)
    }

    // Stagger the two shoulder rows by half a pitch. The shader handles tread across the smooth crown.
    const tau = 2 * Math.PI, count = 16, pitch = radius * tau / count
    for (let k = 0; k < count; k++) {
      const depth = radius * (k % 2 === 0 ? 0.14 : 0.095)
      for (const side of [-1, 1]) {
        const angle = (k + (side > 0 ? 0 : 0.5)) * tau / count
        radialBox('CyberTyre', [0.028, 0.42 * pitch, depth],
          [side * hw * 0.985, 0, radius * 0.955 - depth * 0.44], angle, [0, -side * 0.14, 0])
      }
    }

    lathe('CyberCladding', [
      [rim - 0.026, face - 0.016], [rim - 0.024, face + 0.01],
      [rim + 0.016, face + 0.01], [rim + 0.018, face - 0.008],
    ], 24)
    const spokeLength = rim - 0.068
    for (let k = 0; k < 6; k++) {
      for (const side of [-1, 1]) {
        radialBox('CyberAlloy', [0.036, 0.026, spokeLength],
          [face - 0.032, side * 0.028, 0.06 + spokeLength / 2], k * tau / 6, [-side * 0.08, 0.16, 0])
      }
    }
    for (let k = 0; k < 12; k++) {
      radialBox('CyberRotor', [0.012, 0.012, 0.012], [face + 0.012, 0, rim - 0.004], k * tau / 12)
    }
    lathe('CyberCladding', [[0, face + 0.006], [0.062, face + 0.002], [0.068, face - 0.024], [0, face - 0.024]], 6)
  })
}

let shared: Group | undefined
/**
 * The one Behemoth and Leviathan wheel scene, built once: the trucks mount it (cyberVariant), and
 * the loading cover reads its tyre's contact points from it (treadWarm.ts) without building a body.
 */
export function cyberBajaWheel(): Group {
  return shared ??= new Group().add(...buildCyberBehemothWheel())
}
