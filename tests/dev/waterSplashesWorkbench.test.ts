/**
 * Interactive Water Splashes Forge Workbench tests (`?forge=water-splashes`, #520).
 *
 * Verifies:
 *  - `?forge=water-splashes` (and alias `?forge=splashes`) routes cleanly through `forgeRoute`
 *    into the Effects section with validated `look`, `trigger`, `pulse`, `cycle`, `slow`, and `biome`;
 *  - `water-splashes` registers cleanly in the Lab catalog under `FX` (without hijacking default Effects);
 *  - `WaterSplashController` switches `water.splashLook` 1 / 2 / 3 live, fires real Omega 20 m/s
 *    entry, Buggy 14 m/s entry, and Upward Breach (Leading + Trailing #539) bursts with finite
 *    droplets/foam, supports Auto-Pulse Loop, Look Cycling, and Slow-Mo (`0.35x` / `1.0x`);
 *  - Spray meshes register with `WATER_RENDER_ORDER` (`trackedAcrossWater`), use zero `DynamicDrawUsage`,
 *    and pass `#504` WGSL + GLSL shader compilation with zero reserved-keyword or scope errors.
 */
import * as THREE from 'three/webgpu'
import { describe, expect, it } from 'vitest'
import { forgeRoute } from '../../src/dev/theLab/forgeRoute'
import { exhibits } from '../../src/dev/theLab/catalog'
import {
  AUTO_PULSE_INTERVAL_S,
  SLOW_MO_SCALE,
  SPLASH_LOOK_OPTIONS,
  WaterSplashController,
} from '../../src/dev/theLab/waterSplashesController'
import { Ripples } from '../../src/world/water/ripples'
import { waterSplashLook } from '../../src/world/water/spray'
import { trackedAcrossWater } from '../../src/world/water/acrossSurface'
import { WATER_RENDER_ORDER } from '../../src/world/terrain/volcanics'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'

describe('Forge Water Splashes workbench (?forge=water-splashes, #520)', () => {
  it('routes ?forge=water-splashes and ?forge=splashes cleanly with validated controls', () => {
    expect(Object.fromEntries(forgeRoute(new URLSearchParams('forge=water-splashes')))).toEqual({
      section: 'effects',
      item: 'water-splashes',
    })
    expect(
      Object.fromEntries(
        forgeRoute(new URLSearchParams('forge=water-splashes&look=3&trigger=upward-breach&pulse=1&cycle=1&slow=1&biome=mire&evil=drop')),
      ),
    ).toEqual({
      section: 'effects',
      item: 'water-splashes',
      look: '3',
      trigger: 'upward-breach',
      pulse: '1',
      cycle: '1',
      slow: '1',
      biome: 'swamp',
    })
    expect(
      Object.fromEntries(forgeRoute(new URLSearchParams('forge=splashes&look=99&trigger=bogus&slow=2'))),
    ).toEqual({
      section: 'effects',
      item: 'water-splashes',
    })
  })

  it('registers water-splashes in the Lab FX catalog without hijacking the default Effects exhibit', () => {
    const fx = exhibits.filter(e => e.category === 'FX')
    expect(fx.some(e => e.id === 'water-splashes')).toBe(true)
    expect(fx[0].id).not.toBe('water-splashes')
    expect(SPLASH_LOOK_OPTIONS.map(o => o.id)).toEqual([1, 2, 3])
  })

  it('switches water.splashLook 1/2/3, triggers Omega/Buggy/Breach bursts, and supports Auto-Pulse + Slow-Mo', () => {
    const scene = new THREE.Scene()
    const ripples = new Ripples()
    const seenLooks: number[] = []
    const ctrl = new WaterSplashController(scene, ripples, {
      initialLook: 1,
      autoPulse: true,
      cycleLooks: true,
      slowMo: false,
      onLookChange: look => seenLooks.push(look),
    })

    try {
      expect(waterSplashLook.value).toBe(1)

      // 1. Live Look switching across 1 -> 2 -> 3
      ctrl.setLook(2)
      expect(waterSplashLook.value).toBe(2)
      ctrl.setLook(3)
      expect(waterSplashLook.value).toBe(3)
      ctrl.setLook(1)
      expect(waterSplashLook.value).toBe(1)

      // 2. Omega 20 m/s entry burst
      ctrl.trigger('omega-entry')
      ctrl.step(0.016)
      const sim = ctrl.spray.state!
      expect(sim.entries).toBeGreaterThanOrEqual(1)
      expect(sim.dropletCount).toBeGreaterThan(20)

      // 3. Buggy 14 m/s entry burst
      const entriesAfterOmega = sim.entries
      ctrl.trigger('buggy-entry')
      ctrl.step(0.016)
      expect(sim.entries).toBeGreaterThan(entriesAfterOmega)

      // 4. Upward Breach (Leading + Trailing #539)
      ctrl.trigger('upward-breach')
      for (let i = 0; i < 60; i++) ctrl.step(0.016)
      expect(sim.leadingBreaches).toBeGreaterThanOrEqual(1)
      expect(sim.trailingBreaches).toBeGreaterThanOrEqual(1)

      // 5. Slow-Mo scales simulation dt cleanly
      ctrl.slowMo = true
      const slowDt = ctrl.step(0.02)
      expect(slowDt).toBeCloseTo(0.02 * SLOW_MO_SCALE, 5)
      ctrl.slowMo = false
      expect(ctrl.step(0.02)).toBeCloseTo(0.02, 5)

      // 6. Auto-Pulse + Look Cycling rotates Look cleanly over AUTO_PULSE_INTERVAL_S
      const beforeLook = ctrl.look
      const stepsNeeded = Math.ceil((AUTO_PULSE_INTERVAL_S + 0.1) / 0.05)
      for (let i = 0; i < stepsNeeded; i++) ctrl.step(0.05)
      expect(ctrl.look).not.toBe(beforeLook)
      expect(seenLooks.length).toBeGreaterThanOrEqual(4)

      // 7. Verify WATER_RENDER_ORDER registration and zero DynamicDrawUsage on Spray meshes
      const tracked = trackedAcrossWater()
      expect(ctrl.spray.meshes.length).toBe(2)
      for (const mesh of ctrl.spray.meshes) {
        expect(tracked.get(mesh)).toBe('above')
        expect(mesh.renderOrder).toBeGreaterThan(WATER_RENDER_ORDER)
        for (const attr of Object.values(mesh.geometry.attributes)) {
          if (attr instanceof THREE.BufferAttribute) {
            expect(attr.usage).not.toBe(THREE.DynamicDrawUsage)
          }
        }
        // Compile Spray shaders to both WGSL and GLSL with zero scope errors
        const wgsl = buildStages(mesh, THREE.WGSLNodeBuilder)
        expect(shaderScopeErrors(wgsl.vertex, wgsl.fragment, 'wgsl')).toEqual([])
        const glsl = buildStages(mesh, THREE.GLSLNodeBuilder)
        expect(shaderScopeErrors(glsl.vertex, glsl.fragment, 'glsl')).toEqual([])
      }
    } finally {
      ctrl.dispose()
    }
  })
})
