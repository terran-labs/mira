import * as T from 'three/webgpu'
import { expect, it } from 'vitest'
import { params } from '../../shared/params'
import { qualityLevel, qualityProfile } from '../../src/core/quality'
import { AlienSkyMesh } from '../../src/world/sky/AlienSkyMesh'
import { setBodyDisc } from '../../src/world/sky/bodyDisc'
import { surfaceSky } from '../../src/world/sky/ephemeris'
import { skyTexturedPlanets } from '../../src/world/sky/skyPlanetAtlas'
import { buildStages, wgslSyntaxErrors } from '../lib/shaderScope'

it('keeps Alpine at its orbital size and resolves its surface even without a phone atlas', () => {
  const saved = params.snapshot('all')
  const parent = surfaceSky('moon', 1798697098, 20.78, 23, 30, [0, 0, 0], -1.44).find(b => b.parent)!
  expect(parent.id).toMatch(/^alpine(?:~|$)/)
  try {
    for (const mobile of [true, false]) {
      params.set(qualityProfile.def.id, mobile ? 1 : 2)
      params.set(qualityLevel.def.id, mobile ? 2 : 4)
      params.set(skyTexturedPlanets.def.id, 1)
      const sky = new AlienSkyMesh()
      try {
        const slot = sky.bodies[0]
        setBodyDisc(slot, parent)
        sky.syncCelestialMeta(0, parent.id, parent.spin ?? 0, { remaining: 1 })
        expect(slot.disk.value.w).toBeCloseTo(Math.sin(parent.radius), 7)
        expect(slot.meta.value.y).toBe(mobile ? -1 : 0)
        expect(slot.meta.value.x).toBe(parent.spin)
        // An atlas-only implementation leaves the mobile disc featureless.
        for (const features of [[], ['shader-f16']]) {
          const { fragment } = buildStages(sky, T.WGSLNodeBuilder, [], features)
          expect(wgslSyntaxErrors(fragment, 'fragment')).toEqual([])
          expect(fragment.includes('skyPlanetDetail')).toBe(true)
        }
      } finally {
        sky.geometry.dispose()
        ;(sky.material as T.Material).dispose()
      }
    }
  } finally { params.applySnapshot(saved) }
})
