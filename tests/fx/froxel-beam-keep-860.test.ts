import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { postBeamSum, postFroxelBeamKeep } from '../../src/fx/post/params'
import { froxelBeamKeep, froxelLampsActive, setFroxelBeamShare, setFroxelLampsActive, setFroxelVolumeEnabled } from '../../src/fx/post/froxelLamps'
import { createConeBatch, createConeHaze, setConeHandoff, writeVehicleCones } from '../../src/vehicles/effects/cones'
import { lampPoseFor } from '../../src/vehicles/effects/lamps'

// A headlight beam seen from the side keeps part of its cone where the fog volume draws it too (#860).
// What a player would see if these broke: a beam drawn twice over at 0, the oncoming glare of
// #673 back, or a beam in clear air that blinks out as the volume finishes fading in.
const RANGE = 12
const mesh = createConeBatch(createConeHaze())
afterAll(() => { mesh.geometry.dispose(); (mesh.material as THREE.Material).dispose() })

/** The light of one buggy cone 6 m long for an eye at `degrees` off its beam, with the volume's part at `share`. */
function coneLight(degrees: number, share: number, keep: number, depth = 0): number {
  const lamp = new THREE.Object3D()
  lamp.updateMatrixWorld(true)
  const write = (eye: THREE.Vector3) => {
    writeVehicleCones(mesh, 0, lamp, [lamp, lamp], new THREE.Color(1, 1, 1), 1, new THREE.Matrix4(), eye, lampPoseFor('buggy'), [6], [0, 0], [depth])
    return new THREE.Matrix4().fromArray(mesh.instanceMatrix.array, 0)
  }
  setConeHandoff(0)
  const beam = new THREE.Vector3().setFromMatrixColumn(write(new THREE.Vector3(0, 50, 0)), 2).normalize().negate()
  const a = degrees * Math.PI / 180
  setConeHandoff(share, keep)
  write(beam.multiplyScalar(Math.cos(a) * RANGE).add(new THREE.Vector3(Math.sin(a) * RANGE, 0, 0)))
  return (mesh.geometry.getAttribute('coneColour') as THREE.InstancedBufferAttribute).getX(0)
}

// A part of the cone is kept only where the volume draws the beams itself: a summed beam is whole from the side.
const setting = postFroxelBeamKeep.value, summed = postBeamSum.value
beforeEach(() => { postFroxelBeamKeep.value = 0; postBeamSum.value = 0 })
afterEach(() => { postFroxelBeamKeep.value = setting; postBeamSum.value = summed; setConeHandoff(0); setFroxelBeamShare(1); setFroxelLampsActive(false); setFroxelVolumeEnabled(false) })

describe('a beam seen from the side keeps part of its cone (#860)', () => {
  it('keeps none at 0, so the volume has the whole beam', () => {
    for (const degrees of [0, 45, 90, 180]) {
      expect(coneLight(degrees, 1, 0)).toBe(0)
      expect(coneLight(degrees, 0.25, 0)).toBeCloseTo(0.75 * coneLight(degrees, 0, 0), 5)
    }
  })

  it('keeps the setting from the side and next to nothing head on or from behind', () => {
    const whole = coneLight(90, 0, 0)
    expect(whole).toBeGreaterThan(0)
    expect(coneLight(90, 1, 0.5)).toBeCloseTo(0.5 * whole, 5)
    for (const degrees of [0, 180]) expect(coneLight(degrees, 1, 1)).toBeLessThan(0.01 * whole)
  })

  it('never draws more than a whole cone, and moves smoothly as the volume fades', () => {
    for (const degrees of [0, 30, 60, 90, 135, 180]) for (const keep of [0, 0.5, 1]) {
      let last = coneLight(degrees, 0, keep)
      expect(last).toBeLessThanOrEqual(1)
      for (const share of [0.25, 0.5, 0.75, 0.999, 1]) {
        const now = coneLight(degrees, share, keep)
        expect(Number.isFinite(now)).toBe(true)
        expect(now).toBeGreaterThanOrEqual(0)
        expect(now).toBeLessThanOrEqual(last + 1e-6)
        last = now
      }
    }
  })

  it('leaves the cone of a lamp deep under water whole, whatever the setting', () => {
    expect(coneLight(90, 1, 0.5, 3)).toBeCloseTo(coneLight(90, 1, 0, 3), 6)
  })

  it('goes on drawing cones in clear air while a part is kept, and only then', () => {
    const skipsClearAir = () => { froxelLampsActive.update(new THREE.NodeFrame()); return froxelLampsActive.value === 1 }
    setFroxelVolumeEnabled(true)
    setFroxelLampsActive(true)
    expect(skipsClearAir()).toBe(true)
    postFroxelBeamKeep.value = 0.5
    expect(skipsClearAir()).toBe(false)
  })

  it('reads any setting as 0 to 1', () => {
    for (const [value, kept] of [[-1, 0], [Number.NaN, 0], [0.5, 0.5], [7, 1]] as const) {
      postFroxelBeamKeep.value = value
      expect(froxelBeamKeep()).toBe(kept)
    }
  })
})
