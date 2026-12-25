import { afterEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { positionPrevious } from 'three/tsl'
import { CurvedVelocity } from '../../src/fx/post/CurvedVelocity'
import { mushroomSpringUpgrade } from '../../shared/previewParams'
import { params } from '../../shared/params'
import { applyPlanet } from '../../src/world/planets'
import { GROTTO_CLEAR, Grottos, buildGrottoLayout, worldGrottoDensity, worldGrottoSeed, worldGrottos } from '../../src/world/terrain/Grottos'
import { GROTTO_LODS, GROTTO_STYLES, GROTTO_VARIANTS, buildGrottoShroom } from '../../src/world/terrain/grottoShapes'
import { GROTTO_SPECIES, grottoSpeciesFor } from '../../src/world/terrain/grottoSpecies'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { RAPIER, initPhysics } from '../../src/core/physics'
import { sharedTerrain } from './sharedTerrain'

afterEach(() => {
  applyPlanet('volcanic', 1)
  for (const p of [worldGrottos, worldGrottoSeed, worldGrottoDensity, mushroomSpringUpgrade]) params.set(p.def.id, p.def.default)
})

/** A world with its sea at 0: liquid wherever the ground is below it. */
function land(biome: 'swamp' | 'archipelago' | 'alpine') {
  applyPlanet(biome, 1)
  const data = sharedTerrain(1, currentTerrainSettings())
  const s = new HeightSampler(data), n = new THREE.Vector3()
  const heightAt = (x: number, z: number): number => s.heightAt(x, z)
  const slopeAt = (x: number, z: number): number => 1 - s.normalAt(x, z, n).y
  const liquidTop = (): number => 0
  const wet = (x: number, z: number): boolean => s.heightAt(x, z) < 0
  return { data, s, heightAt, slopeAt, liquidTop, wet }
}

describe('mushroom grottos on land (#37)', () => {
  // Bug this catches: mushrooms under water again (#186), or standing in a road.
  it('plants only on dry ground above the liquid line, off the roads, the same way every time', () => {
    for (const biome of ['swamp', 'archipelago', 'alpine'] as const) {
      const w = land(biome)
      for (let treatment = 1; treatment <= 4; treatment++) {
        const a = buildGrottoLayout(w.data, w.heightAt, w.slopeAt, w.liquidTop, w.wet, treatment, 0, 0.5)
        expect(buildGrottoLayout(w.data, w.heightAt, w.slopeAt, w.liquidTop, w.wet, treatment, 0, 0.5), `${biome} ${treatment}`).toEqual(a)
        expect(a.length, `${biome} ${treatment} has grottos`).toBeGreaterThan(0)
        // A find, not ground cover.
        expect(a.length).toBeLessThanOrEqual(12)
        for (const site of a) {
          expect(site.plants.length).toBeGreaterThanOrEqual(4)
          for (const p of site.plants) {
            expect(p.y, `${biome} ${treatment} above the line`).toBeGreaterThan(1.2)
            expect(w.wet(p.x, p.z)).toBe(false)
            expect(Number.isFinite(p.x + p.y + p.z + p.scale + p.yaw)).toBe(true)
            expect(p.y).toBeCloseTo(w.heightAt(p.x, p.z), 5)
          }
        }
      }
      // Bug this catches: a grotto grown through a ramp, an arch, a cave mouth or the pad a player arrives on.
      const wrap = (d: number): number => d - w.data.size * Math.round(d / w.data.size)
      const things: [string, readonly { x: number; z: number }[] | undefined, number][] = [
        ['ramp or monolith', w.data.architectures, GROTTO_CLEAR.architectures], ['arch', w.data.arches, GROTTO_CLEAR.arches],
        ['spring cave', w.data.caves, GROTTO_CLEAR.caves], ['spawn pad', w.data.layout.spawns, GROTTO_CLEAR.spawns],
        ['route anchor', w.data.layout.routeAnchors, GROTTO_CLEAR.routeAnchors],
      ]
      for (let treatment = 1; treatment <= 4; treatment++) for (const density of [0.5, 1]) {
        for (const site of buildGrottoLayout(w.data, w.heightAt, w.slopeAt, w.liquidTop, w.wet, treatment, 0, density)) {
          for (const [name, list, clear] of things) for (const o of list ?? []) {
            expect(Math.hypot(wrap(site.x - o.x), wrap(site.z - o.z)), `${biome} ${treatment}: clear of a ${name}`).toBeGreaterThanOrEqual(clear)
          }
        }
      }
      // A different seed plants somewhere else; more density, more grottos.
      const one = buildGrottoLayout(w.data, w.heightAt, w.slopeAt, w.liquidTop, w.wet, 1, 0, 0.5)
      const other = buildGrottoLayout(w.data, w.heightAt, w.slopeAt, w.liquidTop, w.wet, 1, 7, 0.5)
      expect(other[0].x === one[0].x && other[0].z === one[0].z).toBe(false)
      expect(buildGrottoLayout(w.data, w.heightAt, w.slopeAt, w.liquidTop, w.wet, 1, 0, 0).length).toBeLessThanOrEqual(one.length)
    }
  })

  // Bug this catches: the same mushrooms in the same colours at grotto after grotto (#283; the
  // owner, 4 December 2026: that is more boring than no mushrooms at all).
  it('makes every grotto of a world its own find: its own species, and the formations mixed', async () => {
    await initPhysics()
    for (const biome of ['swamp', 'archipelago', 'alpine'] as const) {
      const w = land(biome)
      const sites = buildGrottoLayout(w.data, w.heightAt, w.slopeAt, w.liquidTop, w.wet, 1, 0, 0.5)
      expect(sites.length, `${biome} has enough grottos to compare`).toBeGreaterThanOrEqual(3)
      // No species twice until all of them are out; all three formations once there are three sites.
      const species = sites.map(s => s.species)
      expect(new Set(species).size, `${biome} species ${species}`).toBe(Math.min(sites.length, GROTTO_SPECIES.length))
      expect(new Set(sites.map(s => s.style)).size, `${biome} formations ${sites.map(s => s.style)}`).toBe(GROTTO_STYLES)
      // At the most a world can hold, a species that comes round again does so in another formation.
      const many = buildGrottoLayout(w.data, w.heightAt, w.slopeAt, w.liquidTop, w.wet, 1, 0, 1)
      expect(new Set(many.map(s => `${s.species} ${s.style}`)).size, `${biome} at full density`).toBe(many.length)
      // The settings that hold one formation still deal the species.
      for (const [treatment, style] of [[2, 1], [3, 2], [4, 0]]) {
        const one = buildGrottoLayout(w.data, w.heightAt, w.slopeAt, w.liquidTop, w.wet, treatment, 0, 0.5)
        expect(one.every(s => s.style === style), `${biome} ${treatment} holds its formation`).toBe(true)
        expect(new Set(one.map(s => s.species)).size).toBe(Math.min(one.length, GROTTO_SPECIES.length))
      }
      // What is drawn: each stand's meshes carry its own paint, and no two stands the same cap.
      const scene = new THREE.Scene(), world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
      params.set(worldGrottos.def.id, 1)
      const grottos = new Grottos(scene, world, w.s, undefined, w.liquidTop, w.wet)
      const caps = new Map<string, string>()
      scene.getObjectByName('grottos')!.traverse(o => {
        const m = o as THREE.InstancedMesh
        if (!m.isInstancedMesh) return
        const look = m.userData.grotto as { cap: THREE.Color; glow: THREE.Color; marking: THREE.Vector4 }
        expect(Number.isFinite(look.cap.r + look.cap.g + look.cap.b + look.glow.r + look.marking.x + look.marking.w)).toBe(true)
        caps.set(`${m.position.x},${m.position.z}`, look.cap.getHexString())
      })
      expect(caps.size).toBe(grottos.layout().length)
      expect(new Set(caps.values()).size, `${biome} cap paints`).toBe(Math.min(caps.size, GROTTO_SPECIES.length))
      grottos.dispose()
      world.free()
      params.set(worldGrottos.def.id, 0)
    }
  })

  // Bug this catches: two species a player cannot tell apart, or a planet's grade washing them all to one colour.
  it('keeps the species apart in paint on every planet', () => {
    for (let look = 0; look <= 8; look++) for (let a = 0; a < GROTTO_SPECIES.length; a++) {
      const one = grottoSpeciesFor(a, look)
      for (const c of [one.stem, one.cap, one.rim, one.gill, one.glow, one.mark]) for (const v of c) { expect(v).toBeGreaterThanOrEqual(0); expect(v).toBeLessThanOrEqual(1.2) }
      for (let b = a + 1; b < GROTTO_SPECIES.length; b++) {
        const other = grottoSpeciesFor(b, look)
        // In display terms, across the cap and the light together.
        const apart = Math.hypot(...[0, 1, 2].map(k => Math.sqrt(one.cap[k]) - Math.sqrt(other.cap[k]))) + Math.hypot(...[0, 1, 2].map(k => Math.sqrt(one.glow[k]) - Math.sqrt(other.glow[k])))
        expect(apart, `look ${look}: ${one.name} and ${other.name}`).toBeGreaterThan(0.12)
      }
    }
  })

  it('replants once with the latest room settings before dependent plants move, and ignores spring changes', async () => {
    await initPhysics()
    const w = land('swamp')
    const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
    const grottos = new Grottos(new THREE.Scene(), world, w.s, undefined, w.liquidTop, w.wet)
    const pending: (() => boolean)[] = []
    grottos.onLayoutChange = replant => pending.push(replant)
    try {
      const old = grottos.layout()
      params.set(worldGrottoSeed.def.id, 13)
      grottos.update()
      params.set(worldGrottoDensity.def.id, .8)
      grottos.update()
      expect(pending).toHaveLength(1)
      expect(grottos.layout()).toBe(old)
      expect(pending[0]()).toBe(true)
      const joined = buildGrottoLayout(w.data, w.heightAt, w.slopeAt, w.liquidTop, w.wet, worldGrottos.value, 13, .8)
      expect(grottos.layout()).toEqual(joined)
      params.set(mushroomSpringUpgrade.def.id, 1 - mushroomSpringUpgrade.value)
      grottos.update()
      expect(pending).toHaveLength(1)
    } finally {
      grottos.dispose()
      world.free()
    }
  })

  // Bug this catches: the default game changed by a feature that is meant to be off.
  it('builds nothing at all when off, and removes everything when turned off again', async () => {
    await initPhysics()
    const w = land('swamp')
    const scene = new THREE.Scene(), world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
    params.set(worldGrottos.def.id, 0)
    params.set(mushroomSpringUpgrade.def.id, 0)
    expect(buildGrottoLayout(w.data, w.heightAt, w.slopeAt, w.liquidTop, w.wet, 0, 0, 1)).toEqual([])
    const grottos = new Grottos(scene, world, w.s, undefined, w.liquidTop, w.wet)
    const group = scene.getObjectByName('grottos')!
    expect(group.children.length).toBe(0)
    expect(world.colliders.len()).toBe(0)
    params.set(worldGrottos.def.id, 1)
    grottos.update()
    expect(group.children.length).toBeGreaterThan(0)
    // A resting grotto still reprojects its history. A blanket rejection for its custom
    // position shader makes its static caps and stems shimmer when the camera pans.
    const material = (group.children[0] as THREE.Mesh).material as THREE.NodeMaterial
    expect(material.positionNode).toBeTruthy()
    const history = new CurvedVelocity().setup({ material } as unknown as THREE.NodeBuilder)
    let seesPrevious = false
    history.traverse((node: THREE.Node) => { if (node === positionPrevious) seesPrevious = true })
    expect(seesPrevious).toBe(true)
    // The big stems can be driven into; every one stands where its mushroom is.
    expect(world.colliders.len()).toBeGreaterThan(0)
    expect(grottos.layout().length).toBeGreaterThan(0)
    params.set(worldGrottos.def.id, 0)
    grottos.update()
    expect(group.children.length).toBe(0)
    expect(world.colliders.len()).toBe(0)
    grottos.dispose()
    world.free()
  })

  it('gives every visible mushroom one moving body, including dense rings and the largest elders', async () => {
    await initPhysics()
    const w = land('alpine'), world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
    params.set('gfx.quality', 4)
    params.set(worldGrottos.def.id, 1)
    params.set(mushroomSpringUpgrade.def.id, 0)
    const grottos = new Grottos(new THREE.Scene(), world, w.s, undefined, w.liquidTop, w.wet)
    const player = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic())
    try {
      const fixed = world.colliders.len()
      expect(fixed).toBeGreaterThan(0)
      params.set(mushroomSpringUpgrade.def.id, 1)
      grottos.update()
      expect(world.colliders.len()).toBe(0)
      for (const site of grottos.layout()) {
        player.setTranslation({ x: site.x, y: site.plants[0].y, z: site.z }, true)
        grottos.interact(player, 1 / 60)
        const roots: THREE.Vector3[] = []
        world.forEachRigidBody(body => { if (body.isKinematic()) roots.push(new THREE.Vector3().copy(body.translation())) })
        for (const plant of site.plants) {
          expect(roots.filter(p => Math.hypot(p.x - plant.x, p.y - plant.y, p.z - plant.z) < .002)).toHaveLength(1)
        }
      }
      params.set(mushroomSpringUpgrade.def.id, 0)
      grottos.update()
      expect(world.colliders.len()).toBe(fixed)
    } finally {
      grottos.dispose()
      world.free()
      params.set('gfx.quality', 3)
    }
  })

  // Bug this catches: a broken shape drawn as nothing, or as a spike across the world.
  it('builds every mushroom shape finite, standing on its foot, with the gill data the glow reads', () => {
    for (let style = 0; style < GROTTO_STYLES; style++) for (let variant = 0; variant < GROTTO_VARIANTS; variant++) {
      // Bug this catches: a mushroom that changes size or leans another way when its level of detail changes.
      const extent = (shape: { position: Float32Array }) => {
        let top = -Infinity, wide = 0, cx = 0, cz = 0, n = 0
        for (let k = 0; k < shape.position.length; k += 3) {
          top = Math.max(top, shape.position[k + 1]); wide = Math.max(wide, Math.hypot(shape.position[k], shape.position[k + 2]))
          if (shape.position[k + 1] > 2) { cx += shape.position[k]; cz += shape.position[k + 2]; n++ }
        }
        return { top, wide, cx: cx / n, cz: cz / n, vertices: shape.position.length / 3 }
      }
      const levels = Array.from({ length: GROTTO_LODS }, (_, lod) => extent(buildGrottoShroom(style, variant, 1, lod)))
      for (let lod = 1; lod < GROTTO_LODS; lod++) {
        expect(levels[lod].vertices, 'each level is heavier than the one below').toBeGreaterThan(levels[lod - 1].vertices * 1.5)
        expect(Math.abs(levels[lod].top - levels[0].top)).toBeLessThan(0.06)
        expect(Math.abs(levels[lod].wide - levels[0].wide)).toBeLessThan(0.12)
        expect(Math.hypot(levels[lod].cx - levels[0].cx, levels[lod].cz - levels[0].cz)).toBeLessThan(0.08)
      }
      const shape = buildGrottoShroom(style, variant, 1)
      expect(shape.position.length).toBeGreaterThan(300)
      expect(shape.bio.length / 4).toBe(shape.position.length / 3)
      let low = Infinity, high = -Infinity, wide = 0
      for (let i = 0; i < shape.position.length; i += 3) {
        expect(Number.isFinite(shape.position[i] + shape.position[i + 1] + shape.position[i + 2])).toBe(true)
        low = Math.min(low, shape.position[i + 1]); high = Math.max(high, shape.position[i + 1])
        wide = Math.max(wide, Math.hypot(shape.position[i], shape.position[i + 2]))
      }
      expect(low).toBeLessThan(-0.5)
      expect(high).toBeGreaterThan(2.5)
      expect(high).toBeLessThan(3.5)
      expect(wide).toBeLessThan(3.4)
    }
  })

  // Bug this catches: a mushroom missing or drawn twice as it changes level of detail, or
  // flickering between two levels at a boundary.
  it('draws every mushroom once in one level of detail, finer when nearer, without flicker at a boundary', async () => {
    await initPhysics()
    const w = land('swamp')
    const scene = new THREE.Scene(), world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
    const camera = new THREE.PerspectiveCamera()
    params.set(worldGrottos.def.id, 1)
    params.set('gfx.quality', 4)
    const grottos = new Grottos(scene, world, w.s, camera, w.liquidTop, w.wet)
    grottos.setDrawDistance(900)
    const site = grottos.layout()[0], elder = site.plants.reduce((a, b) => (b.scale > a.scale ? b : a))
    const at = (metres: number) => { camera.position.set(elder.x + metres, elder.y + 3, elder.z); grottos.update(); return grottos.drawn() }
    const elderLod = (d: ReturnType<typeof at>): number => d.plants.find(p => p.x === elder.x && p.z === elder.z)!.lod
    let last = -1
    for (const metres of [5, 30, 80, 200, 500]) {
      const d = at(metres), here = d.plants.filter(p => site.plants.some(q => q.x === p.x && q.z === p.z))
      // Every mushroom of the grotto once, and what the meshes hold is what was dealt.
      expect(here.length).toBe(site.plants.length)
      expect(new Set(here.map(p => `${p.x},${p.z}`)).size).toBe(site.plants.length)
      let held = 0
      scene.getObjectByName('grottos')!.traverse(o => { const m = o as THREE.InstancedMesh; if (m.isInstancedMesh && m.visible) held += m.count })
      expect(held).toBe(d.plants.length)
      // Further away, the same or a lighter level. (The world's total is not compared: other grottos come and go over the horizon.)
      const lod = elderLod(d)
      if (last >= 0) expect(lod).toBeLessThanOrEqual(last)
      last = lod
    }
    expect(elderLod(at(5))).toBe(GROTTO_LODS - 1)
    expect(elderLod(at(880))).toBe(0)
    // Creep out through the first boundary, then wobble a metre either way there: no change.
    let metres = 5
    while (elderLod(at(metres)) === GROTTO_LODS - 1 && metres < 400) metres += 0.5
    const settled = elderLod(at(metres))
    for (let k = 0; k < 40; k++) expect(elderLod(at(metres + (k % 2 ? 1 : -1)))).toBe(settled)
    // A weaker device draws nothing finer than its cap.
    params.set('gfx.quality', 0)
    expect(Math.max(...at(5).plants.map(p => p.lod))).toBeLessThanOrEqual(1)
    params.set('gfx.quality', 3)
    grottos.dispose()
    world.free()
  })
})
