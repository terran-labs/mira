import * as THREE from 'three/webgpu'
import { createWorld, initPhysics } from '../../core/physics'
import { ARCH_FOOTPRINT_RADIUS, type ArchitectureKind } from '../../world/terrain/architectureLayout'
import { generateTerrain } from '../../world/terrain/generate'
import { ARCHETYPE_RADIUS } from '../../world/terrain/monumentLayout'
import { Monument } from '../../world/terrain/MonumentSystem'
import { HeightSampler } from '../../world/terrain/sampler'
import { currentTerrainSettings } from '../../world/terrain/settings'
import type { Exhibit, Model } from './types'

async function structure(kind: ArchitectureKind | 'landmark', look: number): Promise<Model> {
  await initPhysics()
  const settings = { ...currentTerrainSettings(), look }
  const seed = 1
  // Four coplanar height samples give the production builder a level floor for every biome.
  const data = generateTerrain(seed, settings, { size: 256, resolution: 2, passes: [] })
  const site = { x: 0, y: 0, z: 0, dirX: 0, dirZ: 1, scale: 1, seed }
  if (kind === 'landmark') data.monument = { ...site, kind: look, radius: ARCHETYPE_RADIUS[look] }
  else data.architectures = [{ ...site, kind, look, radius: ARCH_FOOTPRINT_RADIUS[kind] }]
  const scene = new THREE.Scene()
  const world = createWorld(0)
  try {
    const monument = new Monument(scene, world, new HeightSampler(data))
    return { object: scene, update: dt => monument.update(dt), dispose() { monument.dispose(); world.free() } }
  } catch (error) {
    world.free()
    throw error
  }
}

const names: Record<ArchitectureKind | 'landmark', string> = {
  'launch-ramp': 'Launch ramp', 'spine-ramp': 'Spine bridge', 'sky-overlook': 'Sky overlook',
  'chevron-arcade': 'Chevron arcade', 'split-kickers': 'Split kickers', landmark: 'Landmark',
}
export const exhibits: Exhibit[] = (Object.keys(names) as (keyof typeof names)[]).map(id => ({
  id, label: names[id], category: 'Structures', build: look => structure(id, look),
  parameters: id === 'landmark' ? ['world.monumentEffect', 'world.monumentVariant'] :
    ['gfx.structureDetail', 'gfx.structurePolish', 'gfx.structureInlay'],
}))
