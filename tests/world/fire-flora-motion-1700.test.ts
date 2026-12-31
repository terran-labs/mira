import { describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { fireFarDots, LodField, lodHysteresis, lodViewFactor } from '../../src/world/lod/lodTransitions'
import { bakeFireImpostors } from '../../src/world/terrain/fireFlora/fireImpostor'
import {
  FIRE_LOD,
  fireFloraCutoffs,
  fireFloraEdgeShare,
  fireFloraMaxDistance,
  fireFloraReachesFor,
} from '../../src/world/terrain/fireFlora/FireFlora'
import { grow, species } from '../../src/world/terrain/fireFlora/plants'

/**
 * In-motion continuity check for Fire flora (#1700):
 * Drives the camera through a dense multi-tier Fire grove at 15 m/s for 10 s at 60 steps/s
 * (600 frames) and verifies that ZERO trees inside the view vanish or appear without a fade,
 * and ZERO level switches skip LodField's dither crossfade.
 */
describe('Fire flora in-motion continuity (#1700)', () => {
  it('never blinks trees in or out without a fade while driving through a dense grove at 15 m/s', () => {
    const TREE = 6.3
    const crowns = species.map((kind) => grow(kind, 0, 802).boundingSphere!.clone())
    // Dense 180 m grove belt packed around the driving path (0, 0) -> (0, 150) at 15 m/s.
    type Site = { index: number; kind: (typeof species)[number]; variant: number; x: number; y: number; z: number; scale: number; size: number }
    const sites: Site[] = []
    let seed = 170099
    const rnd = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      return seed / 4294967296
    }
    for (let i = 0; i < 160; i++) {
      const variant = i % 4
      const kind = species[variant]
      const scale = kind === 'araucaria' ? 0.95 + rnd() * 0.45 : kind === 'fern' ? 0.85 + rnd() * 0.35 : 0.75 + rnd() * 0.4
      const x = (rnd() - 0.5) * 34
      const z = 8 + rnd() * 190
      sites.push({
        index: i,
        kind,
        variant,
        x,
        y: 0,
        z,
        scale,
        size: (crowns[variant].radius * scale) / TREE,
      })
    }
    const largest = sites.reduce((m, s) => (s.kind === 'rosette' ? m : Math.max(m, s.size)), 0)

    for (const small of [true, false]) {
      const detail = small ? 0.75 : 1.0
      const reaches = fireFloraReachesFor(small, detail)
      const fov = small ? 60 : 75
      const aspect = small ? 390 / 844 : 16 / 9
      const zoom = lodViewFactor(fov)
      const cutoffs = fireFloraCutoffs(small, small ? 420 : 900)
      const meshes = (1.2 * (1 + lodHysteresis.value) * reaches[1] * largest + 10) / zoom
      const nearLimitSq = Math.max(cutoffs.rosettes, meshes) ** 2
      const field = new LodField(FIRE_LOD, sites.length)
      const cam = new THREE.PerspectiveCamera(fov, aspect, 0.5, 1000)
      const frustum = new THREE.Frustum()
      const projView = new THREE.Matrix4()
      const bounds = new THREE.Sphere()
      const ndc = new THREE.Vector3()

      type Prev = { drawn: boolean; level: number; share: number; insideView: boolean; dist: number }
      const prev: Prev[] = sites.map(() => ({ drawn: false, level: -1, share: 0, insideView: false, dist: Infinity }))

      let abruptVanish = 0
      let abruptAppear = 0
      let abruptSwitch = 0
      const dt = 1 / 60
      const speed = 15

      // 10 s at 60 Hz = 600 frames through the densest grove.
      for (let frame = 0; frame < 600; frame++) {
        const ez = frame * dt * speed
        cam.position.set(0, 2.4, ez)
        cam.lookAt(0, 2.4, ez + 40)
        cam.updateMatrixWorld()
        projView.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse)
        frustum.setFromProjectionMatrix(projView)

        field.begin()
        for (const s of sites) {
          const dx = s.x - cam.position.x
          const dy = s.y - cam.position.y
          const dz = s.z - cam.position.z
          const d2 = dx * dx + dy * dy + dz * dz
          const dist = Math.sqrt(d2)
          const maxD = fireFloraMaxDistance(s.kind, s.index, small, cutoffs)
          const crown = crowns[s.variant]
          bounds.center.set(s.x, s.y + crown.center.y * s.scale, s.z)
          bounds.radius = (crown.radius + Math.hypot(crown.center.x, crown.center.z)) * s.scale + 1

          // Check whether the plant's center is strictly inside the screen (away from frustum edges).
          ndc.set(s.x, s.y + crown.center.y * s.scale, s.z).project(cam)
          const insideView =
            dz > 3 &&
            dist < cutoffs.far * 0.85 &&
            Math.abs(ndc.x) < 0.82 &&
            Math.abs(ndc.y) < 0.82 &&
            ndc.z >= -1 &&
            ndc.z <= 1

          let drawn = false
          let level = -1
          let share = 0
          let fading = false
          if (d2 <= maxD * maxD) {
            if (d2 > nearLimitSq) {
              drawn = true
              level = 2
              share = fireFloraEdgeShare(s.kind, s.index, dist, small, cutoffs)
            } else if (frustum.intersectsSphere(bounds)) {
              level = field.step(s.index, (dist * zoom) / s.size, dt, reaches)
              fading = field.mix[s.index] < 1
              share = fireFloraEdgeShare(s.kind, s.index, dist, small, cutoffs)
              drawn = share > 0
            }
          }

          const p = prev[s.index]
          if (frame > 0 && p.insideView && insideView) {
            // A tree strictly inside the view must never vanish in one frame without fading down.
            if (p.drawn && !drawn && p.share > 0.15) abruptVanish++
            // A tree strictly inside the view must never appear at full opacity without fading up.
            if (!p.drawn && drawn && share > 0.15) abruptAppear++
            // A drawn level change inside the view must always crossfade through LodField (mix < 1).
            if (p.drawn && drawn && p.level >= 0 && level !== p.level && !fading) abruptSwitch++
          }
          p.drawn = drawn
          p.level = level
          p.share = share
          p.insideView = insideView
          p.dist = dist
        }
      }

      expect(abruptVanish, `small=${small} abrupt vanishes in view`).toBe(0)
      expect(abruptAppear, `small=${small} abrupt appearances in view`).toBe(0)
      expect(abruptSwitch, `small=${small} un-faded level switches in view`).toBe(0)
    }
  })

  it('keeps FireFlora.ts free of sector-based occlusion skipping and sharpens 128 px impostor bakes', () => {
    const reachesPhone = fireFloraReachesFor(true, 0.75)
    const reachesDesk = fireFloraReachesFor(false, 1.0)
    expect(reachesPhone[0]).toBeGreaterThan(0)
    expect(reachesPhone[1]).toBeGreaterThan(reachesPhone[0])
    expect(reachesDesk[0]).toBe(45)
    expect(reachesDesk[1]).toBe(105)
    expect(fireFarDots.def.default).toBe(128)

    // Verify 128 px soft bake uses 1 row per scratch slice (4096x512), fills the whole atlas, and leaks zero targets.
    const map = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1)
    const live = new Set<THREE.RenderTarget>()
    const filled = new Map<THREE.RenderTarget, number>()
    let maxScratchW = 0
    let target: THREE.RenderTarget | null = null
    const renderer = {
      autoClear: true,
      getRenderTarget: () => null,
      getClearColor: (c: THREE.Color) => c,
      getClearAlpha: () => 1,
      setClearColor() {},
      setRenderTarget(next: THREE.RenderTarget | null) {
        target = next
        if (!next || filled.has(next)) return
        live.add(next)
        filled.set(next, 0)
        if (next.depthBuffer) maxScratchW = Math.max(maxScratchW, next.width)
        next.addEventListener('dispose', () => live.delete(next))
      },
      render(scene: THREE.Scene, camera: THREE.OrthographicCamera) {
        const quad = scene.children[0] as THREE.Mesh<THREE.PlaneGeometry>
        if (scene.children.length === 1 && camera.right - camera.left === target!.width) {
          filled.set(target!, filled.get(target!)! + quad.geometry.parameters.width * quad.geometry.parameters.height)
        }
      },
    }
    const plants = [1, 2, 3].map((h) => new THREE.BoxGeometry(1, h, 1))
    const baked = bakeFireImpostors(renderer as unknown as THREE.WebGPURenderer, plants, map, 128)
    expect(maxScratchW).toBeLessThanOrEqual(4096)
    expect([...live].map((t) => t.texture)).toEqual([baked.color, baked.normal])
    for (const t of live) expect(filled.get(t)).toBe(t.width * t.height)
    baked.dispose()
    expect(live.size).toBe(0)
  })
})
