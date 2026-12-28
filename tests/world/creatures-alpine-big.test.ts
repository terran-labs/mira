import { expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { ALPINE_SIERRA_SETTINGS } from '../../shared/alpineSierra'
import { wrapCoord, wrapDelta } from '../../shared/wrap'
import type { Game } from '../../src/core/Game'
import * as quality from '../../src/core/quality'
import { FIXED_DT, initPhysics } from '../../src/core/physics'
import { MiraBuggy } from '../../src/vehicles/MiraBuggy'
import { harness } from '../vehicles2/harness'
import { ALPINE_BIG_CAST } from '../../src/world/creatures/alpineBig'
import { blackBear, bearLegs, bearScale, elk } from '../../src/world/creatures/alpineBig/models'
import { applyCreaturePose } from '../../src/world/creatures/rig'
import { FaunaBatch } from '../../src/world/creatures/worldFauna/batch'
import { materials, randomStream } from '../../src/world/creatures/worldFauna/sculpt'
import { planValley } from '../../src/world/creatures/alpineBig/plan'
import { guardResidents, movingShield } from '../../src/world/creatures/alpineBig/guards'
import * as walking from '../../src/world/creatures/plan'
import { bearPose, elkPose, herdClock, newFrame, prepareBear } from '../../src/world/creatures/alpineBig/pose'
import { RIDE } from '../../src/world/creatures/alpineBig/ride'
import * as people from '../../src/world/people'
import { PLANETS } from '../../src/world/planetRecipes'
import { settingsForRecipe } from '../../src/world/planetMap'
import * as day from '../../src/world/sky/dayCycle'
import * as sky from '../../src/world/sky/hourWhere'
import { ALPINE_CROWN_RADIUS } from '../../src/world/terrain/alpineCanopy'
import { TREE_STRIDE } from '../../src/world/terrain/forest'
import { freshwaterLakesOf } from '../../src/world/terrain/forestLayout'
import { ROAD_FLAT_HALF } from '../../src/world/terrain/roadConstants'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { forEachWildlifeMark, wildlifeMarkSourceCount } from '../../src/world/wildlifeMarks'
import { wildlifeSourceCount } from '../../src/world/wildlifeRegistry'
import { sharedTerrain } from './sharedTerrain'
import { deerWorld } from './deerWorld'
import { besideValley } from '../../src/world/creatures/cast'
import { planBigfoot } from '../../src/world/creatures/bigfootTrail'
import { bodiesOverlap, planCreatures } from '../../src/world/creatures/plan'
import { homeIn, SIERRA_DEER_FAMILY } from '../../src/world/creatures/worldFauna/species'
import { newCreaturePose, creaturePose } from '../../src/world/creatures/pose'
import { creatureRoom, receiveCreatureEvent, resetCreatureEvents, setCreatureRoom } from '../../src/world/creatures/events'
import { CREATURE_PLANS, decodeCreatureEvent, encodeCreatureEvent, type CreatureEvent } from '../../shared/creatureEvents'
import { makeRoom } from '../../src/world/creatures/alpineBig/passing'
import { grovePassage } from '../../src/world/creatures/alpineBig/grovePassage'
import { meadowPassage } from '../../src/world/creatures/alpineBig/passage'
import { at } from '../../src/world/creatures/alpineBig/habitat'
import { slotsOf } from './skinSlots'
import { skinPlacer } from '../../src/world/creatures/worldFauna/skin'

function habitat(seed: number) {
  const alpine = PLANETS.find(p => p.id === 'alpine')!
  const settings = settingsForRecipe({ ...alpine, values: { ...alpine.values, ...ALPINE_SIERRA_SETTINGS } })
  const data = sharedTerrain(seed, settings)
  return { data, sampler: new HeightSampler(data) }
}

function finite(p: object) {
  for (const value of Object.values(p)) {
    if (typeof value === 'object') finite(value)
    if (typeof value === 'number' && !Number.isFinite(value)) throw Error('Nonfinite pose')
  }
}

for (const seed of [373048, 1, 4242, 90210]) {
  it('keeps full walking and play cycles clear with planted feet on Alpine ' + seed, () => {
    const ctx = habitat(seed), { data, sampler } = ctx
    const v = planValley(ctx, true)
    expect(v.sites.bears, 'tree beside safe ground').toBeDefined()
    expect(v.sites.elk, 'a meadow by the lake').toBeDefined()
    console.info('Elk meadow', seed, v.sites.elk)
    expect(planValley(ctx, true)).toEqual(v)
    const land = (x: number, z: number) => sampler.heightAt(x, z)
    const lakes = freshwaterLakesOf(data)
    const coord = (n: number) => Math.round((wrapCoord(n, data.size) + data.size * .5) / data.cell)
    function check(x: number, z: number) {
      const distance = (p: { x: number; z: number }) =>
        Math.hypot(wrapDelta(x, p.x, data.size), wrapDelta(z, p.z, data.size))
      if (!(data.roadDist[coord(z) * data.resolution + coord(x)] > ROAD_FLAT_HALF)) throw Error('On road')
      for (const pad of data.layout.spawns) if (distance(pad) < 26) throw Error('On pad')
      for (const base of data.spaceBases ?? []) {
        if (distance(base) < Math.max(base.footprintRadius, base.gradeRadius ?? 0)) throw Error('Inside base')
      }
      for (const lake of lakes) if (distance(lake) < lake.radius && land(x, z) < lake.elevation - .28) throw Error('Deep water')
    }
    v.plan.groups.forEach((group, g) => group.members.forEach((member, i) => {
      const frames = [newFrame(), newFrame()]
      const bear = g === v.bears
      for (let k = 0; k <= group.cycle * 20; k++) {
        const f = frames[k % 2], t = k / 20
        if (bear) bearPose(v, i, t, land, f)
        else elkPose(v, i, t, herdClock(t, 12, 0), land, f)
        finite(f)
        if (!bear && v.sites.elk!.browse && f.body.drink) throw Error('Drinking on a dry bank')
        const p = f.body, prev = frames[1 - k % 2].body
        check(p.x, p.z)
        if (k && Math.hypot(p.x - prev.x, p.y - prev.y, p.z - prev.z) > .3) {
          throw Error('Body jump at ' + [g, i, t, p.y, prev.y])
        }
        for (let n = 0; n < member.spec.species.legs.length; n++) {
          const foot = p.feet[n], last = prev.feet[n]
          check(foot.x, foot.z)
          if (k && foot.stance && last.stance && Math.hypot(foot.x - last.x, foot.y - last.y, foot.z - last.z) > .00001) {
            throw Error('Planted foot slid at ' + [g, i, t, n, foot.x, last.x])
          }
        }
      }
    }))
  })
}

for (const seed of [373048, 1, 4242, 90210]) {
  // Both faults were found in pictures: the family stood hidden under drooping fir boughs, and a
  // cub's front paws hung in the air while its mother leaned down to dig (#863).
  it('digs and plays under open sky with the cubs planted on her back on Alpine ' + seed, () => {
    const ctx = habitat(seed), { data } = ctx, v = planValley(ctx, true)
    const family = v.plan.groups[v.bears], den = family.stops[1]
    const land = (x: number, z: number) => ctx.sampler.heightAt(x, z)
    // Visitors used to lose all three bears under the same fir for the
    // entire rub. Check the cubs' actual prints, including the family's tree.
    const mother = newFrame(), cub = newFrame()
    let rub = 0
    while (rub < family.cycle && !mother.bear.scratch) bearPose(v, 0, ++rub, land, mother)
    expect(mother.bear.scratch).not.toBe(0)
    const site = v.sites.bears!
    expect(Math.hypot(mother.body.x-site.x, mother.body.z-site.z)).toBeLessThan(.001)
    const cubs = [newFrame(), newFrame()]
    cubs.forEach((f, i) => bearPose(v, i + 1, rub, land, f))
    for (let i = 0; i < data.trees.length; i += TREE_STRIDE) {
      const d = Math.hypot(wrapDelta(den.x, data.trees[i], data.size), wrapDelta(den.z, data.trees[i + 2], data.size))
      if (d < data.trees[i + 3] * ALPINE_CROWN_RADIUS && v.sites.bears!.tree.x !== data.trees[i]) throw Error('Tree over the bears')
      for (const { body } of cubs) {
        const gap = Math.hypot(wrapDelta(body.x, data.trees[i], data.size), wrapDelta(body.z, data.trees[i + 2], data.size))
        if (gap < data.trees[i + 3] * ALPINE_CROWN_RADIUS + 3) throw Error('Cub playing under the boughs')
      }
    }
    let stood = 0
    for (const i of [1, 2]) for (let k = 0; k < 139 * 10; k++) {
      const t = k / 10
      bearPose(v, i, t, land, cub)
      if (cub.climb < 1 || cub.body.moving) continue
      bearPose(v, 0, t, land, mother)
      const m = mother.body
      for (const foot of cub.body.feet) {
        const ahead = (foot.x - m.x) * m.hx + (foot.z - m.z) * m.hz
        // The two on top of her. The ones he lays on her flanks as he lies down are lower.
        const aside = (foot.z - m.z) * m.hx - (foot.x - m.x) * m.hz
        if (!foot.stance || !foot.face || Math.abs(ahead) > .4 || Math.abs(aside) > .12) continue
        // The hips' height, the trunk's tilt and the depth of her back above them.
        const back = m.y + .67 + ahead * Math.tan(m.pitch) + .28
        if (Math.abs(foot.y - back) > .06) throw Error('Paw off her back by ' + (foot.y - back).toFixed(3) + ' at ' + t)
        stood++
      }
    }
    expect(stood).toBeGreaterThan(100)
  })
}

// The paw targets moved smoothly while the visible elbow crossed the whole
// chest in one frame. Follow the joints after the coat has been posed.
it('keeps both cubs’ elbows and knees on their own side of the fold during the ride', () => {
  const ctx = habitat(373048), v = planValley(ctx, true), group = v.plan.groups[v.bears]
  const land = (x: number, z: number) => ctx.sampler.heightAt(x, z)
  const palette = materials(false), batch = new FaunaBatch(), scene = new THREE.Group(), root = new THREE.Group()
  scene.add(root)
  const cub = blackBear({ batch, palette, random: randomStream(373048), mobile: false }, root, 'cub')
  const joints = ['Forearm', 'Shin'].flatMap(name => root.getObjectsByProperty('name', name))
  const frame = newFrame(), at = new THREE.Vector3()
  try {
    batch.build(scene, palette.fur, palette.polished, false)
    expect(joints).toHaveLength(4)
    for (const i of [1, 2]) {
      const actor = group.members[i], leg = actor.legs[2]
      const start = leg.start + leg.pre + leg.move + leg.post + RIDE.waits - group.phase
      const last = joints.map(() => new THREE.Vector3())
      for (let k = 0; k <= RIDE.takes * 240; k++) {
        bearPose(v, i, start + k / 240, land, frame)
        applyCreaturePose(cub.rig, actor, frame.body)
        cub.pose(frame.bear)
        for (const [j, joint] of joints.entries()) {
          joint.getWorldPosition(at)
          if (k && at.distanceTo(last[j]) > actor.spec.scale * bearLegs[j].upper / 2) {
            throw Error(`Cub ${i} ${joint.name} jumped half a limb in 1/240 second at ${k / 240} s`)
          }
          last[j].copy(at)
        }
      }
    }
  } finally {
    batch.dispose()
    palette.dispose()
  }
})

// The cub's elbow used to cross its chest in one frame, even with a continuous
// paw target. Follow the actual skin bones through the roll, climb and slide.
it('keeps both cubs folded continuously through their whole round', () => {
  const seed = 373048, ctx = habitat(seed), v = planValley(ctx, true), group = v.plan.groups[v.bears]
  const ground = (x: number, z: number) => ctx.sampler.heightAt(x, z)
  const palette = materials(false), batch = new FaunaBatch(), scene = new THREE.Group(), root = new THREE.Group()
  root.name = 'Cub'
  scene.add(root)
  const model = blackBear({ batch, palette, random: randomStream(seed), mobile: false }, root, 'cub')
  model.rig.tread = ground
  const frame = newFrame(), turn = new THREE.Quaternion(), pos = new THREE.Vector3(), scale = new THREE.Vector3()
  root.userData.stance = frame.body
  try {
    batch.build(scene, palette.fur, palette.polished, false)
    const coat = scene.children.find((m): m is THREE.SkinnedMesh =>
      m instanceof THREE.SkinnedMesh && m.name.startsWith(root.name + ','))
    const tracks = coat!.skeleton.bones.map(bone => ({
      bone, past: [0, 1, 2, 3].map(() => new THREE.Quaternion()), last: new THREE.Vector3(),
    }))
    const pads = tracks.filter(t => t.bone.name === 'Paw')
    expect(pads).toHaveLength(4)
    for (const i of [1, 2]) {
      const member = group.members[i], leg = member.legs[2]
      const start = leg.start + leg.pre + leg.move + leg.post + RIDE.waits
      const show = prepareBear(v, i, ground, model)
      const sample = (t: number) => {
        bearPose(v, i, t - group.phase, ground, frame)
        show(frame)
        root.updateMatrixWorld(true)
      }
      // One pass. Use the same frames for the two slower display intervals.
      const peak = () => ({ angle: 0, bone: tracks[0].bone, k: 0 })
      const peaks = [1, 2, 3].map(span => ({ span, round: peak(), roll: peak(), climb: peak(), release: peak() }))
      let lastRoll = -Infinity
      let contact = 0, planted = 0, print = -1, when = 0
      let step = 0, at = 0, paw = tracks[0].bone
      for (let k = 0; k <= 60 * group.cycle; k++) {
        sample(k / 60)
        if (frame.bear.roll) lastRoll = k
        const ride = k / 60 - start
        if (ride > 0 && ride < RIDE.takes) {
          for (const [j, { bone }] of pads.entries()) {
            const foot = frame.body.feet[j]
            if (!foot.stance) continue
            planted++
            pos.setFromMatrixPosition(bone.matrixWorld)
            const gap = Math.hypot(pos.x - foot.x, pos.y - foot.y, pos.z - foot.z)
            if (gap > contact) { contact = gap; print = j; when = ride }
          }
        }
        for (const { bone, past, last } of tracks) {
          bone.matrixWorld.decompose(pos, turn, scale)
          for (const { span, round, roll, climb, release } of peaks) if (k >= span) {
            const angle = past[(k - span) % 4].angleTo(turn)
            if (!Number.isFinite(angle)) throw Error('Invalid turn of ' + bone.name)
            if (angle > round.angle) Object.assign(round, { angle, bone, k })
            if (lastRoll >= k - span && angle > roll.angle) Object.assign(roll, { angle, bone, k })
            if (frame.climb && angle > climb.angle) Object.assign(climb, { angle, bone, k })
            if (ride >= 8.93 && ride - span / 60 <= 9.29 && angle > release.angle) Object.assign(release, { angle, bone, k })
          }
          past[k % 4].copy(turn)
          if (bone.name === 'Paw') {
            if (k && pos.distanceTo(last) > step) { step = pos.distanceTo(last); at = k; paw = bone }
            last.copy(pos)
          }
        }
      }
      console.info('Cub plants', i, planted, 'largest gap in mm', 1000 * contact, 'paw', print, 'at', when)
      expect.soft(planted).toBeGreaterThan(0)
      expect.soft(contact).toBeLessThanOrEqual(.0001)
      // A snap stays as large in one sixteenth of the time.
      const lastTurn = new THREE.Quaternion(), lastPos = new THREE.Vector3()
      for (const { span, round: { k, angle, bone }, roll, climb, release } of peaks) {
        console.info('Cub release', i, 60 / span, release.bone.name, release.k / 60 - start, THREE.MathUtils.radToDeg(release.angle))
        console.info('Cub roll', i, 60 / span, roll.bone.name, roll.k / 60, THREE.MathUtils.radToDeg(roll.angle))
        console.info('Cub climb', i, 60 / span, climb.bone.name, climb.k / 60 - start, THREE.MathUtils.radToDeg(climb.angle))
        let small = 0
        for (let j = 0; j <= 16; j++) {
          sample((k - span + span * j / 16) / 60)
          bone.matrixWorld.decompose(pos, turn, scale)
          if (j) small = Math.max(small, turn.angleTo(lastTurn))
          lastTurn.copy(turn)
        }
        const where = [i, 60 / span, bone.name, k / 60].join(' ')
        console.info('Cub turn', where, angle * 180 / Math.PI, 'sixteenth', small * 180 / Math.PI)
        // A quick swing travels only a fraction as far in a sixteenth
        // of the interval. An axis reversal survives subdivision intact.
        expect.soft(small, where).toBeLessThan(angle / 2)
      }
      let small = 0
      for (let j = 0; j <= 16; j++) {
        sample((at - 1 + j / 16) / 60)
        paw.getWorldPosition(pos)
        if (j) small = Math.max(small, pos.distanceTo(lastPos))
        lastPos.copy(pos)
      }
      console.info('Cub paw', i, at / 60, 'metres', step, 'sixteenth', small)
      expect.soft(small).toBeLessThan(step / 2)
    }
  } finally { batch.dispose(); palette.dispose() }
}, 20000)

it('keeps each cub paw on the same slope as it starts to slide off the mother', () => {
  const ctx = habitat(373048), v = planValley(ctx, true), group = v.plan.groups[v.bears]
  const land = (x: number, z: number) => ctx.sampler.heightAt(x, z)
  for (const i of [1, 2]) {
    const leg = group.members[i].legs[2]
    const t = leg.start + leg.pre + leg.move + leg.post + RIDE.waits + RIDE.slides - group.phase
    const before = newFrame(), after = newFrame()
    bearPose(v, i, t - 1e-6, land, before)
    bearPose(v, i, t + 1e-6, land, after)
    for (const [j, a] of before.body.feet.entries()) {
      const b = after.body.feet[j]
      expect(Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)).toBeLessThan(1e-5)
      expect(Math.hypot(a.face!.x - b.face!.x, a.face!.y - b.face!.y, a.face!.z - b.face!.z)).toBeLessThan(1e-5)
    }
  }
})

function gameAt(x: number) {
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
  camera.position.x = x
  const systems = new Set<{ precompileMeshes(): Iterable<THREE.Mesh> }>()
  return { scene, camera, isPaused: false, systems, add: systems.add.bind(systems), remove: systems.delete.bind(systems) }
}

it('takes the herd to the lake at dusk and keeps the calves on the meadow across the day boundary', () => {
  const ctx = habitat(373048), v = planValley(ctx, true)
  const land = (x: number, z: number) => ctx.sampler.heightAt(x, z)
  const f = newFrame(), next = newFrame()
  for (const duration of [360, 1020]) {
    const dusk = day.cyclePhaseFromSolarHour(18)
    const clock = (seconds: number) => herdClock(seconds, day.solarHourFromCyclePhase(dusk + seconds / duration), duration)
    for (let i = 0; i < v.plan.groups[v.elk].members.length; i++) {
      elkPose(v, i, 20, clock(20), land, f)
      expect(f.body.drink).toBeGreaterThan(0)
      elkPose(v, i, -61.001, clock(-61.001), land, f)
      elkPose(v, i, -60.999, clock(-60.999), land, next)
      expect(Math.hypot(f.body.x - next.body.x, f.body.z - next.body.z)).toBeLessThan(.02)
    }
  }
})

// Enclose all three coats in each bone's own frame. A point inside a box can't
// move farther than its fastest corner, and skin weights only average those moves.
function skinCorners(meshes: THREE.SkinnedMesh[]) {
  const boxes = new Map<THREE.Object3D, THREE.Box3>(), p = new THREE.Vector3()
  for (const mesh of meshes) {
    const { bones, boneInverses } = mesh.skeleton, { position } = mesh.geometry.attributes
    for (let i = 0; i < position.count; i++) for (const slot of slotsOf(mesh, i, true)) {
      const bone = bones[slot]
      if (!boxes.has(bone)) boxes.set(bone, new THREE.Box3())
      boxes.get(bone)!.expandByPoint(p.fromBufferAttribute(position, i).applyMatrix4(boneInverses[slot]))
    }
  }
  expect(boxes.size).toBeGreaterThan(0)
  return [...boxes].flatMap(([bone, { min, max }]) => Array.from({ length: 8 }, (_, i) => ({
    bone, last: new THREE.Vector3(),
    local: new THREE.Vector3(i & 1 ? min.x : max.x, i & 2 ? min.y : max.y, i & 4 ? min.z : max.z),
  })))
}

// A calf used to turn through a right angle in one frame when the meadow clock repeated.
it('keeps every elk facing and moving continuously through a day and repeated meadow laps', () => {
  const game = gameAt(0), duration = 240, hz = 60, dusk = day.cyclePhaseFromSolarHour(18)
  let t = 0, frame = 0
  const hour = () => day.solarHourFromCyclePhase(dusk + t / duration)
  vi.spyOn(people, 'worldVehicles').mockReturnValue([])
  vi.spyOn(day, 'dayNow').mockImplementation(() => t)
  vi.spyOn(day, 'effectiveDayLength').mockReturnValue(duration)
  vi.spyOn(sky, 'hourWhere').mockImplementation(hour)
  const cast = ALPINE_BIG_CAST.create({ ...habitat(373048), game: game as unknown as Game, liquidHeightAt: () => -Infinity })
  // The scene keeps ticking while we replay earlier moments on the herd's clock.
  function show(k: number) {
    t = k / hz
    cast.update(++frame / hz)
  }
  try {
    const { plan, elk } = cast.valley, group = plan.groups[elk]
    const top = game.scene.getObjectByName('Sierra elk')!, identity = new THREE.Matrix4()
    const p = new THREE.Vector3(), q = new THREE.Vector3()
    const { x, z } = group.stops[0]
    game.camera.position.set(x, cast.frames[elk][0].body.y + 2, z)
    const herd = cast.frames[elk].map(({ body }) => {
      const root = top.children.find(o => o.userData.stance === body)!
      const meshes = top.children.filter((m): m is THREE.SkinnedMesh =>
        m instanceof THREE.SkinnedMesh && m.name.startsWith(root.name + ','))
      return { root, body, meshes, corners: skinCorners(meshes), heading: new THREE.Vector2(),
        turn: { far: 0, k: 0 }, candidates: [] as { bound: number; k: number }[] }
    })
    // From dusk to dusk, including two complete replays between trips to water.
    let wraps = 0, previous = 0
    for (let k = 0; k <= duration * hz; k++) {
      show(k)
      const clock = herdClock(t, hour(), duration)
      if (clock < previous) wraps++
      previous = clock
      for (const { root, body, heading, turn, corners, candidates } of herd) {
        if (!root.visible) throw Error('Out of view: ' + root.name)
        root.updateMatrixWorld(true)
        const far = Math.hypot(body.hx - heading.x, body.hz - heading.y)
        if (k && far > turn.far) { turn.k = k; turn.far = far }
        heading.set(body.hx, body.hz)
        let bound = 0
        for (const { bone, local, last } of corners) {
          p.copy(local).applyMatrix4(bone.matrixWorld)
          bound = Math.max(bound, last.distanceToSquared(p))
          last.copy(p)
        }
        if (!Number.isFinite(bound + far)) throw Error('Invalid pose of ' + root.name)
        if (k) candidates.push({ bound: Math.sqrt(bound), k })
      }
    }
    expect(wraps, 'lake round and at least two meadow replays').toBeGreaterThanOrEqual(3)
    for (const { root, meshes, body, heading, turn, candidates } of herd) {
      // Measure actual vertices. Keep the two poses of each skeleton, not a copy of its coat.
      function replay(k: number, steps: number) {
        let skin = 0, face = 0
        let before: ReturnType<typeof skinPlacer>[] = []
        for (let j = 0; j <= steps; j++) {
          show(k - 1 + j / steps)
          root.updateMatrixWorld(true)
          const now = meshes.map(mesh => skinPlacer(mesh, identity))
          if (j) {
            face = Math.max(face, Math.hypot(body.hx - heading.x, body.hz - heading.y))
            for (let m = 0; m < meshes.length; m++) {
              const count = meshes[m].geometry.attributes.position.count
              for (let i = 0; i < count; i++) {
                skin = Math.max(skin, before[m](i, p).distanceToSquared(now[m](i, q)))
              }
            }
          }
          heading.set(body.hx, body.hz)
          before = now
        }
        return { skin: Math.sqrt(skin), face }
      }
      // Discard a frame only when no point in it can beat a vertex we already measured.
      let peak = { far: 0, k: 0 }
      for (const { k, bound } of candidates.sort((a, b) => b.bound - a.bound)) {
        if (bound <= peak.far) break
        const far = replay(k, 1).skin
        if (far > peak.far) peak = { far, k }
      }
      // Even a fast swing travels a fraction as far in a sixteenth of a frame. A cut does not.
      const step = replay(peak.k, 16).skin, twist = replay(turn.k, 16).face
      if (body === cast.frames[elk][0].body) {
        const window = Array.from({ length: 9 }, (_, j) => {
          const k = peak.k + j - 4, moved = replay(k, 1).skin
          return [k/hz, body.speed, body.feet[0].swing, body.feet[1].swing, moved].map(n => +n.toFixed(4))
        })
        console.info('Bull stride [second, speed, left, right, distance]', JSON.stringify(window))
      }
      console.info(root.name, 'skin at', peak.k / hz, 's', peak.far, 'm, sixteenth', step, 'm, turn fraction', twist / turn.far)
      expect.soft(step / peak.far, root.name + ' skin at ' + peak.k / hz).toBeLessThan(.5)
      expect.soft(twist / turn.far, root.name + ' heading at ' + turn.k / hz).toBeLessThan(.5)
    }
  } finally {
    cast.dispose()
    vi.restoreAllMocks()
  }
}, 30000)

// Check real skinned vertices, independently of the boxes used by the runtime.
function enclosed(top: THREE.Object3D, root: THREE.Object3D) {
  const { offsetX, offsetY, rx, ry, rz } = root.userData.shieldBounds
  const local = root.matrixWorld.clone().invert(), p = new THREE.Vector3()
  let vertices = 0
  for (const node of top.children) {
    const mesh = node as THREE.SkinnedMesh
    if (!mesh.isSkinnedMesh || !mesh.name.startsWith(root.name + ',')) continue
    const { position } = mesh.geometry.attributes, placed = skinPlacer(mesh, local)
    for (let i = 0; i < position.count; i++) {
      placed(i, p).multiplyScalar(root.scale.x)
      const q = ((p.x - offsetX) / rx) ** 2 + ((p.y - offsetY) / ry) ** 2 + (p.z / rz) ** 2
      if (!(q <= 1)) throw Error('Exposed ' + mesh.name)
    }
    vertices += position.count
  }
  expect(vertices).toBeGreaterThan(0)
}

// A paw can agree exactly with its target and still hover if the drawn back
// is lower. Find the distance from each pad's skin to the mother's triangles.
function padGaps(scene: THREE.Scene, level: string, i: number) {
  const coat = (name: string) => scene.getObjectByName('Black bear ' + name + ', ' + level + ' coat') as THREE.SkinnedMesh
  const mother = coat('adult 1'), cub = coat('cub ' + (i + 1)), world = new THREE.Matrix4()
  const back = skinPlacer(mother, world), paw = skinPlacer(cub, world)
  const vertices = Array.from({ length: mother.geometry.attributes.position.count }, (_, k) => back(k, new THREE.Vector3()))
  const indices = mother.geometry.index!.array, triangle = new THREE.Triangle(), hit = new THREE.Vector3()
  const pads = new Map<number, THREE.Vector3[]>()
  cub.skeleton.bones.forEach((b, slot) => { if (b.name === 'Paw') pads.set(slot, []) })
  expect(pads.size).toBe(4)
  for (let j = 0; j < cub.geometry.attributes.position.count; j++) {
    const slots = slotsOf(cub, j, true)
    if (slots.length === 1) pads.get(slots[0])?.push(paw(j, new THREE.Vector3()))
  }
  return [...pads].map(([slot, points]) => {
    const centre = cub.skeleton.bones[slot].getWorldPosition(new THREE.Vector3())
    const reach = Math.max(...points.map(p => centre.distanceTo(p)))
    let best = Infinity
    for (let k = 0; k < indices.length; k += 3) {
      triangle.set(vertices[indices[k]], vertices[indices[k+1]], vertices[indices[k+2]])
      if (triangle.closestPointToPoint(centre, hit).distanceTo(centre) > reach + best) continue
      for (const p of points) {
        const d = triangle.closestPointToPoint(p, hit).distanceTo(p)
        if (d < best) best = d
      }
    }
    return best
  })
}

it('keeps identical plans and positions across profiles, warms, pauses and releases every registration', () => {
  let t = 0
  const ctx = habitat(373048), a = gameAt(0), b = gameAt(700)
  const count = wildlifeSourceCount(), marks = wildlifeMarkSourceCount()
  expect(ALPINE_BIG_CAST.matches(ctx.data)).toBe(true)
  const profile = vi.spyOn(quality, 'resolvedQualityProfile')
  vi.spyOn(day, 'dayNow').mockImplementation(() => t)
  vi.spyOn(day, 'effectiveDayLength').mockReturnValue(0)
  const mount = (game: typeof a) => ALPINE_BIG_CAST.create({ ...ctx, game: game as unknown as Game, liquidHeightAt: () => -Infinity })
  const handles: ReturnType<typeof mount>[] = []
  try {
    profile.mockReturnValue('desktop')
    const desktop = mount(a)
    handles.push(desktop)
    profile.mockReturnValue('mobile')
    const phone = mount(b)
    handles.push(phone)
    expect(phone.valley).toEqual(desktop.valley)
    expect([...a.systems].flatMap(w => [...w.precompileMeshes()]).length).toBeGreaterThan(0)
    const kinds = new Set<string>()
    forEachWildlifeMark(mark => kinds.add(mark.kind))
    expect(kinds.has('elk')).toBe(true)
    expect(kinds.has('bear')).toBe(true)
    expect(desktop.whereabouts('black-bear', t)?.herd).toHaveLength(2)
    expect(desktop.whereabouts('elk', t)?.herd).toHaveLength(3)
    const top = a.scene.getObjectByName('Sierra elk')!
    let step = 0
    for (const [g, group] of desktop.valley.plan.groups.entries()) {
      for (let tick = 0; tick < group.cycle; tick += 2) {
        t = tick - group.phase
        const { x, z } = group.stops[0]
        a.camera.position.set(x, ctx.sampler.heightAt(x, z) + 2, z)
        desktop.update(++step)
        phone.update(step)
        expect(phone.frames).toEqual(desktop.frames)
        const roots = top.children.filter(o => o.userData.shieldBounds && o.name.startsWith(g === desktop.valley.bears ? 'Black bear' : 'Elk'))
        expect(roots.length).toBe(group.members.length)
        for (const root of roots) {
          expect(root.visible).toBe(true)
          enclosed(top, root)
        }
      }
    }
    // The cub is airborne in the side view at 1.035 s. He must be
    // moving onto her back and land there, forepaws first, on both screens.
    const { bears, plan } = desktop.valley, family = plan.groups[bears]
    for (const i of [1, 2]) {
      const leg = family.members[i].legs[2]
      const start = leg.start + leg.pre + leg.move + leg.post + RIDE.waits - family.phase
      let behind = Infinity
      for (const ride of [.96, 1.035, 1.155, 1.26, 1.36, 2.1]) {
        t = start + ride
        const p = family.stops[1]
        a.camera.position.set(p.x, ctx.sampler.heightAt(p.x,p.z) + 2, p.z)
        b.camera.position.copy(a.camera.position)
        desktop.update(++step)
        phone.update(step)
        const frames = desktop.frames[bears], mother = frames[0].body, cub = frames[i].body
        if (ride < 1.24) {
          const gap = (mother.x-cub.x)*mother.hx + (mother.z-cub.z)*mother.hz
          expect(gap).toBeLessThan(behind)
          behind = gap
          if (ride !== 1.035) continue
        }
        const planted = ride < 1.24 ? 0 : ride < 1.31 ? 2 : 4
        for (const game of [a, b]) for (const level of ['near', 'middle']) {
          const gaps = padGaps(game.scene, level, i)
          const label = [game === a ? 'desktop' : 'phone', level, i, ride].join(' ')
          console.info('Landing gaps mm', label, gaps.map(d => +(d * 1000).toFixed(2)))
          if (!planted) continue
          // At most half a pad deep, including the coarser middle rings.
          expect.soft(Math.max(...gaps.slice(0, planted)), label).toBeLessThan(bearLegs[0].ankle * bearScale.cub / 2)
        }
      }
    }
    const frozen = structuredClone(desktop.frames)
    t += 10
    desktop.update(step)
    expect(desktop.frames).toEqual(frozen)
    a.isPaused = true
    desktop.update(step + 1)
    expect(desktop.frames).toEqual(frozen)
  } finally {
    for (const h of handles) { h.dispose(); h.dispose() }
    vi.restoreAllMocks()
  }
  for (const game of [a, b]) {
    expect(game.scene.children).toHaveLength(0)
    expect(game.systems.size).toBe(0)
  }
  expect(wildlifeSourceCount()).toBe(count)
  expect(wildlifeMarkSourceCount()).toBe(marks)
})

// A room can be seen at several frame rates. No tick may put two bodies
// over one another, a hoof inside a trunk, or the herd across the redwood trail.
it('keeps the herd clear of the whole valley at every step', async () => {
  const ctx = habitat(373048), { world, frame, ground, open } = await deerWorld(373048)
  const deer = planCreatures(world, [homeIn(frame, SIERRA_DEER_FAMILY)])
  const clear = besideValley({ ...ctx, clear: world.clear }, deer.groups)
  const v = planValley({ ...ctx, clear }, true)
  const group = v.plan.groups[v.elk]
  expect(group, 'a meadow clear of the deer and lake rocks').toBeDefined()
  const reserved = besideValley({ ...ctx, clear }, v.plan.groups)
  const trail = planBigfoot({ ...ctx, clear: reserved })
  expect(trail, 'a walk for Bigfoot').toBeDefined()
  const walkers = [...group.members, ...deer.groups[0].members, trail!.member]
  const bears = v.plan.groups[v.bears].members.map(m => ({ frame: newFrame(), reach: .85 * m.spec.species.radius * m.spec.scale }))
  const tree = v.sites.bears!.tree
  const stem = Math.hypot(tree.x-v.sites.bears!.x, tree.z-v.sites.bears!.z) - .71
  const free = (x: number, z: number, r: number) => {
    const d = Math.hypot(x-tree.x, z-tree.z)
    // Within the crown of their rubbing tree test the stem, not the boughs.
    return d >= stem + r && (d < stem + 1.7 || open(x,z,r))
  }
  const bodies = walkers.map(m => newCreaturePose(m.spec.species.legs.length))
  const radii = walkers.map(({ spec }) => .85 * spec.species.radius * spec.scale)
  for (const hz of [20, 30, 60]) {
    for (let k = 0; k <= group.cycle * hz; k++) {
      const t = k / hz
      group.members.forEach((_, i) => creaturePose(v.plan, v.elk, i, t, ground, bodies[i]))
      deer.groups[0].members.forEach((_, i) => creaturePose(deer, 0, i, t, ground, bodies[group.members.length + i]))
      creaturePose(trail!.plan, 0, 0, t, ground, bodies[bodies.length - 1])
      bears.forEach(({ frame, reach }, i) => {
        bearPose(v, i, t, ground, frame)
        const p = frame.body
        for (let j = 0; j < i; j++) {
          // A cub climbing onto her back is intentional contact. Otherwise
          // the trunks (hips to shoulders) must stay apart as they pass.
          if (j === 0 && frame.climb) continue
          const b = bears[j].frame.body
          if (bodiesOverlap(p.x, p.z, p.hx, p.hz, .65 * reach, b.x, b.z, b.hx, b.hz, .65 * bears[j].reach)) {
            throw Error('Bears crossing one another at ' + [i, j, t, hz])
          }
        }
        if (!free(p.x, p.z, reach * .32) || p.feet.some(f => !free(f.x, f.z, .05))) {
          throw Error('Bear inside solid at ' + [i, t, hz])
        }
        bodies.forEach((b, j) => {
          if (bodiesOverlap(p.x, p.z, p.hx, p.hz, reach, b.x, b.z, b.hx, b.hz, radii[j])) {
            throw Error('Bear crossing another family at ' + [i, j, t, hz])
          }
        })
      })
      for (let i = 0; i < group.members.length; i++) {
        const a = bodies[i]
        if (!open(a.x, a.z, radii[i] * .32)) throw Error('Elk inside solid at ' + [i, t, hz])
        for (const f of a.feet) {
          if (!open(f.x, f.z, .05)) throw Error('Hoof inside solid at ' + [i, t, hz])
          if (f.stance && f.y < v.sites.elk!.water - .05) throw Error('Elk wading at ' + [i, t, hz])
        }
        for (let j = i + 1; j < bodies.length; j++) {
          const b = bodies[j]
          if (bodiesOverlap(a.x, a.z, a.hx, a.hz, radii[i], b.x, b.z, b.hx, b.hz, radii[j])) {
            throw Error('Animals crossing at ' + [i, j, t, hz])
          }
        }
      }
    }
  }
}, 20000)

// A car parked between the tree and the den must stop all three. A cub
// climbing where its mother would have stood is just as visible as a crossing.
for (const seed of [373048, 4242]) it('waits together for the car and resumes the same bear walk after reconnect on ' + seed, () => {
  const ctx = habitat(seed), v = planValley(ctx, true), group = v.plan.groups[v.bears]
  const ground = (x: number, z: number) => ctx.sampler.heightAt(x, z)
  const car = at(v.sites.bears!, 7.8), size = ctx.data.size
  const observer = () => grovePassage(group, ground, size)
  const lead = observer(), old = creatureRoom(), records: CreatureEvent[] = []
  const tracks = group.members.map(({ spec }) => ({ frame: newFrame(), radius: spec.species.radius * spec.scale,
    last: new THREE.Vector3(), peak: 0, clearance: Infinity }))
  const hz = 20, origin = group.cycle - group.phase
  let guest = observer(), poses = 0, shared = 0
  resetCreatureEvents()
  setCreatureRoom({ active: () => true, speaksFor: () => true, send(e) {
    const wire = decodeCreatureEvent(encodeCreatureEvent(e))!
    expect(wire.plan).toBe(CREATURE_PLANS.alpineBears)
    records.push(wire)
    receiveCreatureEvent(wire)
  } })
  try {
    for (let k = 0; k < 300 * hz; k++) {
      const s = k/hz, t = origin + s
      // One driver passes the tree, stops across the path and leaves.
      const side = Math.max(0, 31 - s, s - 44) * 4, speed = s < 31 ? -4 : s > 44 ? 4 : 0
      const site = v.sites.bears!, x = car.x - site.dz * side, z = car.z + site.dx * side
      const cars = side < 20 ? [{ id: 7, x, y: ground(x,z) + .6, z, hull: 1.5, vx: -site.dz*speed, vz: site.dx*speed }] : []
      const time = lead.advance(t, cars)
      if (s === 41 || s === 47) {
        resetCreatureEvents(records.filter(e => e.end > t))
        guest = observer()
      }
      const next = guest.advance(t, cars)
      if (Math.abs(next - time) > 1e-5) throw Error('Different walks at ' + [s, next, time])
      for (const [i, a] of tracks.entries()) {
        bearPose(v, i, time, ground, a.frame)
        const p = a.frame.body
        if (k) a.peak = Math.max(a.peak, Math.hypot(p.x-a.last.x, p.y-a.last.y, p.z-a.last.z))
        a.last.set(p.x,p.y,p.z)
        if (s >= 31 && s <= 44) {
          a.clearance = Math.min(a.clearance, Math.hypot(p.x-car.x, p.z-car.z) - a.radius - 1.5)
          poses++
        }
        if (s > 45 && a.frame.climb && p.y > ground(p.x,p.z)+.6) shared++
      }
    }
    console.info('Black bear walk', seed, poses, 'parked samples', tracks.map(a => [a.peak, a.clearance]), records.length, 'agreements')
    expect(records.length).toBeGreaterThan(0)
    expect(shared).toBeGreaterThan(0)
    for (const a of tracks) {
      expect(a.peak).toBeLessThan(.3)
      expect(a.clearance).toBeGreaterThan(0)
    }
  } finally {
    resetCreatureEvents()
    setCreatureRoom(old)
  }
})

// The fallback at the other end of the trail can itself contain a car.
it('opens on clear ground when both the meadow and the bank are occupied', () => {
  const ctx = habitat(373048), v = planValley(ctx), group = v.plan.groups[v.elk]
  const ground = (x: number, z: number) => ctx.sampler.heightAt(x, z)
  const bull = group.members[0], p = bull.legs[bull.legs.length - 1].path
  const cars = [0, p.n - 1].map(k => ({ id: k + 1, x: p.x[k], z: p.z[k], y: ground(p.x[k], p.z[k]) + .65, hull: 2.1 }))
  const route = meadowPassage(group, ground, ctx.data.size)
  const frames = group.members.map(() => newFrame())
  for (const t of [0, 12, 55, 83, 113]) {
    const path = route.advance(t, t, cars)
    frames.forEach((frame, i) => {
      elkPose(v, i, t, t, ground, frame, undefined, path)
      const { x, z } = frame.body, { spec } = group.members[i]
      const r = spec.scale * spec.species.radius
      for (const car of cars) expect(Math.hypot(car.x-x, car.z-z)).toBeGreaterThan(car.hull + r)
      for (let j = 0; j < i; j++) {
        const b = frames[j].body, s = group.members[j].spec
        expect(Math.hypot(b.x-x, b.z-z)).toBeGreaterThanOrEqual(r + s.scale * s.species.radius)
      }
    })
  }
})

// A harmless-looking end pose used to hide a jump between two clear
// places. Check the entire relative step against a parked or drifting hull.
it('keeps every elk within its gait and clear of cars, including across a room rejoin', () => {
  const ctx = habitat(373048), v = planValley(ctx), group = v.plan.groups[v.elk], site = v.sites.elk!
  const ground = (x: number, z: number) => ctx.sampler.heightAt(x, z)
  const clock = (t: number) => t % group.cycle
  const observer = () => ({ passing: makeRoom(group, clock, ground, ctx.data.size), frames: group.members.map(() => newFrame()) })
  const car = (along: number, side = 0, hull = 2.1, above = .65, id = 9) => {
    const { x, z } = at(site, along, side)
    return { x, y: ground(x,z) + above, z, hull, id, vx: 0, vz: 0 }
  }
  type Car = ReturnType<typeof car>
  const source = creatureRoom()
  const stats = group.members.map(m => ({
    // The actual straight legs plus the agreed walking pace in makeWay.
    // Planted turns use an angular clock and have no ground speed.
    top: Math.max(group.aside!.pace * Math.sqrt(m.spec.scale), ...m.legs.filter(l => !l.still).map(l => l.speed)),
    reach: Math.hypot(1, .32) * .85 * m.spec.species.radius * m.spec.scale,
    samples: 0, hits: 0, speedErrors: 0, steps: 0, peak: 0, atHz: 0, rate: 0, gap: Infinity,
  }))
  const failures = new Set<string>()
  let shared = 0, detours = 0
  try {
    for (const hz of [20, 30, 60]) {
      function replay(label: string, carsAt: (t: number) => Car[], compareAt: number[], detour = false) {
        const lead = observer(), returning = observer()
        const records: CreatureEvent[] = []
        const pending: CreatureEvent[] = []
        let driverHere = true
        let previous: Car[] = []
        resetCreatureEvents()
        setCreatureRoom({ active: () => true, speaksFor: () => driverHere, send: e => {
          const wire = decodeCreatureEvent(encodeCreatureEvent(e))!
          expect(wire.plan).toBe(CREATURE_PLANS.alpineElk)
          pending.push(wire)
        } })
        const draw = ({ passing, frames }: ReturnType<typeof observer>, t: number, cars: Car[]) => {
          const path = passing.advance(t, clock(t), cars)
          frames.forEach((frame, i) => {
            elkPose(v, i, t, clock(t), ground, frame, undefined, path)
            passing.apply(i, t, frame, cars, path)
          })
        }
        // Only the first animal is in the oncoming driver's line.
        let second: Car | undefined, leave = 0
        if (detour) {
          const frame = lead.frames[0]
          elkPose(v, 0, 1, 1, ground, frame)
          const { x, z, y, hx, hz } = frame.body
          const driver = { id: 9, x: x+38*hx, z: z+38*hz, y, vx: -5*hx, vz: -5*hz, hull: 1.2 }
          lead.passing.apply(0, 1, frame, [driver], lead.passing.advance(1, 1, [driver]))
          expect(pending).toHaveLength(1)
          const e = pending[0]
          leave = e.end + 1
          second = { id: 10, x: x + .3*(e.x/4-x), z: z + .3*(e.z/4-z), y, hull: .6, vx: 0, vz: 0 }
          const when = (e.start + e.end)/2
          compareAt = [when, e.end-.2, leave + 1/hz, leave + 2, leave + 4, leave + 9, 39]
          carsAt = t => t > when && t < leave ? [second!] : []
        }
        const checks = new Set(compareAt.map(t => Math.ceil(t*hz)))
        const before = group.members.map(() => ({ x: 0, z: 0 }))
        const start = detour ? hz : 0
        for (let k = start; k <= group.cycle * hz; k++) {
          const t = k/hz, cars = carsAt(t)
          for (const e of pending.splice(0)) {
            records.push(e)
            receiveCreatureEvent(e)
          }
          draw(lead, t, cars)
          if (checks.has(k)) {
            // A welcome contains the whole chain while its last record
            // is live. It has no car history or expired, unextended trips.
            const welcome: CreatureEvent[] = []
            for (const e of records.slice().reverse()) {
              if (e.end > t || welcome.some(next => next.after === e.start && next.member === e.member)) welcome.unshift(e)
            }
            driverHere = false
            for (const other of [observer(), returning]) {
              resetCreatureEvents(welcome)
              draw(other, t, cars)
              other.frames.forEach(({ body: p }, i) => {
                const q = lead.frames[i].body
                if (p.x !== q.x || p.z !== q.z || p.yaw !== q.yaw || JSON.stringify(p.feet) !== JSON.stringify(q.feet)) {
                  if (failures.size < 8) failures.add('rejoin ' + [label, i, hz, t, p.x, q.x])
                }
              })
              shared++
            }
            driverHere = true
          }
          lead.frames.forEach(({ body: p }, i) => {
            const s = stats[i], a = before[i]
            if (k === start) { a.x = p.x; a.z = p.z }
            const moved = Math.hypot(p.x-a.x, p.z-a.z)
            if (k > start) s.steps++
            if (moved > s.peak) { s.peak = moved; s.atHz = hz }
            s.rate = Math.max(s.rate, moved*hz)
            if (!(moved <= s.top/hz + 1e-8)) {
              if (!s.speedErrors++) failures.add('speed ' + [label, i, hz, t, moved*hz])
            }
            for (const car of cars) {
              if (Math.abs(car.y - ground(car.x,car.z)) > 4) continue
              const prev = previous.find(q => q.id === car.id) ?? car
              const u = prev.x-a.x, w = prev.z-a.z
              const dx = car.x-p.x-u, dz = car.z-p.z-w
              const d = dx*dx + dz*dz, f = d ? Math.max(0, Math.min(1, -(u*dx+w*dz)/d)) : 0
              const gap = Math.hypot(u+f*dx, w+f*dz) - s.reach - car.hull
              s.samples++
              s.gap = Math.min(s.gap, gap)
              if (gap < 0 && !s.hits++) failures.add('contact ' + [label, i, hz, t, gap])
            }
            a.x = p.x
            a.z = p.z
            for (let j = 0; j < i; j++) {
              const b = lead.frames[j].body
              if (bodiesOverlap(p.x,p.z,p.hx,p.hz,s.reach/Math.hypot(1,.32),
                b.x,b.z,b.hx,b.hz,stats[j].reach/Math.hypot(1,.32))) failures.add('overlap ' + [label,i,j,hz])
            }
          })
          if (detour && k === Math.floor(leave*hz)) {
            const p = lead.frames[0].body, m = group.members[0]
            expect(Math.hypot(p.x-m.x,p.z-m.z)).toBeGreaterThan(second!.hull)
            detours++
          }
          if (label === 'brake' && t === 55) expect.soft(lead.frames.map(f => f.body.feet.every(p => p.stance))).toEqual([true,true,true,true])
          if (label === 'brake' && t === 81) expect.soft(lead.frames.map(f => f.body.drink > 0)).toEqual([true,true,true,true])
          previous = cars
        }
        if (detour) {
          console.info('Elk agreed steps', JSON.stringify(records))
          expect.soft(records.some(e => e.after === records[0].start)).toBe(true)
        }
        for (const [i, m] of group.members.entries()) {
          const p = lead.frames[i].body
          expect.soft(Math.hypot(p.x-m.x,p.z-m.z), label + ' home ' + i).toBeLessThan(1e-5)
        }
      }
      for (const [x,z,hull] of [[8,0,2.1],[19,2.25,1.2],[8,0,1.2],[6,0,2.4]]) {
        const parked = [car(x,z,hull)]
        replay('park ' + [x,z,hull], () => parked, [0,12,55,81,115])
      }
      replay('brake', t => t >= 47 && t < 56 ? [car(6)] : [], [46,55,56,57,63,70,76,81,105])
      replay('detour', () => [], [], true)
      replay('drift', t => {
        if (t < 41 || t >= 72) return []
        const c = car(6, 6 - .4*(t-41), 1.7)
        c.vx = .4*site.dz
        c.vz = -.4*site.dx
        return [c]
      }, [])
      replay('landing', t => t < 43 || t > 60 ? [] :
        [car(6, 0, 2.1, Math.max(.65, 50-t, t-52))], [])
      // Both stops occupied at once while the herd is between them.
      replay('both', t => t >= 54 && t < 59 ? [car(13,-2,1.1), car(site.shore[0],-3.2,1.1,.65,10)] : [], [])
    }
    console.info('Elk traffic', JSON.stringify({ stats, shared, detours }))
    expect([...failures]).toEqual([])
  } finally {
    resetCreatureEvents()
    setCreatureRoom(source)
  }
}, 30000)

// A flash alone used to let the Buggy drive straight through a standing elk.
it.each(['calf', 'cow', 'bull', 'adult', 'cub'] as const)('turns a Buggy away before its nose enters a standing %s', async kind => {
  await initPhysics()
  const bed = harness(), buggy = new MiraBuggy(bed.game, bed.terrain, new THREE.Vector3(0, 1, 0), 0)
  const top = new THREE.Group(), root = new THREE.Group(), tile = new THREE.Vector3()
  top.add(root)
  root.name = kind
  const batch = new FaunaBatch(), palette = materials(false)
  const bear = kind === 'adult' || kind === 'cub'
  const coatContext = { batch, palette, mobile: false, random: randomStream(373048) }
  const model = bear ? blackBear(coatContext, root, kind) : elk(coatContext, root, kind)
  batch.build(top, palette.fur, palette.polished, false)
  const shield = movingShield(top, root)
  model.pose({ graze: 0, listen: 0, bugle: 0, lie: 0, chew: 0, yaw: 0, blink: 0,
    stand: 0, sit: 0, roll: 0, scratch: 0, sniff: 0 })
  shield.fit()
  const guards = guardResidents(bed.game, [{ root, bounds: shield.bounds, bear }], bed.terrain.size, false)
  const car = { ...buggy.standingPlan(), id: 0, heading: 0, x: 0, y: .5, z: 0, vx: 0, vy: 0, vz: 0 }
  const vehicles = vi.spyOn(people, 'worldVehicles').mockReturnValue([car])
  const deflect = vi.spyOn(people, 'deflectVehicle').mockImplementation((id, vx, vy, vz) => {
    if (id !== car.id) return false
    Object.assign(car, { vx, vy, vz })
    return true
  })
  try {
    guards.ready()
    // Broadside, the spine lies at z = 0. Use the outermost drawn skin
    // and the whole front of the Buggy, a stricter check than its curved bow.
    const coat = top.getObjectByName(kind + ', near coat') as THREE.SkinnedMesh
    const place = skinPlacer(coat, new THREE.Matrix4()), point = new THREE.Vector3()
    let flank = 0
    for (let i = 0; i < coat.geometry.attributes.position.count; i++) flank = Math.max(flank, place(i, point).z)
    expect(flank).toBeGreaterThan(0)
    car.z = car.nose + flank
    const parked = { ...car }
    for (let i = 1; i <= 60; i++) guards.update(1/60, i/60, tile)
    expect(deflect).not.toHaveBeenCalled()
    expect(car).toEqual(parked)
    let now = 1, clearance = Infinity
    for (const hz of [20, 30, 60]) for (const speed of [5, 12, 25]) {
      const dt = 1 / hz, label = kind + ' at ' + speed + ' m/s, ' + hz + ' fps'
      Object.assign(car, { x: 0, y: .5, z: car.nose + 6, vx: 0, vy: 0, vz: -speed })
      let nearest = Infinity
      // Coast through the point of impact using only the guard's returned velocity.
      for (let frame = 0; frame < hz * (6 / speed + 1); frame++) {
        car.x += car.vx * dt
        car.y += car.vy * dt
        car.z += car.vz * dt
        nearest = Math.min(nearest, car.z - car.nose)
        now += dt
        guards.update(dt, now, tile)
      }
      clearance = Math.min(clearance, nearest)
      expect(nearest, label).toBeGreaterThan(0)
      expect(flank - nearest, label).toBeLessThanOrEqual(.25)
      expect(car.vz, label).toBeGreaterThan(0)
    }
    console.info('Alpine contact', kind, { clearance, brush: Math.max(0, flank - clearance) })
  } finally {
    deflect.mockRestore()
    vehicles.mockRestore()
    guards.dispose()
    batch.dispose()
    palette.dispose()
    buggy.dispose()
    bed.world.free()
  }
})

it('cushions a Buggy sliding off one animal into its neighbour without moving it once parked', async () => {
  await initPhysics()
  const bed = harness(0, false), tile = new THREE.Vector3()
  const first = new THREE.Group(), next = new THREE.Group()
  next.position.set(1.6, 0, 1.2) // two metres apart
  const bounds = { radius: .4, rx: .4, ry: .5, rz: .4, offsetX: 0, offsetY: .5 }
  const guards = guardResidents(bed.game, [{ root: first, bounds }, { root: next, bounds }], bed.terrain.size, false)
  const heading = -3 * Math.PI / 4
  const buggy = new MiraBuggy(bed.game, bed.terrain, new THREE.Vector3(-.15, .5, 1.85), heading)
  const body = buggy.body
  const car = { ...buggy.standingPlan(), id: 0, heading, chassis: body, ...body.translation(), vx: 3, vy: 0, vz: 0 }
  const vehicles = vi.spyOn(people, 'worldVehicles').mockReturnValue([car])
  const deflect = vi.spyOn(people, 'deflectVehicle').mockImplementation((_id, x, y, z) => {
    body.setLinvel({ x, y, z }, true)
    return true
  })
  const away = () => {
    const v = body.linvel(), p = body.translation()
    return (p.x - next.position.x) * v.x + (p.z - next.position.z) * v.z
  }
  function advance(i: number) {
    bed.world.step()
    const v = body.linvel()
    Object.assign(car, body.translation(), { vx: v.x, vy: v.y, vz: v.z })
    guards.update(FIXED_DT, i * FIXED_DT, tile)
  }
  try {
    guards.ready()
    body.setLinvel({ x: car.vx, y: 0, z: 0 }, true)
    guards.update(FIXED_DT, 0, tile)
    expect(deflect).toHaveBeenCalledOnce()
    expect(away()).toBeLessThan(0)
    const rebound = body.linvel()
    // The full rebound is still cooling down when the other flank meets the hull.
    for (let i = 1; i <= 6; i++) advance(i)
    expect(away()).toBeGreaterThan(0)
    const cushion = body.linvel()
    expect(Math.hypot(cushion.x, cushion.z)).toBeLessThanOrEqual(Math.hypot(rebound.x, rebound.z))
    expect(cushion.y).toBeCloseTo(rebound.y)
    body.setLinvel({ x: 0, y: 0, z: 0 }, true)
    const parked = body.translation()
    deflect.mockClear()
    for (let i = 7; i <= 60; i++) advance(i)
    expect(deflect).not.toHaveBeenCalled()
    const p = body.translation(), drift = Math.hypot(p.x - parked.x, p.y - parked.y, p.z - parked.z)
    expect(drift).toBe(0)
    console.info('Alpine contact between neighbours', { rebound: Math.hypot(rebound.x, rebound.z),
      cushion: Math.hypot(cushion.x, cushion.z), parked: drift })
  } finally {
    deflect.mockRestore()
    vehicles.mockRestore()
    guards.dispose()
    buggy.dispose()
    bed.world.free()
  }
})

it('holds a moving contact pulse on pause without pushing or pulsing at a parked car', () => {
  const game = gameAt(0), root = new THREE.Group(), tile = new THREE.Vector3()
  const bounds = { radius: 1, rx: 1, ry: 1, rz: 1, offsetX: 0, offsetY: 0 }
  const car = { id: 9, x: 1, y: 0, z: 0, vx: -5, vz: 0, radius: 1 }
  const vehicles = vi.spyOn(people, 'worldVehicles').mockReturnValue([car])
  const deflect = vi.spyOn(people, 'deflectVehicle')
  const guards = guardResidents(game as unknown as Game, [{ root, bounds }], 2048, false)
  try {
    guards.ready()
    guards.update(1/60, 1, tile)
    const pulse = game.scene.getObjectByName('creature-zorb-shield')!
    expect(pulse.visible).toBe(true)
    const intensity = pulse.userData.zorbShield.alpha
    expect(deflect).toHaveBeenCalledOnce()
    deflect.mockClear()
    car.vx = 0
    guards.update(0, 1, tile)
    game.isPaused = true
    guards.update(.2, 1.2, tile)
    expect(pulse.visible).toBe(true)
    expect(pulse.userData.zorbShield.alpha).toBe(intensity)
    game.isPaused = false
    for (let k = 1; k <= 90; k++) guards.update(1/30, 1+k/30, tile)
    expect(pulse.visible).toBe(false)
    expect(deflect).not.toHaveBeenCalled()
  } finally {
    guards.dispose()
    deflect.mockRestore()
    vehicles.mockRestore()
  }
})

// The herd can be found while its skin is still being made. A world
// change during that work must leave no half-built elk behind.
it('offers the herd before the coats and cancels a covered build cleanly', async () => {
  const ctx = habitat(373048), game = { ...gameAt(0), worldInView: false }
  const count = wildlifeSourceCount()
  const build = walking.buildGrid, grids: number[] = []
  const grid = vi.spyOn(walking, 'buildGrid').mockImplementation((world, spec) => {
    const start = performance.now()
    const result = build(world, spec)
    grids.push(performance.now() - start)
    return result
  })
  const create = () => ALPINE_BIG_CAST.create({ ...ctx, game: game as unknown as Game, liquidHeightAt: () => -Infinity })
  const before = performance.now()
  const cast = create()
  const opened = performance.now(), coat = () => game.scene.getObjectByName('Sierra elk')!.children.filter(n => n.name.endsWith(' coat'))
  try {
    expect(cast.whereabouts('elk', 1)).toBeDefined()
    expect(cast.whereabouts('black-bear', 1)?.herd).toHaveLength(2)
    expect(coat()).toHaveLength(0)
    const system = [...game.systems][0] as unknown as { warmCpuDuringBatch(next: () => Promise<void>): Promise<void> }
    const slices: number[] = []
    let start = performance.now()
    const slice = () => { const now = performance.now(); slices.push(now-start); start = now }
    await system.warmCpuDuringBatch(async () => { slice() })
    slice()
    expect(coat().length).toBeGreaterThan(0)
    console.info('Elk plan ms', opened-before, 'grid ms', grids[0], 'deferred coats ms', start-opened,
      'yields', slices.length - 1, 'longest slice ms', Math.max(...slices))
    cast.dispose()
    for (let k = 1; k <= 3; k++) {
      const start = performance.now(), another = create()
      console.info('Elk plan repeat ms', performance.now()-start, 'grid ms', grids[k])
      another.dispose()
    }
  } finally {
    cast.dispose()
    grid.mockRestore()
  }
  expect(game.scene.children).toHaveLength(0)
  expect(wildlifeSourceCount()).toBe(count)
})
