/**
 * Ares Railhead, the featured base of Mars (#542).
 *
 * The bugs this catches: a hoop that clips a wing or a tall roof on the causeway it straddles, and
 * the public Mars world on which the Railhead cannot be seated, which would leave the planet bare.
 *
 * RAILHEAD_SEEDS=1,2,3 also prints, for rerolled Mars worlds, which seeds seat it. That sweep only
 * reports: a rerolled world with no shelf wide enough is allowed to have no base.
 */
import { beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { initPhysics } from '../../src/core/physics'
import { canonicalSeed } from '../../shared/publicWorldIdentity'
import { buildAresRailhead, RAILHEAD_HALF_WIDTH } from '../../src/world/architecture/aresRailhead'
import { featured } from '../../src/world/architecture/featuredBase'
import { openBearings } from '../../src/world/architecture/fitFeaturedSite'
import type { RampSpec, SweepingArchSpec } from '../../src/world/architecture/grammar'
import { settingsForRecipe } from '../../src/world/planetMap'
import { planetById } from '../../src/world/planetRecipes'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { generateBaseArchetype } from '../../src/world/architecture/archetypes'
import { withSpaceBaseDistrict } from '../../src/world/architecture/districtLayout'
import { buildSpaceBaseGeometry } from '../../src/world/architecture/meshBuilder'
import { gardenDesign } from '../../src/world/architecture/spaceBaseGardens'
import { createVehicle, VEHICLE_KINDS } from '../../src/vehicles'
import { harness } from '../vehicles2/harness'
import { LEVIATHAN_DRAWING_GROUND, LEVIATHAN_SHAPE } from '../../src/vehicles/cyber/shape'
import { NextJet } from '../../src/vehicles/jetgen/NextJet'
import { SHIPPED_JET } from '../../src/vehicles/jetgen/shipped'
import { jetScale } from '../../src/vehicles/jetgen/size'

beforeAll(initPhysics)

/** The widest and tallest thing a player can bring up the causeway, measured from the fleet itself. */
function fleetEnvelope(): { halfWidth: number; height: number; widest: string; tallest: string } {
  const out = { halfWidth: 0, height: 0, widest: '', tallest: '' }
  for (const { kind, name } of VEHICLE_KINDS) {
    const h = harness()
    const v = createVehicle(h.game, h.terrain, kind, new THREE.Vector3(0, 3, 0), 0, 0, true)
    v.object.updateMatrixWorld(true)
    const box = new THREE.Box3()
    // Solid body meshes only: lamps, trails and shadows are not things a hoop can hit.
    v.object.traverse(o => {
      const mesh = o as THREE.Mesh
      if (!mesh.isMesh || !mesh.visible || !mesh.geometry?.attributes?.position) return
      const material = mesh.material as THREE.Material | THREE.Material[]
      if ([material].flat().some(m => m.transparent)) return
      mesh.geometry.computeBoundingBox()
      box.union(mesh.geometry.boundingBox!.clone().applyMatrix4(mesh.matrixWorld))
    })
    if (box.isEmpty()) continue
    const halfWidth = Math.max(Math.abs(box.min.x), Math.abs(box.max.x))
    const height = box.max.y - box.min.y
    if (halfWidth > out.halfWidth) { out.halfWidth = halfWidth; out.widest = name }
    if (height > out.height) { out.height = height; out.tallest = name }
  }
  // A headless vehicle wears its plain stand-in body, which for the jet has no wings and for the
  // Cyber is the standard truck. Measure the drawn jet and the Leviathan's drawing directly.
  for (const gear of [0, 1]) {
    const jet = new NextJet(SHIPPED_JET, .1)
    jet.setGear(gear)
    jet.object.updateMatrixWorld(true)
    const box = new THREE.Box3().setFromObject(jet.object, true)
    const halfWidth = Math.max(Math.abs(box.min.x), Math.abs(box.max.x)) * jetScale()
    const height = (box.max.y - box.min.y) * jetScale()
    if (halfWidth > out.halfWidth) { out.halfWidth = halfWidth; out.widest = 'Jet' }
    if (height > out.height) { out.height = height; out.tallest = 'Jet' }
  }
  const leviathan = Math.max(...LEVIATHAN_SHAPE.stations.map(s => s.top[1])) + LEVIATHAN_DRAWING_GROUND
  if (leviathan > out.height) { out.height = leviathan; out.tallest = 'Leviathan' }
  return out
}

describe('Ares Railhead (#542)', () => {
  it('lets the tallest roof and the widest wings in the fleet pass under every hoop', () => {
    const fleet = fleetEnvelope()
    expect(fleet.halfWidth, 'measured a real fleet').toBeGreaterThan(1)
    expect(fleet.height, 'measured a real fleet').toBeGreaterThan(1)
    // The jet's wings are the widest thing in the game; a narrower answer means they were missed.
    expect(fleet.widest, 'the jet was measured with its wings').toBe('Jet')
    let roofSpare = Infinity, wingSpare = Infinity
    for (const seed of [1, 42, 207]) {
      const plan = buildAresRailhead(seed)
      const road = plan.primitives.find((p): p is RampSpec => p.kind === 'ramp')!
      const roadY = (z: number) => {
        const pts = road.points
        for (let i = 1; i < pts.length; i++) {
          if (z > pts[i][2]) continue
          const t = (z - pts[i - 1][2]) / (pts[i][2] - pts[i - 1][2])
          return pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * Math.max(0, Math.min(1, t))
        }
        return pts[pts.length - 1][1]
      }
      const hoops = plan.primitives.filter((p): p is SweepingArchSpec => p.kind === 'arch')
      expect(hoops.length).toBeGreaterThanOrEqual(3)
      for (const [i, hoop] of hoops.entries()) {
        // The road is highest under the hoop's far face, where its crown leans uphill.
        const surface = roadY(hoop.z + hoop.sweep + hoop.thickness)
        const insideAt = (y: number) => hoop.halfSpan * Math.sqrt(Math.max(0, 1 - (y / hoop.height) ** 2))
        const roof = surface + fleet.height + 1
        const label = `seed ${seed} hoop ${i} (${fleet.widest} ${(fleet.halfWidth * 2).toFixed(1)} m wide, ${fleet.tallest} ${fleet.height.toFixed(1)} m tall)`
        // Wings anywhere over the road, at roof height, with a metre to spare each side.
        expect(insideAt(roof), `${label}: width at roof height`).toBeGreaterThan(
          Math.max(RAILHEAD_HALF_WIDTH, fleet.halfWidth) + 1)
        wingSpare = Math.min(wingSpare, insideAt(roof) - fleet.halfWidth)
        roofSpare = Math.min(roofSpare, hoop.height * Math.sqrt(1 - (RAILHEAD_HALF_WIDTH / hoop.halfSpan) ** 2) - surface - fleet.height)
        // And the hoop never comes down inside the guard rails.
        expect(insideAt(surface - 1.5), `${label}: width at the road`).toBeGreaterThan(RAILHEAD_HALF_WIDTH + 1)
      }
    }
    console.log(`RAILHEAD hoops: tallest ${fleet.tallest} ${fleet.height.toFixed(2)} m, widest ${fleet.widest} ${(fleet.halfWidth * 2).toFixed(2)} m; `
      + `least spare above a roof at the road's edge ${roofSpare.toFixed(2)} m, least spare beside a wingtip at roof height ${wingSpare.toFixed(2)} m`)
  })

  it('draws less at every step down in detail, dressing included', () => {
    const count = (biome: 'ares' | 'moon', district: boolean) => {
      const core = biome === 'ares' ? buildAresRailhead(42) : generateBaseArchetype('pavilion-hangar', 42)
      const { plan, detail } = gardenDesign(biome, district ? withSpaceBaseDistrict(core, core.archetype, () => 0) : core)
      return ([0, 1, 2, 3] as const).map(lod => buildSpaceBaseGeometry(plan, lod, false, undefined, detail).triangleCount)
    }
    for (const district of [false, true]) {
      const mars = count('ares', district), moon = count('moon', district)
      const tag = district ? 'with district' : 'base alone'
      console.log(`RAILHEAD triangles seed 42 ${tag}: ares-railhead LOD0-3 [${mars.join(', ')}] | pavilion-hangar (Moon) LOD0-3 [${moon.join(', ')}]`)
      for (let lod = 1; lod <= 3; lod++) expect(mars[lod], `${tag} LOD${lod} under LOD${lod - 1}`).toBeLessThan(mars[lod - 1])
    }
  })

  it('stands on the public Mars world with its district', () => {
    // Mars is hidden from the lobby's list for now, so load its recipe by name.
    const recipe = planetById('ares')
    if (!recipe) throw Error('No Mars recipe')
    const data = generateTerrain(canonicalSeed('ares'), { ...settingsForRecipe(recipe), spaceBases: 2 })
    const site = data.spaceBases?.[0]
    expect(featured.ares).toBe('ares-railhead')
    expect(site?.featured?.design).toBe('ares-railhead')
    expect(site?.plan?.primitives.some(p => p.kind === 'overpass'), 'district road').toBe(true)
  })

  it.skipIf(!process.env.RAILHEAD_SEEDS)('reports which rerolled Mars worlds seat it', () => {
    const recipe = planetById('ares')!
    const seated: number[] = [], bare: number[] = []
    for (const seed of process.env.RAILHEAD_SEEDS!.split(',').map(Number)) {
      const data = generateTerrain(seed, { ...settingsForRecipe(recipe), spaceBases: 2 })
      const site = data.spaceBases?.[0]
      const district = site?.plan?.primitives.some(p => p.kind === 'overpass')
      // Ground 45 m and 75 m out, against the pad: a base in a pit shows as all rises, none falling.
      let low = Infinity, high = -Infinity, open = 0
      if (site) {
        const ground = new HeightSampler(data)
        open = openBearings(ground, site.x, site.z)
        for (const r of [45, 75]) for (let k = 0; k < 16; k++) {
          const h = ground.heightAt(site.x + r * Math.cos(k * Math.PI / 8), site.z + r * Math.sin(k * Math.PI / 8)) - site.y
          low = Math.min(low, h); high = Math.max(high, h)
        }
      }
      if (site?.featured?.design === 'ares-railhead') seated.push(seed)
      else bare.push(seed)
      console.log(`RAILHEAD seed ${seed}: ${site ? `seated at (${site.x.toFixed(0)}, ${site.z.toFixed(0)}) y ${site.y.toFixed(1)} yaw ${site.yaw.toFixed(2)}${district ? ' with district' : ' compact, no district'}, ground around it ${low.toFixed(1)} to ${high.toFixed(1)} m, open bearings ${open} of 12` : 'NOT seated'}`)
    }
    console.log(`RAILHEAD seated ${seated.length} of ${seated.length + bare.length}: seated [${seated}] bare [${bare}]`)
  })
})
