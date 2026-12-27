import { expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { ALPINE_SIERRA_SETTINGS } from '../../shared/alpineSierra'
import { wrapCoord, wrapDelta } from '../../shared/wrap'
import type { Game } from '../../src/core/Game'
import * as quality from '../../src/core/quality'
import { ALPINE_BIG_CAST } from '../../src/world/creatures/alpineBig'
import { blackBear, bearLegs } from '../../src/world/creatures/alpineBig/models'
import { applyCreaturePose } from '../../src/world/creatures/rig'
import { FaunaBatch } from '../../src/world/creatures/worldFauna/batch'
import { materials, randomStream } from '../../src/world/creatures/worldFauna/sculpt'
import { planValley } from '../../src/world/creatures/alpineBig/plan'
import { guardResidents } from '../../src/world/creatures/alpineBig/guards'
import * as walking from '../../src/world/creatures/plan'
import { bearPose, elkPose, herdClock, newFrame } from '../../src/world/creatures/alpineBig/pose'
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
    const den = v.plan.groups[v.bears].stops[1]
    for (let i = 0; i < data.trees.length; i += TREE_STRIDE) {
      const d = Math.hypot(wrapDelta(den.x, data.trees[i], data.size), wrapDelta(den.z, data.trees[i + 2], data.size))
      if (d < data.trees[i + 3] * ALPINE_CROWN_RADIUS && v.sites.bears!.tree.x !== data.trees[i]) throw Error('Tree over the bears')
    }
    const land = (x: number, z: number) => ctx.sampler.heightAt(x, z)
    const mother = newFrame(), cub = newFrame()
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
    expect(kinds.has('bear')).toBe(false)
    expect(desktop.valley.bears).toBe(-1)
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
  const v = planValley({ ...ctx, clear })
  const group = v.plan.groups[v.elk]
  expect(group, 'a meadow clear of the deer and lake rocks').toBeDefined()
  const reserved = besideValley({ ...ctx, clear }, [group])
  const trail = planBigfoot({ ...ctx, clear: reserved })
  expect(trail, 'a walk for Bigfoot').toBeDefined()
  const walkers = [...group.members, ...deer.groups[0].members, trail!.member]
  const bodies = walkers.map(m => newCreaturePose(m.spec.species.legs.length))
  const radii = walkers.map(({ spec }) => .85 * spec.species.radius * spec.scale)
  for (const hz of [20, 30, 60]) {
    for (let k = 0; k <= group.cycle * hz; k++) {
      const t = k / hz
      group.members.forEach((_, i) => creaturePose(v.plan, v.elk, i, t, ground, bodies[i]))
      deer.groups[0].members.forEach((_, i) => creaturePose(deer, 0, i, t, ground, bodies[group.members.length + i]))
      creaturePose(trail!.plan, 0, 0, t, ground, bodies[bodies.length - 1])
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

// A parked car can outlast both the walk out and the return. Count the
// whole turned body against the hull, even when its centre misses.
it('waits for a parked car on the file to water or the calves’ lap', () => {
  const ctx = habitat(373048), v = planValley(ctx), group = v.plan.groups[v.elk]
  const ground = (x: number, z: number) => ctx.sampler.heightAt(x, z)
  const clock = (t: number) => t % group.cycle
  const radii = group.members.map(({ spec }) => .85 * spec.species.radius * spec.scale)
  const fastest = Math.max(...group.members.flatMap(m => m.legs.filter(l => !l.still).map(l => l.speed)))
  let samples = 0, hits = 0
  for (const hz of [20, 30, 60]) {
    for (const [along, side, hull] of [[8, 0, 2.1], [19, 2.25, 1.2], [8, 0, 1.2], [6, 0, 2.4]]) {
      const { x, z } = at(v.sites.elk!, along, side)
      const car = { id: 9, x, y: ground(x, z) + .65, z, vx: 0, vz: 0, hull }
      const frames = group.members.map(() => newFrame())
      const pass = makeRoom(group, clock, ground, ctx.data.size)
      const vehicles = [car]
      for (let k = 0; k < group.cycle * hz; k++) {
        const t = k / hz, phase = clock(t), path = pass.advance(t, phase, vehicles)
        const compare = k % hz === 0
        const late = compare ? meadowPassage(group, ground, ctx.data.size).advance(t, phase, vehicles) : undefined
        frames.forEach((frame, i) => {
          const a = frame.body, beforeX = a.x, beforeZ = a.z
          elkPose(v, i, t, phase, ground, frame, undefined, path)
          pass.apply(i, t, frame, vehicles, path)
          if (compare) {
            const other = newFrame()
            elkPose(v, i, t, phase, ground, other, undefined, late)
            if (a.x !== other.body.x || a.z !== other.body.z || a.yaw !== other.body.yaw) {
              throw Error('Different elk for a late visitor ' + [i, t, hz])
            }
          }
          if (k && Math.hypot(a.x - beforeX, a.z - beforeZ) * hz > fastest + 1e-5) {
            throw Error('Jump near parked car ' + [i, t, hz])
          }
          const ux = a.x - x, uz = a.z - z
          const long = Math.max(0, Math.abs(ux*a.hx + uz*a.hz) - radii[i])
          const wide = Math.max(0, Math.abs(ux*a.hz - uz*a.hx) - .32*radii[i])
          samples++
          if (long*long + wide*wide < hull*hull) hits++
          for (let j = 0; j < i; j++) {
            const b = frames[j].body
            if (bodiesOverlap(a.x, a.z, a.hx, a.hz, radii[i], b.x, b.z, b.hx, b.hz, radii[j])) {
              throw Error('Elk overlapping at parked car ' + [i, j, t])
            }
          }
        })
      }
      expect(pass.advance(group.cycle, 0, [])).toBeUndefined()
    }
  }
  console.info('Elk parked hull contacts', hits, 'of', samples)
  expect(hits).toBe(0)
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

// Braking after departure must leave a late observer looking at the
// very same planted feet. Clearing the road cannot skip the walk home.
it('pulls up in mid walk and steps on when the car leaves', () => {
  const ctx = habitat(373048), v = planValley(ctx), group = v.plan.groups[v.elk]
  const ground = (x: number, z: number) => ctx.sampler.heightAt(x, z)
  const { x, z } = at(v.sites.elk!, 6)
  const car = { id: 9, x, z, y: ground(x, z) + .65, hull: 2.1 }
  const route = meadowPassage(group, ground, ctx.data.size)
  const frames = group.members.map(() => newFrame())
  const fastest = Math.max(...group.members.flatMap(m => m.legs.filter(l => !l.still).map(l => l.speed)))
  for (let k = 44 * 30; k <= group.cycle * 30; k++) {
    const t = k / 30, parked = t >= 47 && t < 56
    const path = route.advance(t, t % group.cycle, parked ? [car] : [])
    frames.forEach((frame, i) => {
      const beforeX = frame.body.x, beforeZ = frame.body.z
      elkPose(v, i, t, t, ground, frame, undefined, path)
      const p = frame.body
      if (t > 44 && Math.hypot(p.x - beforeX, p.z - beforeZ) * 30 > fastest + 1e-5) throw Error('Skipped a step ' + [t, i])
      if (parked && Math.hypot(p.x - x, p.z - z) < car.hull) throw Error('Walked through a braked car')
      if (t === 55 || t === group.cycle) {
        const late = meadowPassage(group, ground, ctx.data.size).advance(t, t % group.cycle, parked ? [car] : [])
        const other = newFrame()
        elkPose(v, i, t, t, ground, other, undefined, late)
        expect(p.feet.every(f => f.stance)).toBe(true)
        expect([p.x, p.z, p.yaw, p.feet]).toEqual([other.body.x, other.body.z, other.body.yaw, other.body.feet])
      }
    })
  }
})

// A detour proposed by one driver must look identical to someone joining
// midway. It is the elk that moves, and the room decides when.
it('walks off a driver’s line on the agreed room clock', () => {
  const ctx = habitat(373048), v = planValley(ctx), group = v.plan.groups[v.elk]
  const ground = (x: number, z: number) => ctx.sampler.heightAt(x, z)
  const clock = (t: number) => t % group.cycle
  const step = () => makeRoom(group, clock, ground, ctx.data.size)
  const lead = step(), late = step(), a = newFrame(), b = newFrame()
  const sent: CreatureEvent[] = []
  const old = creatureRoom()
  setCreatureRoom({ active: () => true, speaksFor: () => true, send: e => sent.push(e) })
  try {
    const i = 0, start = 1
    elkPose(v, i, start, start, ground, a)
    const { x, y, z, hx, hz } = a.body
    const driver = { id: 9, x: x + 38*hx, z: z + 38*hz, y, vx: -5*hx, vz: -5*hz, hull: 1.2 }
    lead.apply(i, start, a, [driver], lead.advance(start, clock(start), [driver]))
    expect(sent).toHaveLength(1)
    const e = decodeCreatureEvent(encodeCreatureEvent(sent[0]))!
    expect(e.plan).toBe(CREATURE_PLANS.alpineElk)
    const when = e.start + (e.end - e.start) / 2
    receiveCreatureEvent(e)
    lead.apply(i, start + .1, a, [], lead.advance(start + .1, clock(start + .1), []))
    elkPose(v, i, when, clock(when), ground, a)
    lead.apply(i, when, a, [], lead.advance(when, clock(when), []))
    resetCreatureEvents([e])
    elkPose(v, i, when, clock(when), ground, b)
    late.apply(i, when, b, [], late.advance(when, clock(when), []))
    expect(b.body).toEqual(a.body)
    expect(Math.abs((a.body.x-x)*hz - (a.body.z-z)*hx)).toBeGreaterThan(driver.hull)

    // The second car arrives after the room agreed to the detour, and
    // stays longer than the record. Check the swept step through rejoin.
    const parked = { id: 10, x: x + .3*(a.body.x-x), z: z + .3*(a.body.z-z), y, hull: .6 }
    const bull = group.members[i].spec
    const reach = Math.hypot(1, .32) * .85 * bull.species.radius * bull.scale
    const until = e.end + 1
    const companions = group.members.map(() => newFrame())
    let gap = Infinity, samples = 0
    for (let k = 1; k <= Math.ceil((until + e.end - e.start - when)*30); k++) {
      const t = when + k/30, vehicles = t < until ? [parked] : []
      const before = { x: a.body.x, z: a.body.z }
      const path = lead.advance(t, clock(t), vehicles)
      elkPose(v, i, t, clock(t), ground, a, undefined, path)
      lead.apply(i, t, a, vehicles, path)
      for (let j = 1; j < companions.length; j++) {
        const frame = companions[j]
        elkPose(v, j, t, clock(t), ground, frame, undefined, path)
        lead.apply(j, t, frame, vehicles, path)
        elkPose(v, j, t, clock(t), ground, b)
        if (Math.hypot(frame.body.x-b.body.x, frame.body.z-b.body.z) > 1e-6) {
          throw Error('Moved a companion to the bank during a detour ' + [j, t])
        }
      }
      const dx = a.body.x-before.x, dz = a.body.z-before.z
      const u = parked.x-before.x, w = parked.z-before.z
      const d = dx*dx + dz*dz, f = d ? Math.max(0, Math.min(1, (u*dx+w*dz)/d)) : 0
      if (t < until) {
        gap = Math.min(gap, Math.hypot(u-f*dx, w-f*dz) - parked.hull - reach)
        samples++
      }
      if (Math.sqrt(d)*30 > group.aside!.pace * 1.5 + 1e-5) throw Error('Skipped a return step at ' + t)
    }
    console.info('Elk detour minimum body clearance', gap, 'over', samples, 'steps')
    expect(gap).toBeGreaterThan(0)
    expect(Math.hypot(a.body.x-x, a.body.z-z)).toBeLessThan(1e-5)
  } finally {
    resetCreatureEvents()
    setCreatureRoom(old)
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
