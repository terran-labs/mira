import { PerspectiveCamera, Quaternion, Vector3 } from 'three/webgpu'
import { describe, expect, it, vi } from 'vitest'
import { GameAudio } from '../../src/audio'
import {
  sampleAlpineAscentAmbience, type AlpineAscentAmbience, type AudioTerrain, type WorldAudioMix,
} from '../../src/audio/WorldAudio'
import type { LiquidBody } from '../../src/world/Terrain'
import { ALPINE_VALLEY_SEED } from '../../src/world/terrain/alpineValley'
import { defaultTerrainSettings, KIND_ALPINE } from '../../src/world/terrain/settings'

const inland: LiquidBody = { kind: 'inland', liquid: 'water', frozen: false }
const listener = { x: 0, y: 12, z: 0 }

function lakeTerrain(body: LiquidBody | null = inland): AudioTerrain {
  return {
    size: 2048,
    data: {
      size: 2048, cell: 4, seed: ALPINE_VALLEY_SEED,
      settings: { ...defaultTerrainSettings(), kind: KIND_ALPINE, alpineAscent: 1 },
    },
    heightAt: () => 8,
    normalAt: (_x, _z, out) => out.set(0, 1, 0),
    spawnPoint: () => ({ position: new Vector3(0, 12, 0), heading: 0 }),
    dispose() {},
    // A finite level alone does not imply a body. The real wet query can return null
    // at a dry sample even when liquidLevelAt returns the sea or basin level.
    liquidLevelAt: () => 10,
    liquidBodyAt: () => body,
    liquidHeightAt: () => body && !body.frozen ? 10 : -Infinity,
    liquidKindAt: () => body && !body.frozen ? body.liquid : null,
  }
}

describe('Alpine ascent ambience', () => {
  it('clears a reused sample on submersion and when entering an unrelated world', () => {
    const terrain = lakeTerrain()
    const out: AlpineAscentAmbience = { active: false, exposure: 0, shore: 0 }
    sampleAlpineAscentAmbience(terrain, listener, 0, out)
    expect(out.shore).toBeGreaterThan(0)
    sampleAlpineAscentAmbience(terrain, { ...listener, y: 9 }, 1, out)
    expect(out).toMatchObject({ active: false, exposure: 0, shore: 0 })
    sampleAlpineAscentAmbience(terrain, listener, 0, out)
    expect(out.shore).toBeGreaterThan(0)
    const other = { ...terrain, data: { ...terrain.data!, seed: ALPINE_VALLEY_SEED + 1 } }
    sampleAlpineAscentAmbience(other, listener, 0, out)
    expect(out).toMatchObject({ active: false, exposure: 0, shore: 0 })
    expect(out.data).toBe(other.data)
  })

  it('adds shoreline sound only where the wet query identifies unfrozen inland water', () => {
    const out: AlpineAscentAmbience = { active: false, exposure: 0, shore: 0 }
    const exclusions: (LiquidBody | null)[] = [
      null, { ...inland, frozen: true }, { ...inland, liquid: 'lava' }, { ...inland, kind: 'sea' },
    ]
    for (const body of exclusions) {
      sampleAlpineAscentAmbience(lakeTerrain(), listener, 0, out)
      expect(out.shore).toBeGreaterThan(0)
      sampleAlpineAscentAmbience(lakeTerrain(body), listener, 0, out)
      expect(out.shore).toBe(0)
    }
  })

  it('stops forwarding a cached lake sample between spatial updates', () => {
    const terrain = lakeTerrain()
    const sample: AlpineAscentAmbience = { active: false, exposure: 0, shore: 0 }
    sampleAlpineAscentAmbience(terrain, listener, 0, sample)
    const camera = new PerspectiveCamera()
    camera.position.set(listener.x, listener.y, listener.z)
    const updateWorld = vi.fn((_lava: number, _enabled: boolean, _mix: WorldAudioMix) => {})
    const audio = Object.assign(Object.create(GameAudio.prototype), {
      context: { currentTime: 1, listener: { setPosition() {}, setOrientation() {} } },
      enabled: true, mixedFor: true, camera, terrain,
      nextSpatial: Infinity, senseFrame: 1, lastSubmergeDepth: 0,
      position: new Vector3(), rotation: new Quaternion(), forward: new Vector3(), up: new Vector3(),
      motion: { speed: 0, throttle: 0, airborne: false },
      remote: new Map(), engine: { update() {} }, world: { update: updateWorld },
      ambience: { update() {} }, weatherWind: { update: () => 0 },
      ascentAmbience: sample,
    }) as GameAudio

    audio.update()
    const mix = updateWorld.mock.lastCall?.[2]
    expect(mix?.ascent?.shore).toBeGreaterThan(0)
    camera.position.y = 9
    audio.update()
    expect(updateWorld.mock.lastCall?.[2].ascent).toBeUndefined()

    // Resurfacing before the next spatial sample must not replay the old bank.
    camera.position.y = listener.y
    audio.update()
    expect(updateWorld.mock.lastCall?.[2].ascent).toBeUndefined()
    sampleAlpineAscentAmbience(terrain, listener, 0, sample)
    audio.update()
    expect(updateWorld.mock.lastCall?.[2].ascent?.shore).toBeGreaterThan(0)
    // Same seed/settings, new terrain data, as on a world rebuild.
    Object.assign(audio, { terrain: lakeTerrain() })
    audio.update()
    expect(updateWorld.mock.lastCall?.[2].ascent).toBeUndefined()
  })
})
