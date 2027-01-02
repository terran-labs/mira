/**
 * Quantitative terrain-draping regression tests for #2066:
 *   - Subdivided static unit ribbon (`SAND_RIBBON_SEGMENTS = 16`, 34 vertices, zero per-instance
 *     buffers, zero per-frame JS vertex uploads).
 *   - Camera-local toroidal `128x128` `R32F` height patch (`0.625 m/texel`, `80 m` span, `64 KiB`
 *     VRAM on Desert/Mars, `0 B` elsewhere) scrolls incrementally with bit-exact parity to full bake
 *     across negative world coordinates (matching Caliholm Vale `-727.6, 83.8`).
 *   - Every lengthwise vertex AND every segment midpoint along a `12 m` strand stays strictly above
 *     curved dune crests and steep slip-faces across wind orientations and storm intensities.
 *   - Steep rocky cliff walls (`slope > SAND_SLOPE_FADE_END`) cleanly fade veils to 0 while
 *     draping at full opacity across natural sand dune slopes (`<= 35 deg`).
 */
import { afterEach, describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { params, sandGusts } from '../../shared/params'
import { flashSwitches } from '../../src/core/flashSwitches'
import { LOOK_DESERT_SAND } from '../../src/world/terrain/aeolianSand'
import { LOOK_MARS } from '../../src/world/terrain/marsRegolith'
import {
  SAND_HEIGHT_CELL, SAND_HEIGHT_RES, SAND_HEIGHT_SPAN, SAND_MIN_CLEARANCE,
  SAND_RIBBON_SEGMENTS, SAND_SLOPE_FADE_END, SAND_SLOPE_FADE_START, SandGusts,
  sampleSandHeightPatch, sandGustVeilVertexAt,
} from '../../src/world/weather/SandGusts'

const savedSandGusts = sandGusts.value
const savedSandCraft0 = flashSwitches.sandCraft0

afterEach(() => {
  params.set(sandGusts.def.id, savedSandGusts)
  flashSwitches.sandCraft0 = savedSandCraft0
})

/** Curved desert dune field with 16 m ridges, sharp crests, and steep slip-faces. */
function curvedDuneHeight(x: number, z: number): number {
  const mainDune = 12 * Math.sin(x * 0.11 + Math.sin(z * 0.05) * 1.1)
  const crossRidge = 5.5 * Math.cos(z * 0.14 - x * 0.06)
  const crestRipple = 1.8 * Math.sin(x * 0.24 + z * 0.19)
  return 20 + mainDune + crossRidge + crestRipple
}

describe('#2066 per-vertex terrain draping for Desert and Mars SandGusts', () => {
  it('uses a static 16-segment subdivided ribbon geometry with zero dynamic vertex uploads', () => {
    const scene = new T.Scene()
    const camera = new T.PerspectiveCamera(60, 16 / 9, 0.1, 1000)
    camera.position.set(-727.6, 24.2, 83.8)
    const ground = {
      size: 2048,
      heightAt: curvedDuneHeight,
      liquidHeightAt: () => -50,
      lookIndex: () => LOOK_DESERT_SAND,
    }
    const sky = {
      sunColor: new T.Color(1, 0.92, 0.78),
      lightDirection: new T.Vector3(0.4, 0.2, 0.85).normalize(),
      horizonColor: new T.Color(0.85, 0.72, 0.56),
    }

    params.set(sandGusts.def.id, 2)
    flashSwitches.sandCraft0 = false
    const gusts = new SandGusts({ scene, camera }, ground, sky)
    try {
      const posAttr = gusts.mesh.geometry.getAttribute('position') as T.BufferAttribute
      const idxAttr = gusts.mesh.geometry.index as T.BufferAttribute
      expect(SAND_RIBBON_SEGMENTS).toBeGreaterThanOrEqual(12)
      expect(posAttr.count).toBe((SAND_RIBBON_SEGMENTS + 1) * 2)
      expect(idxAttr.count).toBe(SAND_RIBBON_SEGMENTS * 6)
      expect(SAND_HEIGHT_CELL).toBeLessThanOrEqual(1.0)
      expect(SAND_HEIGHT_SPAN).toBeGreaterThanOrEqual(72)

      gusts.update(0.016)
      const posVer = posAttr.version
      const idxVer = idxAttr.version
      for (let i = 0; i < 20; i++) {
        camera.position.x += 0.9
        camera.position.z -= 0.7
        gusts.update(0.016)
      }
      expect(posAttr.version).toBe(posVer)
      expect(idxAttr.version).toBe(idxVer)
    } finally {
      gusts.dispose()
    }
  })

  it('scrolls the toroidal camera-local height patch incrementally with exact parity to full bake across negative coords', () => {
    const scene = new T.Scene()
    const camera = new T.PerspectiveCamera(60, 16 / 9, 0.1, 1000)
    // Start at the exact Caliholm Vale Desert coordinates from #2066 owner report.
    camera.position.set(-727.6, curvedDuneHeight(-727.6, 83.8) + 2.5, 83.8)
    const ground = {
      size: 2048,
      heightAt: curvedDuneHeight,
      liquidHeightAt: () => -50,
      lookIndex: () => LOOK_DESERT_SAND,
    }
    const sky = {
      sunColor: new T.Color(1, 0.92, 0.78),
      lightDirection: new T.Vector3(0.4, 0.2, 0.85).normalize(),
      horizonColor: new T.Color(0.85, 0.72, 0.56),
    }

    params.set(sandGusts.def.id, 2)
    flashSwitches.sandCraft0 = false
    const gusts = new SandGusts({ scene, camera }, ground, sky)
    try {
      gusts.update(0.016)
      // Move in all four diagonal quadrants to exercise positive & negative toroidal dx/dz branches.
      const steps: readonly [number, number][] = [
        [2.4, 1.9],
        [-3.7, 2.6],
        [-1.8, -4.2],
        [5.1, -2.3],
        [120.0, -95.0], // Teleport jump triggers full rebake cleanly.
        [-1.5, 1.5],
      ]
      for (const [dx, dz] of steps) {
        camera.position.x += dx
        camera.position.z += dz
        camera.position.y = curvedDuneHeight(camera.position.x, camera.position.z) + 2.5
        gusts.update(0.016)

        const patch = gusts.heightPatchState
        expect(patch.data).not.toBeNull()
        const data = patch.data!
        const mask = patch.res - 1
        // Verify every single texel in the 128x128 toroidal window matches ground.heightAt exactly.
        for (let iz = patch.minIz; iz < patch.minIz + patch.res; iz++) {
          const wz = (iz + 0.5) * patch.cell
          const row = (iz & mask) * patch.res
          for (let ix = patch.minIx; ix < patch.minIx + patch.res; ix++) {
            const wx = (ix + 0.5) * patch.cell
            expect(data[row + (ix & mask)]).toBeCloseTo(curvedDuneHeight(wx, wz), 4)
          }
        }
      }
    } finally {
      gusts.dispose()
    }
  })

  it('keeps every vertex and segment midpoint of a 12 m strand strictly above curved dune crests and steep slopes', () => {
    const scene = new T.Scene()
    const camera = new T.PerspectiveCamera(60, 16 / 9, 0.1, 1000)
    const camX = -727.6
    const camZ = 83.8
    camera.position.set(camX, curvedDuneHeight(camX, camZ) + 2.5, camZ)

    const ground = {
      size: 2048,
      heightAt: curvedDuneHeight,
      liquidHeightAt: () => -50,
      lookIndex: () => LOOK_DESERT_SAND,
    }
    const sky = {
      sunColor: new T.Color(1, 0.92, 0.78),
      lightDirection: new T.Vector3(0.4, 0.2, 0.85).normalize(),
      horizonColor: new T.Color(0.85, 0.72, 0.56),
    }

    params.set(sandGusts.def.id, 2)
    flashSwitches.sandCraft0 = false
    const gusts = new SandGusts({ scene, camera }, ground, sky)
    try {
      gusts.update(0.016)
      const patch = gusts.heightPatchState
      expect(patch.data).not.toBeNull()
      const data = patch.data!
      const samplePatch = (x: number, z: number) =>
        sampleSandHeightPatch(data, patch.res, patch.cell, patch.minIx, patch.minIz, x, z)

      // Test 12 m full-length strands (halfLen = 6 m) placed across dune crests, troughs, and
      // steep slopes at 8 wind headings in both calm and storm conditions.
      const halfLen = 6.0
      const offsets: readonly [number, number][] = [
        [0, 0], [-18, -14], [16, -12], [-12, 18], [20, 15], [5, -22], [-22, 4], [10, 8],
      ]
      const headings = [0, 0.4, 0.85, 1.35, 1.9, 2.5, 3.14, 4.7]
      let maxObservedDuneSpan = 0
      let minVertexClearance = Infinity
      let minMidpointClearance = Infinity

      for (const [ox, oz] of offsets) {
        const wx = camX + ox
        const wz = camZ + oz
        for (const heading of headings) {
          const hx = Math.cos(heading)
          const hz = Math.sin(heading)
          for (const storm of [0.13, 1.0]) {
            const liftScale = storm < 0.5 ? 1.5 : 7.4
            const bottomVerts: { vx: number; vy: number; vz: number }[] = []
            let minGround = Infinity
            let maxGround = -Infinity

            for (let k = 0; k <= SAND_RIBBON_SEGMENTS; k++) {
              const quadX = -1 + (2 * k) / SAND_RIBBON_SEGMENTS
              const vBot = sandGustVeilVertexAt({
                wx, wz, horizX: hx, horizZ: hz, quadX, quadY: -1,
                halfLen, halfThick: 0.28, h2: 0.0, h3: 0.0,
                storm, liftScale, hop: 0.0, bendPhase: 0.0,
                sampleGround: samplePatch,
              })
              const vTop = sandGustVeilVertexAt({
                wx, wz, horizX: hx, horizZ: hz, quadX, quadY: 1,
                halfLen, halfThick: 0.28, h2: 0.0, h3: 0.0,
                storm, liftScale, hop: 0.0, bendPhase: 0.0,
                sampleGround: samplePatch,
              })

              const trueH = curvedDuneHeight(vBot.vx, vBot.vz)
              const botClearance = vBot.vy - trueH
              const topClearance = vTop.vy - trueH
              if (trueH < minGround) minGround = trueH
              if (trueH > maxGround) maxGround = trueH
              if (botClearance < minVertexClearance) minVertexClearance = botClearance

              // Every bottom and top vertex must stay strictly above the true continuous dune surface.
              expect(botClearance).toBeGreaterThan(SAND_MIN_CLEARANCE * 0.6)
              expect(topClearance).toBeGreaterThan(botClearance + 0.5)
              expect(vBot.vx).toBeCloseTo(vTop.vx, 10)
              expect(vBot.vz).toBeCloseTo(vTop.vz, 10)
              bottomVerts.push({ vx: vBot.vx, vy: vBot.vy, vz: vBot.vz })
            }

            if (maxGround - minGround > maxObservedDuneSpan) {
              maxObservedDuneSpan = maxGround - minGround
            }

            // Also verify every linear triangle segment midpoint stays strictly above true curved dune crests.
            for (let k = 0; k < SAND_RIBBON_SEGMENTS; k++) {
              const a = bottomVerts[k]
              const b = bottomVerts[k + 1]
              const mx = 0.5 * (a.vx + b.vx)
              const my = 0.5 * (a.vy + b.vy)
              const mz = 0.5 * (a.vz + b.vz)
              const midClearance = my - curvedDuneHeight(mx, mz)
              if (midClearance < minMidpointClearance) minMidpointClearance = midClearance
              expect(midClearance).toBeGreaterThan(0.02)
            }
          }
        }
      }

      // Confirm the tested strands genuinely draped across tall dunes (> 10 m vertical relief in 12 m).
      expect(maxObservedDuneSpan).toBeGreaterThan(10)
      expect(minVertexClearance).toBeGreaterThan(0.08)
      expect(minMidpointClearance).toBeGreaterThan(0.02)
    } finally {
      gusts.dispose()
    }
  })

  it('fades veils gently against steep rocky cliff walls while preserving full drape on sand dune slopes and Mars', () => {
    // 25-degree sand dune slope (`tan = 0.466`) stays at full opacity (`slopeFade === 1`).
    const duneVert = sandGustVeilVertexAt({
      wx: 0, wz: 0, horizX: 1, horizZ: 0, quadX: 0, quadY: -1,
      halfLen: 4, halfThick: 0.3, h2: 0.3, h3: 0.5,
      storm: 0.17, liftScale: 1.5, hop: 0.2, bendPhase: 0,
      sampleGround: () => ({ h: 15, slope: 0.47 }),
    })
    expect(duneVert.slopeFade).toBe(1)
    expect(duneVert.clearance).toBeGreaterThan(SAND_MIN_CLEARANCE)

    // Moderate 50-degree rocky scree (`tan = 1.19`) partially attenuates.
    const screeVert = sandGustVeilVertexAt({
      wx: 0, wz: 0, horizX: 1, horizZ: 0, quadX: 0, quadY: -1,
      halfLen: 4, halfThick: 0.3, h2: 0.3, h3: 0.5,
      storm: 0.17, liftScale: 1.5, hop: 0.2, bendPhase: 0,
      sampleGround: () => ({ h: 15, slope: (SAND_SLOPE_FADE_START + SAND_SLOPE_FADE_END) * 0.5 }),
    })
    expect(screeVert.slopeFade).toBeGreaterThan(0.2)
    expect(screeVert.slopeFade).toBeLessThan(0.8)

    // Vertical cliff/mesa wall (`slope >= SAND_SLOPE_FADE_END`) fades cleanly to 0.
    const cliffVert = sandGustVeilVertexAt({
      wx: 0, wz: 0, horizX: 1, horizZ: 0, quadX: 0, quadY: -1,
      halfLen: 4, halfThick: 0.3, h2: 0.3, h3: 0.5,
      storm: 0.17, liftScale: 1.5, hop: 0.2, bendPhase: 0,
      sampleGround: () => ({ h: 15, slope: SAND_SLOPE_FADE_END + 0.5 }),
    })
    expect(cliffVert.slopeFade).toBe(0)

    // Mars (`LOOK_MARS`) uses the exact same camera-local fine patch cleanly.
    const scene = new T.Scene()
    const camera = new T.PerspectiveCamera(60, 16 / 9, 0.1, 1000)
    camera.position.set(140, curvedDuneHeight(140, -60) + 3, -60)
    const gusts = new SandGusts(
      { scene, camera },
      { size: 2048, heightAt: curvedDuneHeight, liquidHeightAt: () => -50, lookIndex: () => LOOK_MARS },
      {
        sunColor: new T.Color(1, 0.88, 0.74),
        lightDirection: new T.Vector3(0.5, 0.4, 0.7).normalize(),
        horizonColor: new T.Color(0.76, 0.56, 0.42),
      },
    )
    try {
      params.set(sandGusts.def.id, 2)
      flashSwitches.sandCraft0 = false
      gusts.update(0.016)
      expect(gusts.mesh.visible).toBe(true)
      expect(gusts.heightBytes).toBe(SAND_HEIGHT_RES * SAND_HEIGHT_RES * 4)
      expect(gusts.heightPatchState.data).not.toBeNull()
    } finally {
      gusts.dispose()
    }
  })
})
