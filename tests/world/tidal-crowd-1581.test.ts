import { expect, test } from 'vitest'
import { Matrix4, Vector3 } from 'three/webgpu'
import { faunaRange } from '../../shared/faunaParams'
import { presetCell } from '../../src/core/quality'
import { drain } from '../../src/core/sliced'
import { roles } from '../../src/audio/geckoJam'
import { club, isSafeDriveLane } from '../../src/world/terrain/caves/tidalClub'
import { fanCount } from '../../src/world/terrain/mireFlora/geckoCompany'
import { clubCast, raveSkin } from '../../src/world/terrain/mireFlora/tidalCrowd'
import { tidalSeats } from '../../src/world/terrain/mireFlora/tidalSeats'
import { validateShaderMesh } from '../lib/shaderScope'

test('roaming, conversing, dancing, and climbing casts stay finite, shader-clean, and clear of the drive lane', () => {
  const seats = tidalSeats([], -club.top)
  const previous = faunaRange.value, skin = raveSkin(), matrix = new Matrix4(), p = new Vector3()
  let high = 0
  try {
    for (const mobile of [false, true]) {
      faunaRange.value = Number(presetCell('fauna.range', mobile ? 2 : 3, mobile ? 'mobile' : 'desktop'))
      const { bodies, wardrobe, update } = drain(clubCast(true, mobile, [], -club.top, skin))
      try {
        for (const m of [bodies, ...wardrobe.meshes]) expect(validateShaderMesh(m)).toEqual([])
        for (const beat of [0, 0.25, 12.5, 24.5, 48.0, 72.5, 95.9, 1023.8]) {
          update(beat, [], matrix.identity())
          for (let i = 0; i < bodies.count; i++) {
            bodies.getMatrixAt(i, matrix)
            expect(matrix.elements.every(Number.isFinite)).toBe(true)
            p.setFromMatrixPosition(matrix)
            if (!seats[i].climb) {
              // Ground-level crowd geckos stay outside the unobstructed dry driving lane.
              expect(isSafeDriveLane(p.x, p.z), `seat ${i} (${seats[i].kind}) at (${p.x.toFixed(2)}, ${p.z.toFixed(2)})`).toBe(false)
            }
          }
          const shown = seats.slice(0, bodies.count)
          expect(shown.some(s => s.kind === 'roam')).toBe(true)
          expect(shown.some(s => s.kind === 'chat')).toBe(true)
          expect(shown.some(s => s.parent >= 0)).toBe(true)
          expect(shown.some(s => s.climb)).toBe(true)
        }
        const total = bodies.count + roles.length + fanCount(mobile)
        if (mobile) expect(total).toBeLessThan(high)
        else { high = total; expect(total).toBeGreaterThanOrEqual(60) }
      } finally {
        for (const m of [bodies, ...wardrobe.meshes]) { m.dispose(); m.geometry.dispose() }
      }
    }
  } finally {
    skin.material.dispose()
    faunaRange.value = previous
  }
})
