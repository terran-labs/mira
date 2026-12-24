/**
 * A tree off screen keeps the shadow it throws into view (#1007).
 *
 * The bug this catches: turning or driving beside a wood took the tree out of the draw as its crown left
 * the picture, and its shadow left the meadow with it, so dark patches of grass flashed on and off.
 */
import { afterEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { shadowLight } from '../../src/world/lowSunShadow'
import { ConiferForest, type ConiferView } from '../../src/world/terrain/conifers/coniferForest'
import { shadowSlide, slidBoxInView, slidSphereInView } from '../../src/world/terrain/shadowInView'

const VIEW: ConiferView = { heroReach: 60, heroCount: 4, midReach: 200, band: 20, shadowReach: 50, far: 1600, shadows: true }

/** A camera 8 m up at the origin, looking down a little toward -z. */
function look(): { camera: THREE.PerspectiveCamera; frustum: THREE.Frustum } {
  const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 4000)
  camera.position.set(0, 8, 0)
  camera.lookAt(0, 0, -30)
  camera.updateMatrixWorld()
  const m = new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
  return { camera, frustum: new THREE.Frustum().setFromProjectionMatrix(m) }
}

/** What the forest draws of one tree at (x, z), under a light from `light`. */
function one(x: number, z: number, light: [number, number, number], view = VIEW) {
  shadowLight.set(...light).normalize()
  const { camera, frustum } = look()
  const material = new THREE.MeshStandardNodeMaterial()
  const forest = new ConiferForest([{ x, y: 0, z, yaw: 0, girth: 1, height: 1, tint: 1, variant: 0 }], 2048, material)
  try { forest.update(camera, frustum, view); return { ...forest.stats } } finally { forest.dispose(); material.dispose() }
}

afterEach(() => { shadowLight.set(0, 1, 0) })

describe('shadows of trees off screen (#1007)', () => {
  // The right edge of this view is about 26 m out at 25 m ahead: the tree stands well past it.
  it('casts while its shadow falls across the ground in view', () => {
    const stats = one(38, -25, [1, 0.8, 0])
    expect(stats.midShadow).toBe(1)
    expect(stats.hero, 'no close detail is spent on a tree nobody sees').toBe(0)
  })
  it('is left out when its shadow falls away from the view', () => {
    expect(one(38, -25, [-1, 0.8, 0]).midShadow).toBe(0)
  })
  it('is left out past the reach of tree shadows, and where there are none', () => {
    expect(one(120, -25, [1, 0.8, 0])).toMatchObject({ mid: 0, midShadow: 0 })
    expect(one(38, -25, [1, 0.8, 0], { ...VIEW, shadows: false, shadowReach: 0 })).toMatchObject({ mid: 0, midShadow: 0 })
  })

  it('never misses a caster: every place along the slide that is in view keeps it', () => {
    const { frustum } = look(), slide = new THREE.Vector3(), at = new THREE.Vector3()
    let kept = 0
    for (let i = 0; i < 4000; i++) {
      const r = (k: number) => { const s = Math.sin(i * 12.9898 + k * 78.233) * 43758.5453; return s - Math.floor(s) }
      const sphere = new THREE.Sphere(new THREE.Vector3((r(1) - 0.5) * 160, 4 + r(2) * 14, (r(3) - 0.5) * 160), 1 + r(4) * 5)
      const box = new THREE.Box3().setFromCenterAndSize(sphere.center, at.set(1, 1, 1).multiplyScalar(sphere.radius))
      const light = new THREE.Vector3(r(5) - 0.5, r(6), r(7) - 0.5).normalize()
      shadowSlide(light, sphere.center.y, slide)
      let seen = false
      for (let t = 0; t <= 1 && !seen; t += 0.05) seen = frustum.containsPoint(at.copy(sphere.center).addScaledVector(slide, t))
      if (!seen) continue
      kept++
      expect(slidSphereInView(frustum, sphere, slide)).toBe(true)
      expect(slidBoxInView(frustum, box, slide)).toBe(true)
    }
    expect(kept).toBeGreaterThan(300)
  })
  it('keeps to finite numbers for a light at or below the horizon', () => {
    for (const y of [0, -0.2]) for (const n of shadowSlide({ x: 1, y, z: 0 }, 10, new THREE.Vector3()).toArray()) expect(Number.isFinite(n)).toBe(true)
  })
})
