import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { postFroxelBeamKeep } from '../../src/fx/post/params'
import { froxelBeamShare, froxelLampsActive, setFroxelBeamShare, setFroxelLampsActive, setFroxelVolumeEnabled } from '../../src/fx/post/froxelLamps'

// Headlight beams cross between the cones and the fog volume as the volume fades (#954). What a player
// would see if these broke: no beam at all in clear air for the length of a fade, or a beam drawn twice.
const frame = new THREE.NodeFrame()
const conesSkipClearAir = () => { froxelLampsActive.update(frame); return froxelLampsActive.value === 1 }

// Read with no cone kept beside the volume (post.froxelBeamKeep, #860), whatever its default.
const kept = postFroxelBeamKeep.value
beforeEach(() => { postFroxelBeamKeep.value = 0 })
afterEach(() => { postFroxelBeamKeep.value = kept; setFroxelBeamShare(1); setFroxelLampsActive(false); setFroxelVolumeEnabled(false) })

describe('the volume and the cones share a headlight beam (#954)', () => {
  it('gives the volume the whole beam when no fade is under way', () => {
    setFroxelVolumeEnabled(true)
    setFroxelLampsActive(true)
    expect(froxelBeamShare()).toBe(1)
    expect(conesSkipClearAir()).toBe(true)
  })

  it('keeps the cones drawing in clear air until the volume has the whole beam', () => {
    setFroxelVolumeEnabled(true)
    setFroxelLampsActive(true)
    for (const share of [0, 0.25, 0.75]) {
      setFroxelBeamShare(share)
      expect(froxelBeamShare()).toBe(share)
      expect(conesSkipClearAir()).toBe(false)
    }
    setFroxelBeamShare(1)
    expect(froxelBeamShare()).toBe(1)
    expect(conesSkipClearAir()).toBe(true)
  })

  it('leaves the cones the whole beam when there is no volume, whatever share was last set', () => {
    setFroxelBeamShare(1)
    setFroxelVolumeEnabled(false)
    expect(froxelBeamShare()).toBe(0)
  })

  it('stays between 0 and 1 for any input', () => {
    setFroxelVolumeEnabled(true)
    for (const bad of [NaN, Infinity, 4]) { setFroxelBeamShare(bad); expect(froxelBeamShare()).toBe(1) }
    setFroxelBeamShare(-3)
    expect(froxelBeamShare()).toBe(0)
  })
})
