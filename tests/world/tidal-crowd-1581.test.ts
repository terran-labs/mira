import { expect, test } from 'vitest'
import { Matrix4, Vector3 } from 'three/webgpu'
import { faunaRange } from '../../shared/faunaParams'
import { presetCell } from '../../src/core/quality'
import { drain } from '../../src/core/sliced'
import { roles } from '../../src/audio/geckoJam'
import { club } from '../../src/world/terrain/caves/tidalClub'
import { fanCount } from '../../src/world/terrain/mireFlora/geckoCompany'
import { clubCast, raveSkin } from '../../src/world/terrain/mireFlora/tidalCrowd'
import { tidalSeats } from '../../src/world/terrain/mireFlora/tidalSeats'
import { validateShaderMesh } from '../lib/shaderScope'

test('both casts stay on stone, including climbers at full extension and children on shoulders',()=>{
  const seats=tidalSeats([],-club.top)
  const previous=faunaRange.value, skin=raveSkin(), matrix=new Matrix4(), p=new Vector3()
  let high=0
  try {
    for(const mobile of [false,true]) {
      faunaRange.value=Number(presetCell('fauna.range',mobile?2:3,mobile?'mobile':'desktop'))
      const {bodies,gems,update}=drain(clubCast(true,mobile,[],-club.top,skin))
      try {
        for(const m of [bodies,gems]) expect(validateShaderMesh(m)).toEqual([])
        for(const beat of [0,.25,.5,.875,15.99,16,1023.8]) {
          update(beat,[],matrix.identity())
          const pos=bodies.geometry.attributes.position
          let lowest=Infinity
          for(let i=0;i<bodies.count;i++) {
            bodies.getMatrixAt(i,matrix)
            expect(matrix.elements.every(Number.isFinite)).toBe(true)
            for(let j=0;j<pos.count;j++) {
              p.fromBufferAttribute(pos,j).applyMatrix4(matrix)
              const r=Math.hypot(p.x,p.z)
              if (r>club.island && r<club.bank) lowest=Math.min(lowest,p.y+club.top)
            }
          }
          // Even the hanging tails allow a full cab underneath.
          expect(lowest).toBeGreaterThan(3.15)
          const shown=seats.slice(0,bodies.count)
          expect(shown.some(s=>s.parent>=0)).toBe(true)
          expect(shown.some(s=>s.climb)).toBe(true)
        }
        const total=bodies.count+roles.length+fanCount(mobile)
        if (mobile) expect(total).toBeLessThan(high)
        else { high=total; expect(total).toBeGreaterThanOrEqual(60) }
      } finally {
        for(const m of [bodies,gems]) { m.dispose(); m.geometry.dispose() }
      }
    }
  } finally {
    skin.material.dispose()
    faunaRange.value=previous
  }
})
