/**
 * The level the who-is-talking marks read (#852) is 0 whenever the player cannot hear speech.
 * The bug this catches: the player mutes the game, or drags master volume to zero, while someone
 * talks; the audio clock suspends, the analyser keeps returning its last loud block, and the
 * ring, rim and dot stay lit for a voice nobody can hear.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PerspectiveCamera, Vector3 } from 'three/webgpu'
import { params, voiceRange } from '../../shared/params'
import { voiceReach } from '../../shared/voice'
import { GameAudio } from '../../src/audio'
import { masterVolume, muted } from '../../src/audio/params'
import { ChaseCamera } from '../../src/core/ChaseCamera'
import type { Game } from '../../src/core/Game'
import { linkCameraHold } from '../../src/core/linkCamera'
import type { Terrain } from '../../src/world/Terrain'

const param = () => ({ value: 0, setTargetAtTime() {}, setValueAtTime() {}, cancelScheduledValues() {} })
const node = (extra: object = {}) => ({ connect() {}, disconnect() {}, ...extra })

/** attachSpeech on a bare GameAudio with a running context whose analyser always reads loud speech. */
function speech() {
  vi.stubGlobal('Audio', class { muted = false; srcObject: unknown = null; play() { return Promise.resolve() } pause() {} })
  const panner = { ...node(), panningModel: 'equalpower', rolloffFactor: 1, positionX: param(), positionY: param(), positionZ: param() }
  const context = {
    currentTime: 1,
    state: 'running' as AudioContextState,
    createMediaStreamSource: () => node(),
    createGain: () => node({ gain: param() }),
    createPanner: () => panner,
    createAnalyser: () => node({ fftSize: 256, getFloatTimeDomainData(out: Float32Array) { out.fill(0.5) } }),
  }
  const camera = new PerspectiveCamera()
  const audio = Object.assign(Object.create(GameAudio.prototype), { context, speechBus: node(), speechCount: 0, camera, position: camera.position }) as GameAudio
  const attached = audio.attachSpeech({} as MediaStream)!
  attached.position(undefined, 'global') // an Everyone speaker: audible wherever they are
  return { audio, camera, context, attached, panner }
}

afterEach(() => {
  params.set(muted.def.id, false)
  params.set(masterVolume.def.id, masterVolume.def.default)
  vi.unstubAllGlobals()
})

describe('the speech level behind the talking marks', () => {
  it('keeps Nearby at the vehicle while an animal link travels and eases back (#1434)', () => {
    const { audio, camera, attached, panner } = speech()
    const range = voiceRange.value, size = 8 * range
    const vehicle = new Vector3(-size / 2 + 1, 2, 0)
    const terrain = { size, heightAt: () => 0 } as unknown as Terrain
    const chase = new ChaseCamera({ camera } as Game, terrain)
    const hold = linkCameraHold(chase, () => size)
    camera.position.copy(vehicle)
    Object.assign(audio, { terrain, local: { object: { position: vehicle } } })
    const reach = () => voiceReach(range, audio.listenerReach)
    const pose = { x: vehicle.x, y: 2, z: -4, yaw: 0, pitch: 0, near: .1 }
    const animal = { x: vehicle.x, y: 2, z: -8 }
    try {
      hold.take({ heading: 0, pose, animal }, 0)
      hold.step(1 / 60, 1, vehicle.x, vehicle.z, false, animal)
      chase.update(1 / 60)
      hold.step(1 / 60, 1, vehicle.x, vehicle.z, false, { ...animal, x: animal.x + 2 * range })
      chase.update(1 / 60)
      expect(camera.position.distanceTo(vehicle)).toBeGreaterThan(range)
      expect.soft(reach()).toBe(range)
      attached.position(camera.position)
      expect.soft(attached.presence()).toBe(0)
      expect.soft(attached.level()).toBe(0)
      // A neighbour across the wrap seam is still just left of the driver.
      attached.position({ x: size / 2 - 1, y: 2, z: 0 })
      expect.soft(attached.level()).toBeGreaterThan(0)
      expect.soft(panner.positionX.value - camera.position.x).toBeCloseTo(-2)
      attached.position(undefined, 'global')
      expect(attached.presence()).toBe(1)

      hold.step(1 / 60, 1, vehicle.x, vehicle.z, true)
      chase.update(1 / 60)
      expect.soft(reach()).toBe(range)
      for (let i = 0; i < 20; i++) chase.update(.25)
      expect(reach()).toBe(range)
      // An ordinary distant camera (Stationary or photo) still listens at its own position.
      camera.position.x = vehicle.x + 2 * range
      expect(reach()).toBeGreaterThan(range)
      attached.position(camera.position)
      expect(attached.presence()).toBe(1)
      attached.position(vehicle)
      expect(attached.presence()).toBe(0)
    } finally {
      chase.dispose()
    }
  })

  it('reads speech the player can hear', () => {
    expect(speech().attached.level()).toBeGreaterThan(0)
  })

  it('is 0 while the game is muted', () => {
    const { attached } = speech()
    params.set(muted.def.id, true)
    expect(attached.level()).toBe(0)
    params.set(muted.def.id, false)
    expect(attached.level()).toBeGreaterThan(0)
  })

  it('is 0 with master volume at zero', () => {
    const { attached } = speech()
    params.set(masterVolume.def.id, 0)
    expect(attached.level()).toBe(0)
  })

  it('is 0 while the audio clock is not running', () => {
    const { context, attached } = speech()
    context.state = 'suspended'
    expect(attached.level()).toBe(0)
  })
})
