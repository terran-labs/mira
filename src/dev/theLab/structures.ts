import * as THREE from 'three/webgpu'
import { createWorld, initPhysics } from '../../core/physics'
import { ARCH_FOOTPRINT_RADIUS, type ArchitectureKind } from '../../world/terrain/architectureLayout'
import { generateTerrain } from '../../world/terrain/generate'
import { ARCHETYPE_RADIUS } from '../../world/terrain/monumentLayout'
import { Monument } from '../../world/terrain/MonumentSystem'
import { HeightSampler } from '../../world/terrain/sampler'
import { currentTerrainSettings } from '../../world/terrain/settings'
import type { Exhibit, Model } from './types'
import { NaturalArches } from '../../world/terrain/NaturalArches'
import { MaterializationPad } from '../../world/terrain/MaterializationPad'
type Structure = ArchitectureKind | 'landmark' | 'natural-arch' | 'arrival-pad'

async function structure(kind: Structure, look: number): Promise<Model> {
  await initPhysics()
  const settings = { ...currentTerrainSettings(), look }
  const seed = 1
  // Four coplanar height samples give the production builder a level floor for every biome.
  const data = generateTerrain(seed, settings, { size: 256, resolution: 2, passes: [] })
  const site = { x: 0, y: 0, z: 0, dirX: 0, dirZ: 1, scale: 1, seed }
  if (kind === 'landmark') data.monument = { ...site, kind: look, radius: ARCHETYPE_RADIUS[look] }
  else if (kind === 'natural-arch') data.arches = [{ ...site, yaw:0, halfSpan:8, archHeight:14, pierRadius:3, crownThick:4, footLeftY:0, footRightY:0, roadSpanning:false, ice:look===4 }]
  else if (kind !== 'arrival-pad') data.architectures = [{ ...site, kind, look, radius: ARCH_FOOTPRINT_RADIUS[kind] }]
  const scene = new THREE.Scene()
  const world = createWorld(0)
  try {
    const sampler = new HeightSampler(data)
    if (kind === 'natural-arch' || kind === 'arrival-pad') {
      const structure = kind === 'natural-arch' ? new NaturalArches(scene,world,sampler) : new MaterializationPad(scene,sampler)
      return { object: scene, dispose() { structure.dispose(); world.free() } }
    }
    const monument = new Monument(scene, world, sampler)
    return { object: scene, update: dt => monument.update(dt), dispose() { monument.dispose(); world.free() } }
  } catch (error) {
    world.free()
    throw error
  }
}

const names: Record<Structure, string> = {
  'launch-ramp': 'Launch ramp', 'spine-ramp': 'Spine bridge', 'sky-overlook': 'Sky overlook',
  'chevron-arcade': 'Chevron arcade', 'split-kickers': 'Split kickers', landmark: 'Landmark',
  'natural-arch': 'Natural arch', 'arrival-pad':'Arrival pad',
}
export const exhibits: Exhibit[] = (Object.keys(names) as Structure[]).map(id => ({
  id, label: names[id], category: 'Structures', build: look => structure(id, look),
  parameters: id === 'landmark' ? ['world.monumentEffect', 'world.monumentVariant'] :
    ['gfx.structureDetail', 'gfx.structurePolish', 'gfx.structureInlay'],
}))
