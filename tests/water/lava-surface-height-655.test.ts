/**
 * Issue #655 invariants:
 * 1. Drawn lava sea vertex wave height (`LAVA_BODY` + clipmap shoaling) matches the physics / camera
 *    liquid-surface height query (`fieldOffset` / `liquidWaveOffset`), and `updateDrawnSea` handles
 *    lava seas directly so split-lens crossings match clipmap wave troughs without slivers.
 * 2. `Volcanics.apron` (`matrixAutoUpdate = false`) updates both `matrix` and `matrixWorld` via
 *    `syncStaticMeshPosition` whenever the camera or sea level moves.
 * 3. Submerged terrain, `lavaSea` underside (`lavaSurfaceMaterials`), and `AlienSkyMesh` all
 *    converge to the exact same `lavaMediumFarColor` at `kept = 0` (eliminating the razor-sharp
 *    dark seabed vs flat bright peach horizon seam under lava), and `cameraInLava` stays active
 *    when the lens straddles a lava wave so back faces are never discarded mid-crossing.
 */
import { describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { fieldOffset, liquidShoal, liquidWaves, type LiquidBody } from '../../src/world/water/liquidWaves'
import { CLIPMAP_LAYOUTS } from '../../src/world/water/clipmap'
import { drawnSeaNearNow, lensCoverNow, lensNearSeaNow, setLensCamera, updateDrawnSea } from '../../src/world/water/drawnSurface'
import { lavaMediumFarColor, lavaMediumShade } from '../../src/world/water/lavaMedium'
import { Underwater, lavaSurfaceMaterials, waterUnderwater } from '../../src/world/water/underwater'
import { cameraInLava } from '../../src/world/water/daylight'
import { createLavaMaterial } from '../../src/fx/material'
import { syncStaticMeshPosition } from '../../src/world/terrain/volcanics'
import type { Game } from '../../src/core/Game'
import type { Terrain } from '../../src/world/Terrain'

const LAVA_BODY: LiquidBody = { kind: 'sea', liquid: 'lava', frozen: false }

describe('issue #655: sub-lava horizon, split-lens parity, and apron matrix sync', () => {
  it('matches drawn lava sea wave displacement to the physics/camera liquid height query and activates drawn-sea split for lava', () => {
    const field = liquidWaves(LAVA_BODY)
    expect(field.components.length).toBeGreaterThan(0)

    const cell = CLIPMAP_LAYOUTS[3].base
    const minLen = 3 * cell
    const invSpan = 0.5 / cell
    const smoothstep = (x: number) => {
      const u = Math.min(1, Math.max(0, x))
      return u * u * (3 - 2 * u)
    }

    // Verify vertex-stage wave height agrees with `fieldOffset` across deep & shallow beds and sea levels.
    for (const level of [0, -3.5, 4.25]) {
      for (const depth of [0.4, 2.0, 12.0]) {
        const s = liquidShoal(field, depth)
        for (const [x, z] of [[0, 290], [42.5, -118.2], [-210, 75]]) {
          const queryY = level + fieldOffset(field, x, z, depth)
          let drawnWave = 0
          for (const c of field.components) {
            const len = (Math.PI * 2) / Math.max(1e-4, Math.hypot(c.kx, c.kz))
            const keep = smoothstep((len - minLen) * invSpan)
            drawnWave += c.amplitude * keep * Math.sin(c.kx * x + c.kz * z + c.phase)
          }
          const drawnY = level + drawnWave * s
          expect(Math.abs(drawnY - queryY)).toBeLessThan(1e-6)
        }
      }
    }

    // Verify `updateDrawnSea` accepts `liquid: 'lava'` and activates per-pixel sea split.
    const cam = new THREE.PerspectiveCamera(60, 1.6, 0.1, 1000)
    cam.position.set(0, 0.02, 290)
    cam.lookAt(0, 0.02, 280)
    cam.updateMatrixWorld()
    setLensCamera(cam)
    try {
      updateDrawnSea({
        level: 0,
        components: field.components,
        shoal: 1,
        lensDepth: 12,
        cell,
        near: true,
        liquid: 'lava',
        camX: 0,
        camZ: 290,
        nearReach: 0.25,
      })
      expect(drawnSeaNearNow()).toBe(true)
      expect(lensNearSeaNow()).toBe(true)
      expect(lensCoverNow(cam)).toBe('split')
    } finally {
      updateDrawnSea({ level: 0, components: [], shoal: 0, cell: 1, near: false, liquid: 'water' })
      setLensCamera(null)
    }
  })

  it('keeps static apron matrix and matrixWorld synced when position changes', () => {
    const mesh = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial())
    mesh.matrixAutoUpdate = false
    mesh.matrixWorldAutoUpdate = false
    mesh.updateMatrix()
    mesh.matrixWorld.copy(mesh.matrix)

    syncStaticMeshPosition(mesh, 128, -4.5, -256)
    expect(mesh.position.toArray()).toEqual([128, -4.5, -256])
    expect(mesh.matrix.elements[12]).toBe(128)
    expect(mesh.matrix.elements[13]).toBe(-4.5)
    expect(mesh.matrix.elements[14]).toBe(-256)
    expect(mesh.matrixWorld.elements[12]).toBe(128)
    expect(mesh.matrixWorld.elements[13]).toBe(-4.5)
    expect(mesh.matrixWorld.elements[14]).toBe(-256)

    syncStaticMeshPosition(mesh, 128, 2.25, -256)
    expect(mesh.matrix.elements[13]).toBe(2.25)
    expect(mesh.matrixWorld.elements[13]).toBe(2.25)

    mesh.geometry.dispose()
    mesh.material.dispose()
  })

  it('converges submerged terrain, lava surface underside, and sky dome to the exact same far colour', () => {
    const tint: [number, number, number] = [1.12, 0.21, 0.022]
    const dirs: [number, number, number][] = [
      [0, -1, 0],
      [1, 0, 0],
      [0.6, 0.02, -0.8],
      [-0.4, 0.5, 0.768],
      [0, 1, 0],
    ]
    for (const tNow of [0, 3.7, 19.4]) {
      for (const [vx, vy, vz] of dirs) {
        const len = Math.hypot(vx, vy, vz)
        const nx = vx / len, ny = vy / len, nz = vz / len
        const skyFar = lavaMediumFarColor(12, -5, 290, nx, ny, nz, tint[0], tint[1], tint[2], tNow)
        const bedFar = lavaMediumShade(12, -5, 290, nx, ny, nz, tint[0], tint[1], tint[2], 0.04, 0.03, 0.03, 0, tNow)
        const lavaUndersideFar = lavaMediumShade(12, -5, 290, nx, ny, nz, tint[0], tint[1], tint[2], 2.4, 0.9, 0.15, 0, tNow)

        for (let ch = 0; ch < 3; ch++) {
          expect(bedFar[ch]).toBeCloseTo(skyFar[ch], 6)
          expect(lavaUndersideFar[ch]).toBeCloseTo(skyFar[ch], 6)
        }
      }
    }

    // Lava materials must register in lavaSurfaceMaterials so Underwater applies callLavaMedium.
    const lavaSea = createLavaMaterial({ shoreline: true, far: true, clipmap: true })
    try {
      expect(lavaSurfaceMaterials.has(lavaSea.material)).toBe(true)
    } finally {
      lavaSea.material.dispose()
    }
  })

  it('keeps cameraInLava active while straddling a lava surface and clears it once above', () => {
    const previous = waterUnderwater.value
    waterUnderwater.value = true
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(60, 1.6, 0.1, 1000)
    const terrain = {
      liquidKindAt: () => 'lava' as const,
      liquidHeightAt: () => 0,
      liquidLevelAt: () => 0,
    } as unknown as Terrain
    const effect = new Underwater({ scene, camera } as unknown as Game, terrain)

    const at = (y: number) => {
      camera.position.set(0, y, 290)
      camera.lookAt(0, y, 280)
      camera.updateMatrixWorld()
    }
    try {
      // Camera centre slightly above surface (+0.02 m) while near plane straddles the lava wave:
      // cameraInLava must stay 1 so underside back faces are not discarded and AlienSkyMesh stays in lava mode.
      at(0.02)
      effect.update(1 / 60)
      expect(lensNearSeaNow()).toBe(true)
      expect(lensCoverNow(camera)).toBe('split')
      expect(cameraInLava.value).toBe(1)

      // Camera near plane completely clear above the surface (+0.6 m): cameraInLava must drop to 0.
      at(0.6)
      effect.update(1 / 60)
      expect(lensCoverNow(camera)).toBe('above')
      expect(cameraInLava.value).toBe(0)

      // Well above the split band (+4 m): cameraInLava stays 0.
      at(4)
      effect.update(1 / 60)
      expect(cameraInLava.value).toBe(0)
    } finally {
      effect.dispose()
      waterUnderwater.value = previous
    }
  })
})
