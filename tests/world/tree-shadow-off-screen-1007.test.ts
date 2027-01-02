/**
 * A plant's shadow does not depend on how, or whether, the plant is drawn (#1007).
 *
 * The bug this catches: dark patches of ground flashed on and off while driving or turning. A plant
 * left out because the camera looked past it took its shadow with it, and a plant that swapped to a
 * level that cast nothing dropped its shadow in full view.
 *
 * Every plant system that casts is planted here in its own real world, and every kind in it is held to
 * the same rules through the shared casters (plantShadows.ts).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { ALPINE_SIERRA_SETTINGS } from '../../shared/alpineSierra'
import { params } from '../../shared/params'
import { canonicalSeed } from '../../shared/publicWorldIdentity'
import { initPhysics, RAPIER } from '../../src/core/physics'
import { qualityProfile } from '../../src/core/quality'
import { shadowLight } from '../../src/world/lowSunShadow'
import { settingsForRecipe } from '../../src/world/planetMap'
import { planetById } from '../../src/world/planetRecipes'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { shadowQuality } from '../../src/world/sky/skyParams'
import { ArchipelagoFerns } from '../../src/world/terrain/ArchipelagoFerns'
import { BiomeFloraSystem } from '../../src/world/terrain/biomeFlora/BiomeFloraSystem'
import { ConiferForest } from '../../src/world/terrain/conifers/coniferForest'
import { GlacialFlora } from '../../src/world/terrain/glacialFlora/GlacialFlora'
import { PLANT_SHADOW_LAYER, PlantShadowReach, plantShadowReach, PlantShadows } from '../../src/world/terrain/plantShadows'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { shadowSlide, slidSphereInView } from '../../src/world/terrain/shadowInView'
import { Trees } from '../../src/world/terrain/trees'
import { TropicFlora } from '../../src/world/terrain/tropicFlora/TropicFlora'
import { sharedTerrain } from './sharedTerrain'

interface Inside {
  numbers: number[]
  kinds: { name: string; centerY: number; radius: number; count: number; mesh?: THREE.InstancedMesh }[]
}
interface Bed { shadows: PlantShadows; group: THREE.Object3D; size: number; step(): void; dispose(): void }

const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 4000)
const saved = { profile: qualityProfile.value, shadows: shadowQuality.value, reach: plantShadowReach.value }
let world: RAPIER.World

const groupOf = (system: object) => (system as { group: THREE.Object3D }).group
const casters = (system: object) => (system as { shadows: PlantShadows }).shadows

const sierra = planetById('alpine')!, today = settingsForRecipe({ ...sierra, values: { ...sierra.values, ...ALPINE_SIERRA_SETTINGS } })
/** Alpine as it opens today (#2177), or as a saved world from before, which draws its trees in patches. */
function alpine(seed: number, settings = today): Bed {
  const data = sharedTerrain(seed, settings)
  const trees = new Trees(new THREE.Scene(), new HeightSampler(data), camera, world)
  return { shadows: casters(trees), group: groupOf(trees), size: data.size, step: () => trees.update(), dispose: () => trees.dispose() }
}

/** A planted world and the systems in it that cast. */
const BEDS: Record<string, () => Bed> = {
  'Alpine bank willows': () => alpine(4),
  'older Alpine tree patches': () => alpine(1, { ...settingsForRecipe(sierra), alpineAscent: 1, alpineRelief: 1, treeCover: 0.7 }),
  'glacial flora'() {
    const recipe = planetById('ice')!
    const data = sharedTerrain(canonicalSeed(recipe.id), settingsForRecipe(recipe))
    const flora = new GlacialFlora(new THREE.Scene(), new HeightSampler(data), camera)
    return { shadows: casters(flora), group: flora.group, size: data.size, step: () => flora.update(), dispose: () => flora.dispose() }
  },
  'desert flora'() {
    applyPlanet('desert', 8021)
    snapSeaLevel()
    const data = sharedTerrain(8021, currentTerrainSettings())
    const flora = new BiomeFloraSystem(new THREE.Scene(), world, new HeightSampler(data), camera)
    flora.update(0)
    return { shadows: flora['resources']!.forest.shadows, group: flora.group, size: data.size, step: () => flora.update(0), dispose: () => flora.dispose() }
  },
  'Tropic canopy'() {
    applyPlanet('archipelago', 42)
    snapSeaLevel()
    const data = sharedTerrain(42, currentTerrainSettings())
    const flora = new TropicFlora(new THREE.Scene(), new HeightSampler(data), camera)
    return { shadows: casters(flora), group: flora.group, size: data.size, step: () => flora.update(0), dispose: () => flora.dispose() }
  },
  'cascade ferns'() {
    applyPlanet('archipelago', 8526)
    snapSeaLevel()
    const data = sharedTerrain(8526, currentTerrainSettings())
    const ferns = new ArchipelagoFerns(new THREE.Scene(), new HeightSampler(data), camera)
    return { shadows: casters(ferns), group: groupOf(ferns), size: data.size, step: () => ferns.update(), dispose: () => ferns.dispose() }
  },
}

beforeAll(async () => {
  await initPhysics()
  world = new RAPIER.World({ x: 0, y: -22, z: 0 })
  params.set(qualityProfile.def.id, 2)
  params.set(plantShadowReach.def.id, 90)
})
afterAll(() => {
  params.set(qualityProfile.def.id, saved.profile)
  params.set(shadowQuality.def.id, saved.shadows)
  params.set(plantShadowReach.def.id, saved.reach)
  shadowLight.set(0, 1, 0)
  world.free()
})

describe.each(Object.keys(BEDS))('shadows of %s (#1007)', name => {
  it('hold while the plant leaves the screen or changes level', () => {
    params.set(shadowQuality.def.id, 2)
    const bed = BEDS[name]()
    try {
      const { numbers: d, kinds } = bed.shadows as unknown as Inside
      const sphere = new THREE.Sphere(), frustum = new THREE.Frustum(), m = new THREE.Matrix4()
      let tried = 0
      const reach = bed.shadows.reach.value
      for (let k = 0; k < kinds.length; k++) {
        const kind = kinds[k]
        if (!kind.count) continue
        tried++
        let i = 0
        while (d[i * 7 + 6] !== k) i++
        const [x, y, z, , girth, height] = d.slice(i * 7, i * 7 + 6)
        const middle = y + kind.centerY * height, radius = kind.radius * Math.max(girth, height)
        /** Look from one place to another and select; whether this very plant casts. */
        const casts = (eye: [number, number, number], at: [number, number, number], light: [number, number, number]) => {
          shadowLight.set(...light).normalize()
          camera.position.set(...eye)
          camera.lookAt(...at)
          camera.updateMatrixWorld()
          bed.step()
          // What is drawn for the eye never casts, whatever level it is at.
          bed.group.traverse(o => {
            const mesh = o as THREE.InstancedMesh
            if (mesh.isInstancedMesh && mesh.visible && mesh.count) {
              expect(mesh.castShadow, mesh.name).toBe(mesh.layers.mask === 1 << PLANT_SHADOW_LAYER)
            }
          })
          const array = kind.mesh!.instanceMatrix.array
          const off = (a: number, b: number) => Math.abs(a - b - bed.size * Math.round((a - b) / bed.size))
          for (let s = 0; s < (kind.mesh!.visible ? kind.mesh!.count : 0); s++) {
            if (off(array[s * 16 + 12], x) < 0.01 && off(array[s * 16 + 14], z) < 0.01) return true
          }
          return false
        }

        // Ahead and past the edge of the picture, all of it off screen, its shadow lying across the ground in view.
        const side = 23 + radius * 1.6
        const eye: [number, number, number] = [x + side, y + 8, z + 20], ahead: [number, number, number] = [x + side, y, z - 10]
        expect(casts(eye, ahead, [-1, 0.25, 0]), `${kind.name}: off screen, shadow in view`).toBe(true)
        frustum.setFromProjectionMatrix(m.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse))
        sphere.set(new THREE.Vector3(x, middle, z), radius)
        expect(frustum.intersectsSphere(sphere), `${kind.name}: the test really has it off screen`).toBe(false)
        expect(casts(eye, ahead, [1, 0.25, 0]), `${kind.name}: shadow falls out of view`).toBe(false)

        // Driving up to it, through every change of level on the way.
        for (let away = reach - 1; away > 3; away -= 1.5) {
          expect(casts([x, middle, z + away], [x, middle, z], [0.3, 1, 0]), `${kind.name} at ${away} m`).toBe(true)
        }
        expect(casts([x, middle, z + reach + radius + 5], [x, middle, z], [0.3, 1, 0]), `${kind.name}: past the reach`).toBe(false)
        params.set(shadowQuality.def.id, 0)
        expect(casts([x, middle, z + 20], [x, middle, z], [0.3, 1, 0]), `${kind.name}: shadows off`).toBe(false)
        params.set(shadowQuality.def.id, 2)
        params.set(plantShadowReach.def.id, 0)
        expect(casts([x, middle, z + 20], [x, middle, z], [0.3, 1, 0]), `${kind.name}: turned off by its own setting`).toBe(false)
        params.set(plantShadowReach.def.id, 90)
      }
      expect(tried).toBeGreaterThan(0)
    } finally {
      bed.dispose()
    }
  })
})

it('keeps a bent fir casting across the road after the camera turns past it', () => {
  const material = new THREE.MeshStandardNodeMaterial()
  const forest = new ConiferForest([{ x: 0, y: 0, z: 0, yaw: 0, girth: 1, height: 1, tint: 1, variant: 0 }], 2048, material)
  const eye = new THREE.PerspectiveCamera(45, 1, 0.1, 300)
  const view = { heroCount: 2, heroReach: 48, midReach: 140, band: 20, shadowReach: 50, shadows: true, far: 1600 }
  eye.position.set(34, 8, 18)
  const draw = (x: number, light: number, shadows = true) => {
    eye.lookAt(x, 0, 0)
    eye.updateMatrixWorld()
    shadowLight.set(light, 0.25, 0).normalize()
    const frustum = new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(eye.projectionMatrix, eye.matrixWorldInverse))
    forest.update(eye, frustum, { ...view, shadows })
    return forest.group.children.filter(o => o.visible) as THREE.InstancedMesh[]
  }
  try {
    const seen = draw(0, -1)
    const caster = seen.find(mesh => mesh.castShadow)!
    expect(caster.layers.mask).toBe(1 << PLANT_SHADOW_LAYER)
    expect(seen.some(mesh => mesh.layers.test(eye.layers) && !mesh.castShadow)).toBe(true)
    const outside = draw(34, -1)
    expect(outside).toHaveLength(1)
    expect(outside[0]).toBe(caster)
    forest.flex(0, 0.04, 0)
    expect(caster.instanceMatrix.array[4]).toBeCloseTo(0.04)
    expect(draw(34, 1)).toHaveLength(0)
    expect(draw(34, -1, false)).toHaveLength(0)
  } finally {
    forest.dispose()
    material.dispose()
    shadowLight.set(0, 1, 0)
  }
})

describe('where a shadow can land (#1007)', () => {
  /** Crowns of 12 triangles, 10 m up, at these places. */
  const grove = (places: [number, number, number][]) => {
    const shadows = new PlantShadows(new THREE.Group(), new PlantShadowReach(() => 30))
    const kind = shadows.kind('post', new THREE.BoxGeometry(2, 2, 2).translate(0, 10, 0), new THREE.MeshBasicMaterial())
    for (const [x, y, z] of places) shadows.plant(kind, x, y, z, 0, 1, 1)
    shadows.ready(0)
    return shadows
  }
  const look = (eye: [number, number, number], at: [number, number, number]) => { camera.position.set(...eye); camera.lookAt(...at); camera.updateMatrixWorld() }

  it('follows a shadow down a hillside that falls away from the sun', () => {
    params.set(shadowQuality.def.id, 2)
    // A slope of 30 degrees under a sun 40 degrees up: the crown's shadow lands 38 m out and 22 m below the foot.
    const sun = 40 * Math.PI / 180, out = 10 / (Math.tan(sun) - Math.tan(Math.PI / 6)), down = -out * Math.tan(Math.PI / 6)
    shadowLight.set(-Math.cos(sun), Math.sin(sun), 0)
    const shadows = grove([[0, 0, 0]])
    look([out + 9, down + 1, 0], [out, down, 0])
    camera.rotateX(-0.45)
    camera.updateMatrixWorld()
    shadows.update(camera)
    expect(shadows.stats.casters).toBe(1)
  })

  it('never misses a caster: every place along the slide that is in view keeps it', () => {
    camera.position.set(0, 8, 0)
    camera.lookAt(0, 0, -30)
    camera.updateMatrixWorld()
    const frustum = new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse))
    const slide = new THREE.Vector3(), at = new THREE.Vector3()
    let kept = 0
    for (let i = 0; i < 4000; i++) {
      const r = (k: number) => { const s = Math.sin(i * 12.9898 + k * 78.233) * 43758.5453; return s - Math.floor(s) }
      const sphere = new THREE.Sphere(new THREE.Vector3((r(1) - 0.5) * 160, 4 + r(2) * 14, (r(3) - 0.5) * 160), 1 + r(4) * 5)
      shadowSlide(new THREE.Vector3(r(5) - 0.5, r(6), r(7) - 0.5).normalize(), sphere.center.y, 90, slide)
      let seen = false
      for (let t = 0; t <= 1 && !seen; t += 0.05) seen = frustum.containsPoint(at.copy(sphere.center).addScaledVector(slide, t))
      if (!seen) continue
      kept++
      expect(slidSphereInView(frustum, sphere, slide)).toBe(true)
    }
    expect(kept).toBeGreaterThan(300)
  })
  it('keeps to finite numbers for a light at or below the horizon', () => {
    for (const y of [0, -0.2]) for (const n of shadowSlide({ x: 1, y, z: 0 }, 10, 90, new THREE.Vector3()).toArray()) expect(Number.isFinite(n)).toBe(true)
  })
})
