/**
 * The build cursor points at what the player sees (#542). The bug: the planet is drawn round and the
 * cursor's ray was tested against the flat world, so a piece set down 100 m away landed well short of
 * the cursor, and short by more the further off it was.
 */
import { describe, expect, it } from 'vitest'
import { Vector3 } from 'three/webgpu'
import { groundUnder, levelUnder, type Spot } from '../../src/build/cursorRay'
import { curveParam, curveRadius } from '../../src/world/curve'
import { bendPoint } from '../../src/ui/nameplates/curvature'

const eye = new Vector3(120, 55, -340)
const round = new Vector3(eye.x, eye.z, 1 / curveRadius(2048, curveParam.def.default))
const flat = new Vector3(eye.x, eye.z, 0)
const hills = (x: number, z: number) => 6 + 4 * Math.sin(x / 90) + 3 * Math.cos(z / 70)
/** The ray from the eye through where a world point is drawn. */
const through = (p: Spot, bend: Vector3) => ({ origin: eye, direction: bendPoint(p, bend, new Vector3()).sub(eye).normalize() })

describe('the build cursor', () => {
  for (const [name, bend] of [['the round planet', round], ['a flat one', flat]] as const) {
    it(`finds the ground drawn under it on ${name}`, () => {
      for (const d of [15, 40, 80, 120, 160]) for (let a = 0; a < 360; a += 30) {
        const x = eye.x + d * Math.cos(a * Math.PI / 180), z = eye.z + d * Math.sin(a * Math.PI / 180)
        const out: Spot = { x: 0, y: 0, z: 0 }
        expect(groundUnder(through({ x, y: hills(x, z), z }, bend), bend, hills, 700, out)).toBeLessThan(700)
        expect(Math.hypot(out.x - x, out.z - z), `${d} m out at ${a} degrees`).toBeLessThan(0.5)
      }
    })

    it(`finds a deck drawn under it on ${name}`, () => {
      for (const d of [15, 60, 120, 160]) for (const y of [8, 22, 40]) {
        // On the round planet a deck's top is out of sight past the horizon of its own height.
        if (bend.z > 0 && d > 0.95 * Math.sqrt(2 * (eye.y - y) / bend.z)) continue
        const p = { x: eye.x + d * 0.6, y, z: eye.z - d * 0.8 }, out: Spot = { x: 0, y: 0, z: 0 }
        expect(levelUnder(through(p, bend), bend, y, out)).toBeLessThan(700)
        expect(Math.hypot(out.x - p.x, out.z - p.z)).toBeLessThan(0.1)
      }
    })
  }

  it('finds nothing in the sky, and no deck from below', () => {
    const out: Spot = { x: 0, y: 0, z: 0 }
    const up = { origin: eye, direction: new Vector3(0.3, 0.4, 0.5).normalize() }
    expect(groundUnder(up, round, hills, 700, out)).toBe(Infinity)
    for (const bend of [round, flat]) expect(levelUnder(up, bend, 90, out)).toBe(Infinity)
  })
})
