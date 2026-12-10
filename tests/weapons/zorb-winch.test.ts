import { describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'
import { ZorbShield } from '../../src/vehicles/zorb'
import {
  createZorbMaglevState,
  stepZorbMaglev,
  zorbShellPoint,
  type ZorbMaglevTuning,
} from '../../src/weapons/bungee/rope'

const TUNING: ZorbMaglevTuning = {
  kp: 10,
  kd: 4.5,
  bankGain: 0.45,
  maxBankRad: (22 * Math.PI) / 180,
  groundScale: 0.22,
}

function integrateBody(
  q: THREE.Quaternion,
  w: THREE.Vector3,
  dt: number,
  dw: { x: number; y: number; z: number },
): void {
  w.x += dw.x; w.y += dw.y; w.z += dw.z
  const speed = w.length()
  if (speed > 1e-8) {
    const dq = new THREE.Quaternion().setFromAxisAngle(w.clone().multiplyScalar(1 / speed), speed * dt)
    q.premultiply(dq).normalize()
  }
}

describe('Zorb + Energy Winch outer shell attach & maglev leveling (#515)', () => {
  it('attaches to the outer Zorb sphere surface facing the anchor', () => {
    const center = { x: 10, y: 20, z: -5 }
    const anchor = { x: 10, y: 50, z: -45 } // delta = (0, 30, -40), length 50
    const radius = 5.25
    const out = zorbShellPoint(center, anchor, radius, { x: 0, y: 0, z: 0 })
    expect(out.x).toBeCloseTo(10, 6)
    expect(out.y).toBeCloseTo(20 + 0.6 * radius, 6)
    expect(out.z).toBeCloseTo(-5 - 0.8 * radius, 6)
    // Exact distance from Zorb centre equals radius.
    const dist = Math.hypot(out.x - center.x, out.y - center.y, out.z - center.z)
    expect(dist).toBeCloseTo(radius, 6)
    // Zero radius or coincident anchor falls back cleanly to centre without NaN.
    expect(zorbShellPoint(center, anchor, 0, { x: 0, y: 0, z: 0 })).toEqual(center)
    expect(zorbShellPoint(center, center, radius, { x: 0, y: 0, z: 0 })).toEqual(center)
  })

  it('smoothly levels a pitched or inverted Zorbed vehicle under aerial tow without oscillation', () => {
    const dt = 1 / 60
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(-1.1, 0.3, 0.7)) // pitched nose-down & rolled
    const w = new THREE.Vector3(1.2, 0.2, -0.9)
    const v = { x: 0, y: 0, z: -20 }
    const state = createZorbMaglevState()
    const dw = { x: 0, y: 0, z: 0 }

    for (let i = 0; i < 180; i++) {
      stepZorbMaglev(q, v, w, dt, 9.81, 0, state, TUNING, dw)
      integrateBody(q, w, dt, dw)
    }
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(q)
    expect(up.y).toBeGreaterThan(0.99)
    expect(Math.hypot(w.x, w.z)).toBeLessThan(0.1)

    // Exact 180-degree inversion also rights itself cleanly.
    const invQ = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI)
    const invW = new THREE.Vector3(0, 0, 0)
    const invState = createZorbMaglevState()
    for (let i = 0; i < 240; i++) {
      stepZorbMaglev(invQ, v, invW, dt, 9.81, 0, invState, TUNING, dw)
      integrateBody(invQ, invW, dt, dw)
    }
    expect(new THREE.Vector3(0, 1, 0).applyQuaternion(invQ).y).toBeGreaterThan(0.98)
  })

  it('banks naturally into lateral turn acceleration while capping max bank angle', () => {
    const dt = 1 / 60
    const q = new THREE.Quaternion()
    const w = new THREE.Vector3()
    const state = createZorbMaglevState()
    const dw = { x: 0, y: 0, z: 0 }
    // Steady right-hand circular aerial tour: speed 20 m/s, turn rate 0.35 rad/s -> lateral centripetal accel 7 m/s^2.
    const speed = 20
    const turnRate = 0.35
    let heading = 0
    for (let i = 0; i < 180; i++) {
      heading += turnRate * dt
      // Forward tangent as heading turns right (clockwise from above): (+sin(h), 0, -cos(h))
      const v = { x: Math.sin(heading) * speed, y: 0, z: -Math.cos(heading) * speed }
      stepZorbMaglev(q, v, w, dt, 9.81, 0, state, TUNING, dw)
      integrateBody(q, w, dt, dw)
    }
    // Centripetal inward normal for clockwise turn at current heading is (+cos(h), 0, +sin(h)).
    const inward = new THREE.Vector3(Math.cos(heading), 0, Math.sin(heading))
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(q)
    const bankDot = up.dot(inward)
    const bankAngleDeg = (Math.acos(THREE.MathUtils.clamp(up.y, -1, 1)) * 180) / Math.PI
    // Vehicle roof leans INTO the turn (positive dot with inward centripetal direction), comfortably capped.
    expect(bankDot).toBeGreaterThan(0.15)
    expect(bankAngleDeg).toBeGreaterThan(8)
    expect(bankAngleDeg).toBeLessThanOrEqual(23)
  })

  it('reduces leveling authority while rolling on a mountainside so Zorb skin friction rolls naturally', () => {
    const dt = 1 / 60
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.6, 0, 0))
    const w = { x: 0, y: 0, z: 0 }
    const v = { x: 0, y: 0, z: -10 }
    const airDw = { x: 0, y: 0, z: 0 }
    const groundDw = { x: 0, y: 0, z: 0 }
    stepZorbMaglev(q, v, w, dt, 9.81, 0, createZorbMaglevState(), TUNING, airDw)
    stepZorbMaglev(q, v, w, dt, 9.81, 1, createZorbMaglevState(), TUNING, groundDw)
    const airMag = Math.hypot(airDw.x, airDw.y, airDw.z)
    const groundMag = Math.hypot(groundDw.x, groundDw.y, groundDw.z)
    expect(airMag).toBeGreaterThan(0)
    expect(groundMag).toBeGreaterThan(0)
    expect(groundMag / airMag).toBeCloseTo(TUNING.groundScale, 2)
  })

  for (const [lang, Builder] of [['wgsl', THREE.WGSLNodeBuilder], ['glsl', THREE.GLSLNodeBuilder]] as const) {
    it(`compiles ZorbShield tether contact field ring cleanly in ${lang} (near and beyond)`, () => {
      const scene = new THREE.Scene()
      const shield = new ZorbShield(scene)
      shield.alpha = 0.65
      shield.tether = 1.1
      shield.tetherDir.set(0, 0.6, -0.8)
      try {
        for (const mesh of [shield.mesh, shield.beyond]) {
          const { vertex, fragment } = buildStages(mesh, Builder)
          expect(shaderScopeErrors(vertex, fragment, lang)).toEqual([])
        }
      } finally {
        shield.dispose()
      }
    })
  }
})
