import { Quaternion } from 'three/webgpu'
import { beforeAll, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { zorbGroundExposure } from '../../shared/previewParams'
import { initPhysics } from '../../src/core/physics'
import { exposureOf, windAcceleration } from '../../src/world/weather/drag'
import { ride } from '../vehicles2/zorbBounceProbe'

beforeAll(initPhysics)
it('rolls into a summit gust under forward input', () => {
  const original = zorbGroundExposure.value
  params.set(zorbGroundExposure.def.id, zorbGroundExposure.def.betaDefault!)
  const r = ride()
  try {
    r.v.zorbView = new Quaternion()
    r.v.input.y = 1
    const start = r.v.body.translation().z
    for (let i = 0; i < 100; i++) {
      windAcceleration({ x: 0, y: 0, z: 30 }, r.v.body.linvel(), exposureOf(r.v), r.v.body.mass(), 1, r.v.wind)
      r.step()
    }
    expect(r.v.body.translation().z).toBeLessThan(start)
  } finally {
    params.set(zorbGroundExposure.def.id, original)
    r.done()
  }
})
