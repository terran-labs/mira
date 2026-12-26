import * as T from 'three/webgpu'
import { afterEach, expect, it } from 'vitest'
import { loop, mouth, pulse, roles, score, step } from '../../src/audio/geckoJam'
import { placeFinds, searchFinds } from '../../src/world/guide/worldIndex'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { createGrove } from '../../src/world/terrain/mireFlora/grove'
import { performanceAt } from '../../src/world/terrain/mireFlora/geckos'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { sharedTerrain } from './sharedTerrain'
import { validateShaderMesh } from '../lib/shaderScope'

function terrain(id: 'swamp' | 'alpine' | 'ice') {
  applyPlanet(id, 1)
  snapSeaLevel()
  return new HeightSampler(sharedTerrain(1, currentTerrainSettings()))
}
afterEach(() => { applyPlanet('volcanic', 1); snapSeaLevel() })

it.each(['alpine', 'ice'] as const)('does not create geckos or moss materials on %s', id => {
  const scene = new T.Scene()
  expect(createGrove(scene, terrain(id), () => 0, [])).toBeNull()
  expect(scene.children).toHaveLength(0)
})

it('anchors climbers to actual plants and cave rock and makes every band searchable', () => {
  const scene = new T.Scene(), sampler = terrain('swamp')
  const grove = createGrove(scene, sampler, () => 0, [])!
  const { climbs, sites, stages } = grove.geckos
  expect(climbs.some(c => c.host)).toBe(true)
  for (const c of climbs) {
    if (c.host) expect(c.host.tiers[0].mesh.geometry.userData.perches).toContain(c.perch)
    else expect(sites.some(s => s.wall === c.perch)).toBe(true)
  }
  expect(sites.some(s => s.kind === 'cave' && s.wall)).toBe(true)
  expect(sites.some(s => s.kind === 'reef')).toBe(true)
  const size = sampler.data.size
  const finds = placeFinds({ size, heightAt: (x, z) => sampler.heightAt(x, z), geckoRaves: sites })
  for (const { site, players } of stages) {
    expect(players.map(p => p.role)).toEqual(roles)
    expect(site.ground(site.x, site.z)).toBe(site.y)
    for (const query of ['Geckos', 'Gecko Rave']) {
      const result = searchFinds(finds, query, site, size)
      expect(result[0]).toMatchObject({ x: site.x, y: site.y, z: site.z })
    }
    grove.update(1 / 60, site, 1)
    const mesh = scene.getObjectByName('Mire geckos and luminous moss') as T.InstancedMesh
    expect(mesh.count).toBeGreaterThan(0)
    expect(mesh.count).toBeLessThanOrEqual(mesh.instanceMatrix.count)
  }
  expect(validateShaderMesh(scene.getObjectByName('Mire geckos and luminous moss') as T.Mesh)).toEqual([])
  grove.dispose()
  expect(scene.children).toHaveLength(0)
})

it('inflates each mouth on its note and keeps the moss and dancers on the downbeat across the loop', () => {
  for (const hit of score) {
    const beat = pulse(hit.at + loop, true)
    expect(beat[hit.role]).toBeGreaterThan(0)
    expect(performanceAt(beat, hit.role, 0).throat).toBeGreaterThan(1)
  }
  const kick = performanceAt(pulse(loop, false), 'bass', 0)
  const rest = performanceAt(pulse(loop + 2 * step, false), 'bass', 0)
  expect(kick.glow).toBeGreaterThan(rest.glow)
  expect(kick.hop).toBeGreaterThan(rest.hop)
  expect(kick.throat).toBeGreaterThan(rest.throat)
  const fill = score.find(h => h.fill)!
  expect(pulse(fill.at, true)[fill.role]).toBeGreaterThan(pulse(fill.at, false)[fill.role])
})

it('generates deterministic, distinct stereo sounds for all four mouths', () => {
  const energies = new Set<number>()
  for (const role of roles.slice(0, 4)) {
    const hit = score.find(h => h.role === role)!
    const [left, right] = mouth(hit)
    const [mouthCopy] = mouth(hit)
    expect(left.every((s, i) => s === mouthCopy[i])).toBe(true)
    const energy = left.reduce((sum, v) => sum + v * v, 0)
    expect(energy).toBeGreaterThan(0)
    expect(left.some((v, i) => v !== right[i])).toBe(true)
    energies.add(energy)
  }
  expect(energies.size).toBe(4)
})
