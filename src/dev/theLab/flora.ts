import * as THREE from 'three/webgpu'
import { params } from '../../../shared/params'
import { RECIPE_IDS } from '../../../shared/recipes'
import { createWorld, initPhysics } from '../../core/physics'
import { seaLevel } from '../../world/seaLevel'
import { SPECIES } from '../../world/terrain/forest'
import { generateTerrain } from '../../world/terrain/generate'
import { HeightSampler } from '../../world/terrain/sampler'
import { SeabedLife } from '../../world/terrain/SeabedLife'
import { defaultTerrainSettings } from '../../world/terrain/settings'
import { Trees } from '../../world/terrain/trees'
import type { Exhibit, Model } from './types'

function forestExhibit(id: string, label: string, species: number): Exhibit {
  return {
    id, label, category: 'Vegetation',
    async build(look) {
      await initPhysics()
      const terrain = specimenTerrain(look)
      terrain.trees = new Float32Array([0, 0, 0, 1, species])
      const scene = new THREE.Scene()
      const world = createWorld(0)
      const trees = new Trees(scene, new HeightSampler(terrain), new THREE.PerspectiveCamera(), world)
      const object = scene.getObjectByName('trees')!
      const mesh = object.children[0] as THREE.InstancedMesh
      mesh.computeBoundingBox()
      mesh.computeBoundingSphere()
      return {
        object,
        dispose() {
          object.removeFromParent()
          trees.dispose()
          world.free()
        },
      }
    },
  }
}

type SeabedPlant = 'grass' | 'kelp' | 'seaweed' | 'lanterns' | 'fish'

function specimenTerrain(look: number) {
  return generateTerrain(219, { ...defaultTerrainSettings(), look, dry: 0 }, {
    size: 352, resolution: 2, passes: [],
  })
}

function seabedSpecimen(kind: SeabedPlant, look: number): Model {
  // A level shelf below the current sea gives every palette the same growing conditions.
  const bed = specimenTerrain(look)
  bed.heights.fill(seaLevel() - 12)
  const scene = new THREE.Scene()
  const overrides = { 'world.seaKind': 1, 'world.seaFrozen': false, 'water.seabedLife': 1 }
  const restore = Object.fromEntries(Object.keys(overrides).map(id => [id, params.get(id)?.value]))
  let life: SeabedLife
  try {
    params.applySnapshot(overrides)
    life = new SeabedLife(scene, new HeightSampler(bed))
  } finally {
    params.applySnapshot(restore)
  }
  const object = scene.getObjectByName('seabed-life')!
  const mesh = object.getObjectByName(`seabed-${kind}`) as THREE.Mesh | undefined
  if (!mesh || !(mesh.geometry instanceof THREE.InstancedBufferGeometry)) {
    life.dispose()
    throw new Error(`No ${kind} grew in The Forge`)
  }
  // Keep one instance from the production patch and move its shader origin to the stage.
  const geometry = mesh.geometry
  for (const child of [...object.children]) {
    if (child !== mesh) child.removeFromParent()
  }
  geometry.instanceCount = 1
  if (kind === 'fish') {
    const centre = geometry.getAttribute('shoalCenter')
    const orbit = geometry.getAttribute('fishOrbit')
    geometry.instanceCount = Math.min(12, centre.count)
    for (let i=0; i<geometry.instanceCount; i++) {
      centre.setXYZ(i,0,i%3*.3,0)
      orbit.setX(i,3+i%4*.45)
    }
    mesh.frustumCulled = false
    return { object, radius:6, dispose() { object.removeFromParent(); life.dispose() } }
  }
  const grass = kind === 'grass'
  const origin = geometry.getAttribute(grass ? 'grassOrigin' : 'floraOrigin')
  origin.setXYZ(0, 0, 0, 0)
  origin.needsUpdate = true
  geometry.computeBoundingBox()
  const bounds = geometry.boundingBox!
  const height = origin.getW(0)
  const width = grass ? height : geometry.getAttribute('floraSpin').getZ(0)
  const span = Math.hypot(
    Math.max(Math.abs(bounds.min.x), bounds.max.x),
    Math.max(Math.abs(bounds.min.z), bounds.max.z),
  ) * width + 0.25 * height + 0.4 * width
  // Bounds include shader-side scaling, yaw and sway for the Lab's camera fit.
  bounds.min.set(-span, bounds.min.y * height - 0.16 * height, -span)
  bounds.max.set(span, bounds.max.y * height, span)
  geometry.boundingSphere = bounds.getBoundingSphere(new THREE.Sphere())
  return {
    object,
    dispose() {
      object.removeFromParent()
      life.dispose()
    },
  }
}

function seabedExhibit(id: string, label: string, kind: SeabedPlant): Exhibit {
  return {
    id, label, category: 'Vegetation',
    parameters: ['water.kelpGlow', 'water.bioPulse', 'water.nightGlow'],
    // The renderer's TSL clock drives the production swaying and glow.
    build: look => seabedSpecimen(kind, look),
  }
}

export const exhibits: Exhibit[] = [
  forestExhibit('conifer', 'Conifer', SPECIES.conifer),
  forestExhibit('broadleaf', 'Broadleaf', SPECIES.broadleaf),
  forestExhibit('bush', 'Bush', SPECIES.bush),
  forestExhibit('cactus', 'Cactus', SPECIES.cactus),
  forestExhibit('palm', 'Palm', SPECIES.palm),
  forestExhibit('snag', 'Snag', SPECIES.snag),
  forestExhibit('forest-crystal', 'Forest crystal', SPECIES.crystal),
  seabedExhibit('seagrass', 'Seagrass', 'grass'),
  seabedExhibit('kelp', 'Kelp', 'kelp'),
  seabedExhibit('seaweed', 'Seaweed', 'seaweed'),
  seabedExhibit('lantern-plume', 'Lantern plume', 'lanterns'),
  // They live in no sea of lava or ice (biomeCanon.ts), so they are shown in the one they are named for.
  { id:'fish-school',label:'Reef fish school',category:'NPCs',single:true,build:()=>seabedSpecimen('fish',RECIPE_IDS.indexOf('archipelago')) },
]
