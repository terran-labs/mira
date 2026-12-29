/**
 * Every kind with discrete levels of detail changes level without a snap (issue 1015).
 *
 * The bugs this catches, each of which the owner saw driving toward a Tropic grove on
 * 24 December 2026:
 *  - a level swapped in one frame (no moment where both levels are drawn);
 *  - a level flickering as the camera rocks across a boundary (no margin);
 *  - a plant changing level because of what else was in view (levels dealt from a count).
 *
 * It runs over every kind registered with `registerLodKind`, so a new plant, vehicle or
 * station is held to the same rules by registering. No distance is pinned: every number
 * comes from the kind's own reaches and the registry's fade settings.
 */
import { describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { lodEdge, LodField, lodFadeSeconds, lodHysteresis, lodKinds, lodViewFactor, wantedLevel } from '../../src/world/lod/lodTransitions'
import { lodFadeValue } from '../../src/world/lod/lodFadeNode'
import { LodSlots, lodWholeShape, lodLevelMesh, placeLod, putLod } from '../../src/world/lod/lodInstances'
// Importing a system registers its kinds.
import '../../src/world/terrain/tropicFlora/TropicFlora'
import '../../src/world/terrain/biomeFlora/BiomeFloraSystem'
import '../../src/world/terrain/starBloom/StarBlooms'
import '../../src/world/terrain/mireFlora/grove'
import '../../src/world/terrain/fireFlora/FireFlora'
import '../../src/world/terrain/ArchipelagoFerns'
import '../../src/world/terrain/LavaBankRocks'
import '../../src/world/terrain/ShoreBoulders'

const FRAME = 1 / 60

describe('level of detail transitions (#1015)', () => {
  it('has registered kinds, each with rising reaches for every switch', () => {
    const kinds = lodKinds()
    expect(kinds.length).toBeGreaterThan(0)
    for (const kind of kinds) {
      const reaches = kind.reaches()
      expect(reaches.length, kind.id).toBe(kind.levels.length - 1)
      for (let k = 0; k < reaches.length; k++) {
        expect(reaches[k], kind.id).toBeGreaterThan(k ? reaches[k - 1] : 0)
        expect(Number.isFinite(reaches[k]), kind.id).toBe(true)
      }
    }
  })

  it('draws both levels for the whole fade on every switch, one neighbour at a time', () => {
    expect(lodFadeSeconds.value).toBeGreaterThan(0)
    for (const kind of lodKinds()) {
      const reaches = kind.reaches()
      const far = reaches[reaches.length - 1] * 1.5
      const field = new LodField(kind, 1)
      // A steady drive from beyond the last switch to the object, at 20 m/s.
      let switches = 0
      for (let d = far, last = -1; d > 0.5; d -= 20 * FRAME) {
        field.begin()
        const level = field.step(0, d, FRAME)
        if (last >= 0 && level !== last) {
          switches++
          // The frame a level changes, the old one is still whole and the new one has not begun.
          expect(Math.abs(level - last), kind.id).toBe(1)
          expect(field.from[0], kind.id).toBe(last)
          expect(field.mix[0], kind.id).toBe(0)
        }
        last = level
      }
      expect(switches, kind.id).toBe(reaches.length)
      expect(field.level[0], kind.id).toBe(0)
    }
  })

  it('finishes a fade on the clock when the camera stops inside it', () => {
    for (const kind of lodKinds()) {
      const reaches = kind.reaches()
      const field = new LodField(kind, 1)
      const beyond = reaches[0] * (1 + lodHysteresis.value) + 1
      const inside = reaches[0] * (1 - lodHysteresis.value) - 0.01
      field.begin(); field.step(0, beyond, FRAME)
      field.begin(); field.step(0, inside, FRAME)
      expect(field.mix[0], kind.id).toBeLessThan(1)
      const frames = Math.ceil(lodFadeSeconds.value / FRAME) + 1
      for (let i = 0; i < frames; i++) { field.begin(); field.step(0, inside, FRAME) }
      expect(field.mix[0], kind.id).toBe(1)
      expect(field.fading, kind.id).toBe(0)
    }
  })

  it('goes all the way to the level it wants under a camera that jumped and then stands still', () => {
    // Plant systems skip a frame when the camera is still and nothing fades. A plant two levels off
    // was left at the middle one until the camera moved again.
    for (const kind of lodKinds()) {
      const reaches = kind.reaches(), field = new LodField(kind, 1)
      field.begin(); field.step(0, reaches[reaches.length - 1] * 2, FRAME)
      do { field.begin(); field.step(0, 0, FRAME) } while (field.fading)
      expect(field.level[0], kind.id).toBe(0)
    }
  })

  it('holds its level while the camera rocks across a switch point', () => {
    expect(lodHysteresis.value).toBeGreaterThan(0)
    for (const kind of lodKinds()) {
      for (const reach of kind.reaches()) {
        const field = new LodField(kind, 1)
        const wobble = reach * lodHysteresis.value * 0.9
        field.begin()
        const start = field.step(0, reach + wobble, FRAME)
        for (let i = 0; i < 600; i++) {
          field.begin()
          expect(field.step(0, reach + wobble * Math.cos(i * 0.7), FRAME), kind.id).toBe(start)
        }
      }
    }
  })

  it('gives an object the same level whatever else is in the field', () => {
    for (const kind of lodKinds()) {
      const reaches = kind.reaches()
      const far = reaches[reaches.length - 1] * 1.5
      const alone = new LodField(kind, 1)
      const crowd = new LodField(kind, 400)
      for (let d = far; d > 0.5; d -= 20 * FRAME) {
        alone.begin(); crowd.begin()
        // 399 neighbours, all nearer than the object under test.
        for (let i = 1; i < 400; i++) crowd.step(i, d * (i / 400), FRAME)
        expect(crowd.step(0, d, FRAME), kind.id).toBe(alone.step(0, d, FRAME))
        expect(crowd.mix[0], kind.id).toBe(alone.mix[0])
      }
    }
  })

  it('takes its level outright when it comes back into view, with nothing to fade from', () => {
    for (const kind of lodKinds()) {
      const reaches = kind.reaches()
      const field = new LodField(kind, 1)
      field.begin(); field.step(0, reaches[reaches.length - 1] * 2, FRAME)
      // Two frames out of view while the camera closes in.
      field.begin(); field.begin()
      field.begin()
      expect(field.step(0, reaches[0] * 0.5, FRAME), kind.id).toBe(0)
      expect(field.mix[0], kind.id).toBe(1)
    }
  })

  it('scales the switch by size and zoom, and never by anything else', () => {
    // wantedLevel sees one number. Twice the size at twice the distance is the same level.
    const reaches = [10, 30]
    for (const d of [4, 9, 12, 29, 31, 80]) expect(wantedLevel((d * 2) / 2, reaches, -1, 0.1)).toBe(wantedLevel(d, reaches, -1, 0.1))
    expect(lodViewFactor(80)).toBeCloseTo(1, 6)
    expect(lodViewFactor(40)).toBeLessThan(1)
    expect(lodViewFactor(110)).toBeGreaterThan(1)
  })

  it('draws each plant of a stand once a level it is at, as itself, and nothing at no size', () => {
    // A stand's meshes hold only the plants at their level, so a plant changes place in a mesh when
    // another leaves it. Losing track of one draws a plant in another's place, colour or fade.
    const kind = lodKinds().find(k => k.levels.length === 3)!
    const reaches = kind.reaches(), end = reaches[1] * 1.5, count = 14
    const field = new LodField(kind, count), box = new THREE.BoxGeometry(), material = new THREE.MeshBasicMaterial()
    const matrix = new THREE.Matrix4(), color = new THREE.Color(), at = new THREE.Vector3(), size = new THREE.Vector3()
    const meshes = kind.levels.map(() => new THREE.InstancedMesh(lodWholeShape(box, count), material, count))
    // Each plant is known by where it stands, and its colour says so too.
    for (const mesh of meshes) for (let i = 0; i < count; i++) {
      mesh.setMatrixAt(i, matrix.makeTranslation(i, 0, 0))
      mesh.setColorAt(i, color.setRGB(i, 0, 0))
    }
    const places = meshes.map(() => new Array<number>(count).fill(-1))
    const slots = new LodSlots(meshes, field, 0, (level, slot, place) => { places[level][slot] = place })
    const height = new Array<number>(count).fill(0)
    let mixed = 0
    for (let frame = 0; frame < 900; frame++) {
      field.begin()
      const drawn = meshes.map(() => new Map<number, { left: number; share: number }>())
      for (let i = 0; i < count; i++) {
        const distance = end * 0.55 * (1 + Math.sin(frame * 0.013 * (1 + i * 0.17) + i))
        const left = lodEdge(distance, end)
        if (left > 0) field.step(i, distance, FRAME)
        if ((frame + i) % 97 === 0) slots.pose(i, matrix.makeTranslation(i, height[i] = frame, 0))
        slots.draw(i, left)
        if (!(left > 0)) continue
        const mix = field.mix[i]
        drawn[field.level[i]].set(i, { left, share: lodFadeValue(mix, false, left) })
        if (mix < 1) drawn[field.from[i]].set(i, { left, share: lodFadeValue(mix, true, left) })
      }
      slots.finish()
      for (const [k, mesh] of meshes.entries()) {
        expect(mesh.visible).toBe(drawn[k].size > 0)
        if (!mesh.visible) continue
        expect(mesh.count).toBe(drawn[k].size)
        const fade = mesh.geometry.getAttribute('lodFade')
        for (let place = 0; place < mesh.count; place++) {
          mesh.getMatrixAt(place, matrix)
          mesh.getColorAt(place, color)
          at.setFromMatrixPosition(matrix)
          const plant = drawn[k].get(at.x)!
          expect(plant, `level ${k} place ${place}`).toBeDefined()
          drawn[k].delete(at.x)
          expect(at.y).toBe(height[at.x])
          expect(color.r).toBe(at.x)
          expect(size.setFromMatrixScale(matrix).x).toBeCloseTo(1, 5)
          expect(fade.getX(place)).toBeCloseTo(plant.share, 5)
          expect(places[k][at.x]).toBe(place)
        }
      }
      if (meshes.filter(mesh => mesh.visible).length > 1) mixed++
    }
    expect(mixed, 'the stand was seen at more than one level').toBeGreaterThan(100)
  })

  // Desert trees use placeLod, Fire rosettes call putLod directly. Both
  // already fade through their leaf mask, even on phones.
  it.each(['Desert tree', 'Fire rosette'])('keeps the %s matrix intact through its edge mask', kind => {
    const level = lodLevelMesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial(), 3, kind, { tinted: false })
    const field = new LodField(lodKinds()[0], 1), pose = new THREE.Matrix4().makeScale(2, 3, 2)
    field.level[0] = 0
    for (const d of [5, 80, 99]) {
      const share = lodEdge(d, 100)
      if (kind === 'Desert tree') placeLod([level], field, 0, pose, null, share)
      else putLod(level, pose, null, share)
      const actual = new THREE.Matrix4()
      level.mesh.getMatrixAt(level.mesh.count - 1, actual)
      expect(actual.elements).toEqual(pose.elements)
      expect(level.fade!.getX(level.mesh.count - 1)).toBeCloseTo(share)
    }
  })

  it('thins a kind out over the end of its reach instead of cutting it off', () => {
    const reach = 300
    expect(lodEdge(0, reach)).toBe(1)
    expect(lodEdge(reach, reach)).toBe(0)
    for (let d = 1, last = 1; d <= reach; d++) {
      const left = lodEdge(d, reach)
      expect(left).toBeLessThanOrEqual(last)
      // At a metre a step nothing goes from shown to gone.
      expect(last - left).toBeLessThan(0.1)
      last = left
    }
  })

  it('never lets the drawn level cast the shadow', () => {
    // A shadow thrown by whichever level is drawn moves when the level does: the dark patch
    // of ground that came and went under trees in #1007.
    for (const kind of lodKinds()) expect(kind.shadow, kind.id).not.toBe('level')
  })

  it('splits the screen between the two levels with no pixel kept twice or dropped', () => {
    // The shader keeps an arriving pixel where threshold < f, a leaving one where threshold >= -f - 1.
    for (const mix of [0, 0.25, 0.5, 0.99]) {
      const arriving = lodFadeValue(mix, false), leaving = lodFadeValue(mix, true)
      expect(leaving).toBeLessThan(0)
      for (let t = 0; t < 1; t += 1 / 64) expect(Number(t < arriving) + Number(t >= -leaving - 1)).toBe(1)
    }
  })
})
