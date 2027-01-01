/**
 * The bug this catches (#1026): on a frozen sea nothing cast a shadow, vehicle or animal, because the
 * sea's rings never asked for the sun's shadows. Ice must take them; open water must not.
 */
import { afterEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { applyPlanet } from '../../src/world/planets'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { seaFrozen } from '../../src/world/terrain/seaIce'
import { Volcanics } from '../../src/world/terrain/volcanics'

afterEach(() => { applyPlanet('badlands') })

describe('shadows on the sea', () => {
  it.each([['ice', true], ['archipelago', false]] as const)('on %s every part of the sea receives shadows: %s', (planet, frozen) => {
    applyPlanet(planet)
    expect(seaFrozen()).toBe(frozen)
    const volcanics = new Volcanics(new THREE.Scene(), new HeightSampler(generateTerrain(42, currentTerrainSettings())))
    const sea = volcanics as unknown as { clip: { group: THREE.Group } | null; apron: THREE.Mesh | null }
    try {
      const parts = [...sea.clip!.group.children, sea.apron!] as THREE.Mesh[]
      expect(parts.length).toBeGreaterThan(2)
      for (const part of parts) expect(part.receiveShadow, part.name || 'apron').toBe(frozen)
    } finally { volcanics.dispose() }
  })
})
