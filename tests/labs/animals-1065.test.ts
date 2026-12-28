/**
 * Every animal of the game can be stood in the laboratory (#1065). The bug the first tests catch: a family is
 * added or renamed and nobody can look at it up close, so its faults are found by a player.
 */
import { afterAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { FIRST, cornersOf, holdsFrom, towards } from '../../src/dev/theLab/aim'
import { ANIMALS, anyOf, exhibits } from '../../src/dev/theLab/animals'
import { groundOf, standAnimal } from '../../src/dev/theLab/animalStand'
import { exhibits as catalog } from '../../src/dev/theLab/catalog'
import type { Model } from '../../src/dev/theLab/types'
import { CAST } from '../../src/world/creatures/cast'
import { skinPlacer } from '../../src/world/creatures/worldFauna/skin'

it('has a stand for every family the game can mount, and no two under one name', () => {
  // The Waft tend the grottos of a whole world: one stands over a mushroom of its own (waft.ts).
  const ids = exhibits.map(({ id }) => id), families = CAST.map(({ id }) => id)
  expect(families.filter(id => id !== 'waft' && !ids.includes(`everybody-${id}`))).toEqual([])
  expect(new Set(ids).size).toBe(ids.length)
  // An entry for a family that is gone opens on nothing.
  expect(ANIMALS.filter(({ family }) => !families.includes(family)).map(({ id }) => id)).toEqual([])
})

// The canon closed the sea of Fire to them, and the laboratory opens on Fire.
it.each(['fish-school', 'kelp', 'seagrass', 'seaweed', 'lantern-plume'])('shows the %s whatever world the page is on', async id => {
  const model = await catalog.find(each => each.id === id)!.build(0, {} as never)
  let drawn = 0
  model.object.traverse(node => { if ((node as THREE.Mesh).isMesh) drawn++ })
  expect(drawn).toBeGreaterThan(0)
  model.dispose!()
})

const seen = (node: THREE.Object3D) => { for (let up: THREE.Object3D | null = node; up; up = up.parent) if (!up.visible) return false; return true }

/** One of each family, and those that dive, bask or are carried. `EVERY_STAND=1` takes everybody. */
const FRAMED = process.env.EVERY_STAND ? ANIMALS : [...new Set([
  ...new Map(ANIMALS.map(animal => [animal.family, animal])).values(),
  ...['yeti-baby', 'painted-turtle', 'loon'].map(id => ANIMALS.find(animal => animal.id === id)!),
])]

describe('on the stand', () => {
  const stood: Model[] = []
  afterAll(() => { for (const model of stood) model.dispose?.() })
  // One of each family: the rest of a family goes through the same code.
  it.each([...new Map(ANIMALS.map(animal => [animal.family, animal])).values()])('$name is alone, at the detail asked for, through everything it does', async animal => {
    const model = await standAnimal(animal)
    stood.push(model)
    // Everybody else its family has an entry for is there under the name the entry gives.
    for (const each of ANIMALS) if (each.family === animal.family && each.world === animal.world) {
      for (const name of [each.body, ...each.beside ?? []]) expect(model.object.getObjectByName(name), name).toBeDefined()
    }
    const coats = () => {
      const names: string[] = []
      model.object.traverse(node => { if ((node as THREE.SkinnedMesh).isSkinnedMesh && seen(node)) names.push(node.name) })
      return names
    }
    const [pose, detail] = model.choices!()
    expect(pose.options.length).toBeGreaterThan(1)
    for (const { value } of pose.options) {
      pose.set(value)
      for (const { value } of detail.options) {
        detail.set(value)
        model.update!(1 / 60)
        const own = coats().filter(name => name.startsWith(`${animal.body}, `))
        expect(own.length).toBeGreaterThan(0)
        for (const name of own) expect(name).toMatch(new RegExp(`, ${value} `))
        for (const name of coats()) expect([animal.body, ...animal.beside ?? []]).toContain(name.split(', ')[0])
      }
    }
  })

  it('holds any animal of a family, entry or none, by the name the game gives it', async () => {
    const family = CAST.find(({ id }) => id === 'drylands-cast')!, model = await standAnimal(anyOf(family))
    stood.push(model)
    const choice = (id: string) => model.choices!().find(each => each.id === id)!
    const coats = () => {
      const names = new Set<string>()
      model.object.traverse(node => { if ((node as THREE.SkinnedMesh).isSkinnedMesh && seen(node)) names.add(node.name.split(', ')[0]) })
      return [...names]
    }
    // The eastern prairie dog has no entry of its own, and lives on another planet than the fox.
    for (const [planet, who] of [['desert', 'Fennec fox'], ['badlands', 'Prairie dog east']]) {
      await choice('planet').set(planet)
      await choice('who').set(who)
      expect([choice('planet').value, choice('who').value]).toEqual([planet, who])
      expect(coats()).toEqual([who])
    }
  })

  // The manatees and the glass birds are sculpted only once the world is in view, a piece a frame, and their stands stood empty.
  it.each(CAST.filter(({ id }) => id !== 'waft' && !ANIMALS.some(({ family }) => family === id)))('shows somebody of $id, who have no entry of their own', async family => {
    const model = await standAnimal(anyOf(family))
    stood.push(model)
    const who = () => model.choices!().find(each => each.id === 'who')!
    expect(who().options.length).toBeGreaterThan(0)
    const swimmers = family.id === 'mire-water-life' ? ['Glow shrimp', 'Archerfish'] :
      family.id === 'golden-trout' ? ['Golden trout'] : undefined
    if (swimmers) expect(who().options.map(choice => choice.value)).toEqual(expect.arrayContaining(swimmers))
    for (const { value } of who().options) {
      await who().set(value)
      const coats: string[] = []
      model.object.traverse(node => { if ((node as THREE.SkinnedMesh).isSkinnedMesh && seen(node)) coats.push(node.name) })
      expect(coats, value).not.toEqual([])
      if (swimmers) {
        expect(model.dry).toBe(false)
        expect(coats).toContain(value)
        expect(coats.every(name => name === value || name === value + ' glass')).toBe(true)
      }
    }
  })

  // The carrier's trunk was offered as an animal, and penguins of a longer file than this world has, who are never drawn.
  // And one that swims is lit under water, though it comes up to breathe; a seal on the sea ice is not.
  it('offers only animals that live there, and knows who swims', async () => {
    const stands = async (id: string) => {
      const model = await standAnimal(anyOf(CAST.find(family => family.id === id)!)), who = () => model.choices!().find(each => each.id === 'who')!
      stood.push(model)
      return { model, who, names: who().options.map(({ value }) => value) }
    }
    const { names: yetis } = await stands('glacial-residents'), floe = await stands('glacial-ice'), reef = await stands('tropic-sea'), { names: ice } = floe
    for (const [{ model, who }, name, dry] of [[floe, 'Weddell seal 1', true], [floe, 'Narwhal 1', false], [reef, 'Tropic whale 1', false]] as const) {
      await who().set(name)
      expect(model.dry, name).toBe(dry)
    }
    expect(yetis).toContain('Yeti carrying its child')
    expect(yetis).not.toContain('Yeti stance')
    expect(ice).toContain('Penguin 0.0')
    expect(ice.filter(name => name.startsWith('Lead penguin 0.')).length).toBeLessThan(8)
  })

  // An animal that had landed once stood just below its picture, which had been framed on its flight.
  it.each(FRAMED)('$name is all in the picture as each thing it does begins, on a desktop and on a phone', async animal => {
    const model = await standAnimal(animal), at = new THREE.Vector3(), looks = towards(FIRST.yaw, FIRST.pitch, new THREE.Vector3()), cut: string[] = []
    stood.push(model)
    for (const [shape, aspect] of [['desktop', 2.1], ['phone', .69]] as const) {
      await model.choices!().find(each => each.id === 'shapes')!.set(shape)
      for (const { value } of model.choices!()[0].options) {
        model.choices!()[0].set(value)
        const camera = new THREE.PerspectiveCamera(FIRST.lens, aspect), frame = model.frame!, middle = frame.getCenter(new THREE.Vector3())
        camera.position.copy(looks).multiplyScalar(holdsFrom(cornersOf(frame), looks, camera)).add(middle)
        camera.lookAt(middle)
        camera.updateMatrixWorld()
        model.object.updateMatrixWorld(true)
        let most = 0, points = 0
        model.object.traverse(node => {
          const mesh = node as THREE.SkinnedMesh
          if (!mesh.isSkinnedMesh || !seen(mesh) || !mesh.name.startsWith(`${animal.body}, `)) return
          const placed = skinPlacer(mesh, new THREE.Matrix4())
          for (let i = 0; i < mesh.geometry.attributes.position.count; i++, points++) {
            placed(i, at).project(camera)
            most = Math.max(most, Math.abs(at.x), Math.abs(at.y))
          }
        })
        if (!points || most > .9) cut.push(`${shape}, ${value || 'each in turn'}: ${points ? most.toFixed(2) : 'nobody'}`)
      }
    }
    // Half a picture is 1, and a tenth of it stays free.
    expect(cut).toEqual([])
  }, 60_000)

  // The stand moves the animal's world. A buck there once took the ground for eleven metres over its head, held its
  // mouth up to it and threw its face round from one frame to the next.
  it.each(ANIMALS.filter(animal => animal.id === 'deer-buck'))('$name grazes with its mouth and its feet on the ground of its own world', async animal => {
    const model = await standAnimal(animal)
    stood.push(model)
    const { sampler } = groundOf(animal.world)
    const [pose] = model.choices!()
    expect(pose.options.map(each => each.value)).toContain('grazing')
    pose.set('grazing')
    const root = model.object.getObjectByName(animal.body)!, head = root.getObjectByName('Poll')!, bones = new Set<THREE.Object3D>()
    head.traverse(bone => bones.add(bone))
    let world: THREE.Object3D = root
    while (world.parent && world.parent.parent?.parent !== model.object) world = world.parent
    const at = new THREE.Vector3()
    for (let frame = 0; frame < 120; frame++) {
      model.update!(1 / 60)
      if (frame % 15) continue
      model.object.updateMatrixWorld(true)
      const into = world.matrixWorld.clone().invert()
      let mouth = Infinity, foot = Infinity
      model.object.traverse(node => {
        const mesh = node as THREE.SkinnedMesh
        if (!mesh.isSkinnedMesh || !seen(mesh) || !mesh.name.startsWith(`${animal.body}, `)) return
        const placed = skinPlacer(mesh, into), { skinIndex } = mesh.geometry.attributes
        for (let i = 0; i < skinIndex.count; i++) {
          placed(i, at)
          const over = at.y - sampler.heightAt(at.x, at.z)
          if (bones.has(mesh.skeleton.bones[skinIndex.getX(i)])) mouth = Math.min(mouth, over)
          else foot = Math.min(foot, over)
        }
      })
      expect(Math.abs(foot), `a hoof, frame ${frame}`).toBeLessThan(.06)
      expect(Math.abs(mouth), `the mouth, frame ${frame}`).toBeLessThan(.1)
    }
  })
})
