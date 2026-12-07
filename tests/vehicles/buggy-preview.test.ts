import { afterEach, expect, it } from 'vitest'
import { applyChannelDefaults, params } from '../../shared/params'
import { FIXED_DT } from '../../src/core/physics'
import { buggyFollowMax, buggyFollowSmoothing } from '../../src/vehicles/buggyParams'
import { fullLock, resetParams, spawn } from './miraScenarios'

afterEach(() => {
  applyChannelDefaults('production')
  resetParams()
})

it('holds a tighter full-lock turn without rolling or swapping ends', async () => {
  // Compare the two handling profiles under identical inputs.
  params.set('buggy.steerLimit', 2)
  params.set('buggy.cornerDownforce', 0)
  params.set('buggy.slide', 3.3)
  params.set('buggy.followMax', 30)
  params.set('buggy.followSmoothing', 0)
  const shipped = await fullLock(45)
  applyChannelDefaults('beta')
  resetParams()
  const preview = await fullLock(45)
  expect(preview.radius).toBeLessThan(shipped.radius)
  expect(preview.upright).toBeGreaterThan(0)
  expect(preview.worstSlip).toBeLessThan(90)
})

it('moves the steering progressively when the buggy lands sideways', async () => {
  applyChannelDefaults('beta')
  resetParams()
  const { bed, b } = await spawn(0, 3)
  b.body.setLinvel({ x: 20, y: -3, z: -35 }, true)
  const limit = buggyFollowMax.value * Math.PI / 180
  const fraction = 1 - Math.exp(-FIXED_DT / buggyFollowSmoothing.value)
  expect(fraction).toBeLessThan(1)
  let previous = 0, largest = 0
  bed.run(2, () => {
    const change = Math.abs(b.steer[0] - previous)
    expect(change).toBeLessThanOrEqual((limit + Math.abs(previous)) * fraction + 1e-8)
    largest = Math.max(largest, change)
    previous = b.steer[0]
  })
  expect(largest).toBeGreaterThan(0)
})
