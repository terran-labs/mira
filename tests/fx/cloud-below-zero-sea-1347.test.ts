// Issue #1347: clouds from the far side of a curved planet must never paint onto open sea or
// ground when the camera dips at or below world height zero (for example in a wave trough), while
// sky clouds above the horizon and orbital limb clouds remain identical.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { texture, uniform } from 'three/tsl'
import { cloudPlanetRayLimit } from '../../src/fx/post/cloudOrbit'
import { cloudVolume } from '../../src/fx/post/clouds'
import { cloudVolumeStrata } from '../../src/fx/post/cloudStrata'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'

const STOP = 10_000

describe('below-zero planet horizon guard for clouds (#1347)', () => {
  it('stops every downward ray at 0 when the camera is at or below world height zero', () => {
    for (const radius of [578, 2000, 10_000]) {
      const invR = 1 / radius
      for (const camY of [0, -0.01, -0.1, -0.5, -1, -2, -25]) {
        for (const dirY of [-1e-4, -0.005, -0.05, -0.25, -0.8, -1]) {
          expect(cloudPlanetRayLimit(STOP, camY, dirY, radius, invR), `R=${radius} y=${camY} dirY=${dirY}`).toBe(0)
        }
      }
    }
  })

  it('leaves horizontal and upward sky rays unchanged at every camera height', () => {
    for (const radius of [578, 2000, 10_000]) {
      const invR = 1 / radius
      for (const camY of [-2, -0.1, 0, 0.1, 1, 300, 5000]) {
        for (const dirY of [0, 1e-4, 0.05, 0.35, 1]) {
          expect(cloudPlanetRayLimit(STOP, camY, dirY, radius, invR), `R=${radius} y=${camY} dirY=${dirY}`).toBe(STOP)
        }
      }
    }
  })

  it('preserves planet-limb sky rays above y = 0 and stays continuous across y = 0', () => {
    for (const radius of [578, 2000]) {
      const invR = 1 / radius
      // Tiny positive heights must still stop steep downward rays without f32 cancellation.
      for (const camY of [1e-5, 0.01, 0.1, 1]) {
        const hit = cloudPlanetRayLimit(STOP, camY, -0.1, radius, invR)
        expect(hit, `R=${radius} y=${camY}`).toBeGreaterThanOrEqual(0)
        expect(hit, `R=${radius} y=${camY}`).toBeLessThan(20)
      }
      // Continuity as y approaches 0 from above for a fixed downward ray.
      expect(cloudPlanetRayLimit(STOP, 1e-6, -0.05, radius, invR)).toBeLessThan(0.01)

      // From mountain height or orbit, rays above the geometric horizon limb pass untouched;
      // rays hitting the planet body stop at the planet surface.
      for (const camY of [300, 5000]) {
        const limbSin = Math.sqrt(camY * (2 * radius + camY)) / (radius + camY)
        const aboveLimb = -(limbSin * 0.95)
        const onPlanet = -((limbSin + 1) * 0.5)
        expect(cloudPlanetRayLimit(STOP, camY, aboveLimb, radius, invR), `above limb y=${camY}`).toBe(STOP)
        const surfaceHit = cloudPlanetRayLimit(STOP, camY, onPlanet, radius, invR)
        expect(surfaceHit, `on planet y=${camY}`).toBeGreaterThan(camY * 0.5)
        expect(surfaceHit, `on planet y=${camY}`).toBeLessThan(STOP)
      }
    }
  })

  it('leaves flat worlds unchanged', () => {
    expect(cloudPlanetRayLimit(STOP, -0.5, -0.2, 1e6, 0)).toBe(STOP)
    expect(cloudPlanetRayLimit(STOP, 50, -0.5, 1e6, 0)).toBe(STOP)
  })

  it('wires cloudPlanetRayLimitNode into all three cloud renderers and compiles cleanly in WGSL and GLSL', () => {
    for (const rel of ['../../src/fx/post/clouds.ts', '../../src/fx/post/cloudStrata.ts', '../../src/world/sky/paintedDeck.ts']) {
      const src = readFileSync(new URL(rel, import.meta.url), 'utf8')
      expect(src, rel).toContain('cloudPlanetRayLimitNode(')
      expect(src, rel).not.toContain('planet.x.greaterThan(0)')
      expect(src, rel).not.toContain('near.greaterThan(0)')
    }

    const depth = texture(new THREE.DepthTexture(2, 2))
    const cam = {
      projInv: uniform(new THREE.Matrix4()),
      camWorld: uniform(new THREE.Matrix4()),
      camPos: uniform(new THREE.Vector3(0, -0.1, 0)),
    }
    const source = {
      sunDirection: new THREE.Vector3(0, 1, 0),
      sunColor: new THREE.Color(1, 1, 1),
      horizonColor: new THREE.Color(0.5, 0.7, 0.95),
      clouds: {
        coverage: 0.5,
        density: 0.5,
        atmosphere: 1,
        scale: 0.0002,
        elevation: 0.5,
        speed: 0.002,
        offset: { x: 0, y: 0 },
        worldSize: 2048,
        look: 2,
      },
    }
    const geom = new THREE.PlaneGeometry(2, 2)
    try {
      const targets = [
        { label: 'look0', target: cloudVolume(depth, cam, source, { scale: 0.5, steps: 16, look: 0 }) },
        { label: 'look2', target: cloudVolumeStrata(depth, cam, source, { scale: 0.5, steps: 24, lightTaps: 3, look: 2 }) },
      ]
      for (const { label, target } of targets) {
        const node = (target as unknown as { node: THREE.Node }).node
        const mWgsl = new THREE.MeshBasicNodeMaterial()
        const mGlsl = new THREE.MeshBasicNodeMaterial()
        mWgsl.fragmentNode = node
        mGlsl.fragmentNode = node
        try {
          const wgsl = buildStages(new THREE.Mesh(geom, mWgsl), THREE.WGSLNodeBuilder)
          const glsl = buildStages(new THREE.Mesh(geom, mGlsl), THREE.GLSLNodeBuilder)
          expect(shaderScopeErrors(wgsl.vertex, wgsl.fragment, 'wgsl'), `${label} wgsl`).toEqual([])
          expect(shaderScopeErrors(glsl.vertex, glsl.fragment, 'glsl'), `${label} glsl`).toEqual([])
        } finally {
          mWgsl.dispose()
          mGlsl.dispose()
          target.dispose?.()
        }
      }
    } finally {
      geom.dispose()
    }
  })
})
