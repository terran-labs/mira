import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { initPhysics } from '../../src/core/physics'
import { Jet, jetStall } from '../../src/vehicles/Jet'
import { GameJet } from '../../src/vehicles/jetgen/GameJet'
import { NextJet } from '../../src/vehicles/jetgen/NextJet'
import { MK2_FITTINGS, SHIPPED_JET } from '../../src/vehicles/jetgen/shipped'
import { boomSkin, readFins } from '../../src/vehicles/jetgen/TailFold'
import { jetTailFold, jetTailFoldTime, stepTailFold, tailFoldWanted, TAIL_STOW_SPEED, TAIL_UNFOLD_SPEED, type TailFoldQuery } from '../../src/vehicles/jetgen/tailFoldState'
import { harness } from './harness'

/**
 * The jet's folding tail ring (issue #287, src/vehicles/jetgen/TailFold.ts), behind the
 * `jet.tailFold` preview setting. What must stay true:
 *  - off, the jet is the shipped jet: nothing of the fold is built;
 *  - unfolded, a folding jet fills exactly the space the shipped one does;
 *  - the fold is finite and continuous all the way, the four corner torpedoes never move, and
 *    stowed nothing else of the ring is on show;
 *  - it adds no draw at any detail level;
 *  - it is a look: a folding jet flies exactly as one without it.
 */
const saved = { fold: jetTailFold.value, time: jetTailFoldTime.value }
afterEach(() => { jetTailFold.value = saved.fold; jetTailFoldTime.value = saved.time })

const DETAIL = .6
const bounds = (o: THREE.Object3D) => { o.updateMatrixWorld(true); return new THREE.Box3().setFromObject(o, true) }
const folding = () => new NextJet(SHIPPED_JET, DETAIL, { tail: true })

describe('jet tail fold: when it stows', () => {
  const query = (o: Partial<TailFoldQuery>): TailFoldQuery => ({ hover: false, zorbed: false, speed: 0, stall: jetStall.value, gearDown: false, submerged: false, stowed: false, ...o })
  const slow = () => jetStall.value * TAIL_STOW_SPEED * .5, fast = () => jetStall.value * TAIL_UNFOLD_SPEED * 1.5

  it('is enabled by default', () => {
    expect(jetTailFold.def.default).toBe(1)
    // The suite runs on the production channel: the shipped value is what a release ships.
    expect(saved.fold).toBe(1)
    expect(tailFoldWanted(query({ hover: true }))).toBe(true)
  })

  it('goes flight, hover, under water and back to flight', () => {
    jetTailFold.value = 1
    // Flying, gear up: out.
    expect(tailFoldWanted(query({ speed: fast() }))).toBe(false)
    // Hover mode, at any speed: stowed.
    expect(tailFoldWanted(query({ hover: true, speed: fast() }))).toBe(true)
    expect(tailFoldWanted(query({ hover: true }))).toBe(true)
    // Submersion stows the tail in either mode. Above the surface, the gear rule still applies.
    expect(tailFoldWanted(query({ submerged: true, speed: slow() }))).toBe(true)
    expect(tailFoldWanted(query({ gearDown: true, speed: slow() }))).toBe(true)
    expect(tailFoldWanted(query({ submerged: true, speed: fast() }))).toBe(true)
    expect(tailFoldWanted(query({ hover: true, submerged: true, speed: fast() }))).toBe(true)
    expect(tailFoldWanted(query({ speed: slow() }))).toBe(false)
    // Inside a zorb ball every mechanism rests.
    expect(tailFoldWanted(query({ zorbed: true, speed: fast() }))).toBe(true)
    // Accelerating away: it stays stowed through the band between the two speeds, then comes out.
    const between = jetStall.value * (TAIL_STOW_SPEED + TAIL_UNFOLD_SPEED) / 2
    expect(tailFoldWanted(query({ gearDown: true, speed: between, stowed: true }))).toBe(true)
    expect(tailFoldWanted(query({ gearDown: true, speed: between, stowed: false }))).toBe(false)
    expect(tailFoldWanted(query({ gearDown: true, speed: fast(), stowed: true }))).toBe(false)
  })

  it('omits the ring panels from a distant submerged jet and restores them in air', () => {
    jetTailFold.value = 1
    const model = new GameJet()
    try {
      model.setLevel(2)
      const full = model.far.geometry
      // Shoot through an upper panel, well above the cockpit and boom struts.
      const ray = new THREE.Raycaster(new THREE.Vector3(.32, .815, 8), new THREE.Vector3(0, 0, -1))
      expect(ray.intersectObject(model.far).length).toBeGreaterThan(0)
      model.update(0, 1, undefined, false, undefined, false, { pitch: 0, rollYaw: 0, lift: 0, submerged: true }, 0, 1)
      expect(ray.intersectObject(model.far)).toHaveLength(0)
      expect(model.far.geometry.index).toBe(full.index)
      model.update(0, 1, undefined, false)
      expect(model.far.geometry).toBe(full)
    } finally { model.dispose() }
  })

  it('never jumps, turns back from anywhere and starts at its goal', () => {
    jetTailFoldTime.value = 1
    expect(stepTailFold(NaN, true, 1 / 60)).toBe(1)
    expect(stepTailFold(NaN, false, 1 / 60)).toBe(0)
    let fold = 0, last = 0
    const run = (stow: boolean, frames: number) => {
      for (let i = 0; i < frames; i++) {
        fold = stepTailFold(fold, stow, 1 / 60)
        expect(Math.abs(fold - last)).toBeLessThanOrEqual(1 / 60 + 1e-9)
        expect(fold).toBeGreaterThanOrEqual(0); expect(fold).toBeLessThanOrEqual(1)
        last = fold
      }
    }
    run(true, 20); expect(fold).toBeGreaterThan(0); expect(fold).toBeLessThan(1)
    run(false, 5); run(true, 90); expect(fold).toBe(1)
    run(false, 90); expect(fold).toBe(0)
    // A stalled or broken clock moves nothing and breaks nothing.
    expect(stepTailFold(.5, true, 0)).toBe(.5)
    expect(stepTailFold(.5, true, NaN)).toBe(.5)
    // A long frame moves it a tenth of a second's worth at most.
    expect(stepTailFold(0, true, 5)).toBeCloseTo(.1, 9)
  })
})

describe('jet tail fold: the ring', () => {
  it('unfolded, fills exactly the space the shipped jet does', () => {
    const shipped = bounds(new NextJet(SHIPPED_JET, DETAIL).object), jet = folding()
    const box = bounds(jet.object)
    for (const axis of ['x', 'y', 'z'] as const) {
      expect(box.min[axis]).toBeCloseTo(shipped.min[axis], 5)
      expect(box.max[axis]).toBeCloseTo(shipped.max[axis], 5)
    }
    expect(jet.tail!.shownNames()).toHaveLength(14)
  })

  it('stays finite all the way, keeps the corner torpedoes and stows everything else', () => {
    const shipped = bounds(new NextJet(SHIPPED_JET, DETAIL).object), jet = folding(), tail = jet.tail!
    for (let i = 1; i <= 200; i++) {
      jet.setTailFold(i / 200)
      expect(tail.matrices().every(Number.isFinite), `at ${i / 2} %`).toBe(true)
    }
    expect(tail.shownNames()).toEqual([])
    // What is left is the fins and the four corner torpedoes: lower and shallower than the ring.
    const stowed = bounds(jet.object)
    expect(stowed.max.y).toBeLessThan(shipped.max.y - .3)
    expect(stowed.min.y).toBeGreaterThan(shipped.min.y + .3)
    // The corner torpedoes are part of the fixed body: still there, at the ring's full width.
    expect(stowed.max.x).toBeCloseTo(shipped.max.x, 5)
    // Nothing of the fold ever leaves the space the unfolded ring takes.
    for (let i = 0; i <= 50; i++) {
      jet.setTailFold(i / 50)
      const box = bounds(tail.object)
      if (box.isEmpty()) continue
      for (const axis of ['x', 'y', 'z'] as const) {
        expect(box.min[axis], `${axis} at ${i * 2} %`).toBeGreaterThanOrEqual(shipped.min[axis] - 1e-4)
        expect(box.max[axis], `${axis} at ${i * 2} %`).toBeLessThanOrEqual(shipped.max[axis] + 1e-4)
      }
    }
    // And back out: the unfolded pose is the built one again.
    jet.setTailFold(0)
    const identity = new THREE.Matrix4().elements
    tail.matrices().forEach((v, k) => expect(v).toBe(identity[k % 16]))
  })

  it('sends the top torpedo left and down and the bottom one right and up, seen from behind', () => {
    const jet = folding(), part = (name: string) => jet.object.getObjectByName(name)!
    jet.setTailFold(.4)
    const top = part('tail-nt').matrix.elements, bottom = part('tail-nb').matrix.elements
    expect(top[12]).toBeLessThan(-.1); expect(top[13]).toBeLessThan(-.05)
    expect(bottom[12]).toBeGreaterThan(.1); expect(bottom[13]).toBeGreaterThan(.05)
  })

  it('slides each side column whole: the right one up into its upper corner, the left one down', () => {
    const jet = folding(), part = (name: string) => jet.object.getObjectByName(name)!
    const whole = bounds(part('tail-fl1-R')).union(bounds(part('tail-fl2-R'))), foot = whole.min.y, top = whole.max.y
    const span = (name: string) => { const box = bounds(part(name)); return [box.min.y, box.max.y] }
    for (const fold of [.4, .5, .6, .7, .8]) {
      jet.setTailFold(fold)
      // Right column: its two halves still meet, its foot has left the lower corner and its head stops at the upper one.
      const [lowR, midR] = span('tail-fl1-R'), headR = part('tail-fl2-R').visible ? span('tail-fl2-R') : [midR, midR]
      expect(headR[0]).toBeCloseTo(midR, 4)
      expect(lowR).toBeGreaterThan(foot + .02)
      expect(headR[1]).toBeLessThanOrEqual(top + 1e-4)
      // Left column: the mirror of that, downward.
      const [midL, highL] = span('tail-fl2-L'), footL = part('tail-fl1-L').visible ? span('tail-fl1-L') : [midL, midL]
      expect(footL[1]).toBeCloseTo(midL, 4)
      expect(highL).toBeLessThan(top - .02)
      expect(footL[0]).toBeGreaterThanOrEqual(foot - 1e-4)
    }
  })

  it('starts the fins on the booms’ skin, clear of the boom thrusters’ throats', () => {
    const { fins, boom } = readFins(SHIPPED_JET), nozzle = MK2_FITTINGS.nozzles[1]
    for (const [root] of fins) {
      // Along the whole chord the root is on or under the skin, so no gap shows...
      for (let i = 0; i <= 10; i++) expect(boomSkin(boom, root[0], root[1], root[2] + root[3] * i / 10)).toBeLessThanOrEqual(1)
      // ...and it stays outside the nozzle's lip radius, so nothing stands in the open throat.
      expect(Math.hypot(root[0] - boom.x, root[1] - nozzle.y)).toBeGreaterThanOrEqual(nozzle.r)
    }
  })

  it('centres and locks the ring’s control surfaces as a fold begins', () => {
    const jet = folding(), flap = jet.object.getObjectByName('tail-ua1-R-flap')!
    jet.setControls(1, 0, 0)
    expect(Math.abs(flap.quaternion.w)).toBeLessThan(1 - 1e-4)
    jet.setTailFold(.5)
    expect(Math.abs(flap.quaternion.w)).toBeCloseTo(1, 9)
    jet.setTailFold(0)
    expect(Math.abs(flap.quaternion.w)).toBeLessThan(1 - 1e-4)
  })
})

describe('jet tail fold: in the game', () => {
  const draws = (root: THREE.Object3D) => { let n = 0; root.traverseVisible(o => { if (o instanceof THREE.Mesh) n++ }); return n }
  const finite = (root: THREE.Object3D) => {
    root.traverseVisible(o => { if (o instanceof THREE.Mesh) for (const a of ['position', 'normal']) expect(Array.from(o.geometry.attributes[a].array).every(Number.isFinite)).toBe(true) })
  }

  it('off, builds the fixed tail', () => {
    jetTailFold.value = 0
    const jet = new GameJet()
    expect(jet.foldable).toBe(false)
    expect(jet.near.tail).toBeUndefined(); expect(jet.medium(0).tail).toBeUndefined()
    expect(jet.near.object.getObjectByName('jet-tail-fold')).toBeUndefined()
    // Asking it to fold changes nothing.
    const before = Array.from((jet.near.object.getObjectByName('jet-flap-batch') as THREE.Mesh).geometry.attributes.position.array)
    jet.update(0, .5, undefined, true, undefined, false, undefined, 0, 1)
    expect(Array.from((jet.near.object.getObjectByName('jet-flap-batch') as THREE.Mesh).geometry.attributes.position.array)).toEqual(before)
    jet.dispose()
  })

  it('adds no draw at any detail level, folded or not, and stays finite', () => {
    const plain = new GameJet()
    jetTailFold.value = 1
    const jet = new GameJet()
    expect(jet.foldable).toBe(true)
    for (const gear of [0, 1]) for (const level of [0, 1, 2] as const) {
      plain.update(gear, .5, undefined, gear >= .5); plain.setLevel(level)
      for (const fold of [0, .37, 1]) {
        jet.update(gear, .5, undefined, gear >= .5, undefined, false, undefined, 0, fold); jet.setLevel(level)
        expect(draws(jet.object), `gear ${gear}, level ${level}, fold ${fold}`).toBe(draws(plain.object))
        finite(jet.object)
      }
    }
    // Close up, what is drawn (the batches, not their hidden handles): unfolded, the ring's
    // panels reach as high and as low as the shipped ring's surfaces; stowed, they are drawn
    // collapsed and the two moving torpedoes with them.
    const drawn = (model: GameJet, name: string) => {
      const p = (model.near.object.getObjectByName(name) as THREE.Mesh).geometry.attributes.position
      let low = Infinity, high = -Infinity
      for (let i = 0; i < p.count; i++) { low = Math.min(low, p.getY(i)); high = Math.max(high, p.getY(i)) }
      return { low, high }
    }
    const shipped = bounds(new NextJet(SHIPPED_JET, DETAIL).object)
    jet.update(0, .5, undefined, false, undefined, false, undefined, 0, 0); jet.setLevel(0)
    const open = drawn(jet, 'jet-flap-batch'), nodes = drawn(jet, 'jet-nozzle-batch')
    expect(nodes.high).toBeCloseTo(shipped.max.y, 4); expect(nodes.low).toBeCloseTo(shipped.min.y, 4)
    expect(open.high).toBeGreaterThan(shipped.max.y - .15); expect(open.low).toBeLessThan(shipped.min.y + .15)
    jet.update(0, .5, undefined, true, undefined, false, undefined, 0, 1)
    const stowed = drawn(jet, 'jet-flap-batch'), seated = drawn(jet, 'jet-nozzle-batch')
    expect(stowed.high).toBe(0); expect(stowed.low).toBe(0)
    expect(seated.high).toBeLessThan(shipped.max.y - .3); expect(seated.low).toBeGreaterThan(shipped.min.y + .3)
    // The ring's parts take the names of nothing: the shared shading keys materials by mesh name,
    // so a named part would wear a material of its own and be built when another jet arrives.
    jet.near.tail!.object.traverse(o => { if (o instanceof THREE.Mesh) expect(o.name).toBe('') })
    plain.dispose(); jet.dispose()
  })
})

describe('jet tail fold: the vehicle', () => {
  beforeAll(initPhysics)

  /** Hover, then flight at full throttle, then hover again: the jet's state after each step. */
  const fly = () => {
    const h = harness(), v = new Jet(h.game, h.terrain, new THREE.Vector3(0, 60, 0))
    v.isLocal = true
    const track: number[] = [], folds: number[] = []
    const phase = (special: boolean, throttle: number, steps: number) => {
      h.game.input.state.special = special; h.game.input.state.z = throttle
      for (let i = 0; i < steps; i++) {
        h.step(v); v.update(1 / 60, 1)
        const p = v.body.translation(), q = v.body.rotation(), l = v.body.linvel()
        track.push(p.x, p.y, p.z, q.x, q.y, q.z, q.w, l.x, l.y, l.z)
        folds.push(v.tailFoldAmount)
      }
    }
    phase(false, 0, 60); phase(true, 1, 240); phase(false, 0, 120)
    const colliders = v.body.numColliders()
    v.dispose(); h.world.free()
    return { track, folds, colliders }
  }

  it('flies exactly as a jet without the fold, and folds with the mode', () => {
    jetTailFold.value = 0
    const plain = fly()
    expect(plain.folds.every(f => f === 0)).toBe(true)
    jetTailFold.value = 1
    const folding = fly()
    // A look only: the same colliders and, step for step, the same motion.
    expect(folding.colliders).toBe(plain.colliders)
    expect(folding.track.every(Number.isFinite)).toBe(true)
    expect(folding.track).toEqual(plain.track)
    const { folds } = folding
    // It appears hovering with its tail already stowed, and stays so.
    expect(folds.slice(0, 60).every(f => f === 1)).toBe(true)
    // Flight: it comes out smoothly and is fully out well within the phase.
    for (let i = 1; i < folds.length; i++) expect(Math.abs(folds[i] - folds[i - 1])).toBeLessThanOrEqual(1 / 60 / jetTailFoldTime.value + 1e-9)
    expect(folds[60]).toBeLessThan(1)
    expect(folds[299]).toBe(0)
    // Hover again: stowed again by the end.
    expect(folds[folds.length - 1]).toBe(1)
  })

  it('stows a fast flight-mode jet under water and brings the tail out as it leaves', () => {
    jetTailFold.value = 1
    const h = harness()
    let surface = 100
    Object.assign(h.terrain, { liquidKindAt: () => 'water', liquidHeightAt: () => surface })
    const v = new Jet(h.game, h.terrain, new THREE.Vector3(0, 60, 0))
    v.isLocal = false; v.input.special = true
    v.body.setLinvel({ x: 0, y: 0, z: -2 * jetStall.value }, true)
    for (let i = 0; i < 30; i++) v.update(1 / 60, 1)
    expect(v.tailFoldAmount).toBe(1)
    // The water gone from over it, gear up and in flight mode: out it comes.
    surface = -100
    for (let i = 0; i < 200; i++) v.update(1 / 60, 1)
    expect(v.tailFoldAmount).toBe(0)
    v.dispose(); h.world.free()
  })
})
