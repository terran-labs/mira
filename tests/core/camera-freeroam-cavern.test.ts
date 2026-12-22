import * as THREE from 'three'
import { describe, expect, it } from 'vitest'
import { constrainCamera } from '../../src/core/ChaseCamera'

describe('Free Roam camera cavern-mouth entry and exterior clearance', () => {
  it('flies smoothly into an open cavern mouth without ratcheting onto the hillside roof', () => {
    // Models an open cavern mouth (like alpine.4 cavern #8 at s = 4 m):
    // supportBelow returns the excavated floor (17.0 m), while viewHeightAt snaps lenses
    // above roof - 2 up to the rising hillside roof (19.6..34.0 m).
    const roofAt = (x: number) => (x < 2 ? 17.5 : 17.5 + (x - 2) * 2.5)
    const floorY = 17.0
    const terrain = {
      heightAt: (x: number) => roofAt(x),
      liquidHeightAt: () => -Infinity,
      supportBelow: (x: number, y: number) => {
        const roof = roofAt(x)
        if (x >= 2 && x <= 20 && y < roof + 0.5) return floorY
        if (x >= 2 && x <= 20 && y >= roof + 0.5 && x >= 6) return roof
        return x >= 2 && x <= 20 ? floorY : roof
      },
      viewHeightAt: (x: number, _z: number, y: number) => {
        const roof = roofAt(x)
        if (x >= 2 && x <= 20 && roof - floorY > 1 && y > roof - 2) return roof
        return x >= 2 && x <= 20 ? floorY : roof
      },
    }

    const pos = new THREE.Vector3(-2, 19.4, 0)
    const desired = new THREE.Vector3()
    const out = new THREE.Vector3()
    for (let step = 0; step < 30; step++) {
      desired.set(pos.x + 0.6, pos.y, 0)
      constrainCamera(terrain, pos, desired, 1.2, 0, out, false, true, true)
      pos.copy(out)
    }

    // Camera enters deep inside the cavern under the mountain overburden without popping above roofAt(pos.x).
    expect(pos.x).toBeGreaterThan(14)
    expect(pos.y).toBeCloseTo(19.4, 2)
    expect(roofAt(pos.x) - pos.y).toBeGreaterThan(20)
  })

  it('still keeps Free Roam above the exterior hillside when flying over a closed cavern roof', () => {
    const roofY = 34.0
    const floorY = 17.0
    const terrain = {
      heightAt: () => roofY,
      liquidHeightAt: () => -Infinity,
      supportBelow: (_x: number, y: number) => (y >= roofY - 0.5 ? roofY : floorY),
      viewHeightAt: (_x: number, _z: number, y: number) => (y > roofY - 2 ? roofY : floorY),
    }

    const start = new THREE.Vector3(0, 36.0, 0)
    const desired = new THREE.Vector3(2, 34.2, 0)
    const out = constrainCamera(terrain, start, desired, 1.2, 0, new THREE.Vector3(), false, true, true)
    expect(out.y).toBeGreaterThanOrEqual(roofY + 1.2 - 1e-4)
  })
})
