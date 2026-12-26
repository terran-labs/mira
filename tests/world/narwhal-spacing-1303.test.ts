import { expect, it } from 'vitest'
import { Line3, Vector3, type Object3D } from 'three/webgpu'
import { iceWorldOf } from '../../src/world/creatures/iceFauna'
import { approach, newAttention } from '../../src/world/creatures/iceFauna/attention'
import { buildNarwhal } from '../../src/world/creatures/iceFauna/models'
import { leadDepthAt, narwhalAt, narwhalVisit, planNarwhals } from '../../src/world/creatures/iceFauna/narwhals'
import { newBody, newWhalePose } from '../../src/world/creatures/iceFauna/pose'
import { FaunaBatch } from '../../src/world/creatures/worldFauna/batch'
import { materials, randomStream } from '../../src/world/creatures/worldFauna/sculpt'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { effectiveDayLength } from '../../src/world/sky/dayCycle'
import { LeadKeeper } from '../../src/world/terrain/leadKeeper'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { sharedTerrain } from './sharedTerrain'

// Inscribed balls on the moving bones, in metres from the sections of
// models/beluga.ts. A shaft can pass between balls, so keep it continuous.
function swimmer(batch: FaunaBatch, palette: ReturnType<typeof materials>, scale: number) {
  const { root, model } = batch.alike(buildNarwhal, () => buildNarwhal({ mobile: false, batch, palette, random: randomStream(1) }, scale))
  const head = root.getObjectByName('head')!, tail = root.getObjectByName('stock6')!
  const ball = (bone: Object3D, r: number, x = 0, y = 0, z = 0) =>
    ({ bone, name: bone === root ? 'belly' : bone.name, r: r * scale, local: new Vector3(x, y, z), p: new Vector3() })
  const balls = [
    ball(head, .22, .43), ball(head, .34, .12), ball(root.getObjectByName('neck1')!, .39),
    ball(root.getObjectByName('chest')!, .46), ball(root, .49), ball(root.getObjectByName('stock3')!, .42, -.2),
    ball(root.getObjectByName('stock4')!, .29), ball(root.getObjectByName('stock5')!, .15), ball(tail, .06),
  ]
  for (const blade of root.getObjectsByProperty('name', 'blade')) {
    const s = Math.sign(blade.position.z), side = s < 0 ? 'left' : 'right'
    for (const sample of [ball(blade, .05), ball(blade, .035, -.11, .02, s * .14),
      ball(blade.parent!, .05, -.179, -.095, s * .292), ball(blade, .027, -.039, .038, s * .166),
      ball(tail, .027, -.27, .017 - s * .051, s * .539), ball(tail, .031, -.115, .014 - s * .045, s * .492),
      ball(tail, .04, -.056, .007 - s * .012, s * .245), ball(tail, .025, -.15, .014 - s * .04, s * .42)]) {
      sample.name = side + (sample.bone === blade ? ' flipper (blade)' : ' fluke (stock6)')
      balls.push(sample)
    }
  }
  const body = newBody(), pose = newWhalePose(), tusk = new Line3()
  function place(t: number) {
    root.position.set(body.x, body.y, body.z)
    root.rotation.set(body.roll, body.yaw, body.pitch, 'YZX')
    model.pose(pose, t)
    root.updateMatrixWorld(true)
    for (const b of balls) b.p.copy(b.local).applyMatrix4(b.bone.matrixWorld)
    tusk.start.set(.57, .017, -.09).applyMatrix4(head.matrixWorld)
    tusk.end.set(2.683, .017, -.09).applyMatrix4(head.matrixWorld)
  }
  return { body, pose, notice: newAttention(), place, balls, tusk, ivory: .012 * scale }
}

type Swimmer = ReturnType<typeof swimmer>
const closest = new Vector3()
function intersects(a: Swimmer, b: Swimmer) {
  for (const p of a.balls) {
    for (const q of b.balls) if (p.p.distanceToSquared(q.p) < (p.r + q.r) ** 2) return [p.name, q.name]
    if (b.tusk.closestPointToPoint(p.p, true, closest).distanceToSquared(p.p) < (p.r + b.ivory) ** 2) return [p.name, 'tusk (head)']
  }
  for (const q of b.balls) {
    if (a.tusk.closestPointToPoint(q.p, true, closest).distanceToSquared(q.p) < (q.r + a.ivory) ** 2) return ['tusk (head)', q.name]
  }
  // The greeting allows the outside of the teeth to touch. Their cores must stay apart.
  if (a.tusk.distanceSqToLine3(b.tusk) < (a.ivory + b.ivory) ** 2) return ['tusk (head)', 'tusk (head)']
}

// Park beside the seam where two adults kept turning through each other.
// With the camera at the origin each adult sees the car on its own map
// image. Only the nearest adult within 14 m gets a new target this step.
function parkedVisitor(family: Swimmer[], size: number) {
  let nearest = 14 ** 2, m = -1, x = 0, z = 0
  for (let i = 0; i < 3; i++) {
    const b = family[i].body
    const px = -1021.25 - Math.round(-b.x / size) * size
    const pz = -723.75 - Math.round(-b.z / size) * size
    const d = (px - b.x) ** 2 + (pz - b.z) ** 2
    if (d < nearest) { nearest = d; m = i; x = px; z = pz }
  }
  return { m, x, z }
}

it('keeps the narwhal family apart through a day of turns, breaths, greetings and visits', () => {
  const batch = new FaunaBatch(), palette = materials(false)
  // Count an uninterrupted contact once per pair, even when the bones
  // involved change. Finish every day so the first encounter hides none.
  const encounters: string[] = [], step = .25
  try {
    for (const [seed, parked] of [[526290, false], [731459, false], [526290, true]] as const) {
      applyPlanet('ice', seed)
      snapSeaLevel()
      const data = sharedTerrain(seed, currentTerrainSettings()), keeper = new LeadKeeper()
      keeper.sync(data, 1, true)
      const leads = keeper.plan, world = iceWorldOf(data, new HeightSampler(data), leads.sea, undefined, leads)
      const pod = planNarwhals(world, leads, data.cell)!
      expect(pod.members).toHaveLength(4)
      const family = pod.members.map(m => swimmer(batch, palette, m.scale))
      const day = effectiveDayLength(), active = new Set<number>()
      const deepWater = (x: number, z: number) => leadDepthAt(leads, world, x, z, data.cell) > 3.5
      let visited = false
      let elapsed = 30
      for (let dt = 0; dt < day;) {
        const t = 1_800_000_000 + dt
        for (const [m, a] of family.entries()) narwhalAt(pod, m, leads, world, data.cell, t, a.body, a.pose)
        const car = parked && parkedVisitor(family, data.size)
        for (const [m, animal] of family.entries()) {
          if (car) {
            const { body, pose, notice } = animal
            const { x, z, yaw } = body
            approach(notice, x, z, yaw, m === car.m ? car : undefined, deepWater, elapsed)
            narwhalVisit(pod, m, t, body, pose, notice)
            if (body.act === 'look' && (body.yaw !== yaw || pose.headYaw !== 0)) visited = true
          }
          animal.place(t)
          for (let j = 0; j < m; j++) {
            const pair = m * family.length + j, other = family[j], hit = intersects(other, animal)
            if (!hit) { active.delete(pair); continue }
            if (active.has(pair)) continue
            active.add(pair)
            const u = (t + pod.offset) % pod.period
            encounters.push(`Seed ${seed} ${parked ? 'parked' : 'free'}, ${t}, ${(u - pod.out).toFixed(2)} s from greeting, ` +
              `${j} ${other.body.act} ${hit[0]} meets ${m} ${animal.body.act} ${hit[1]}`)
          }
        }
        // The tip of a fluke passes a flipper in less than a quarter
        // second when the pod fans out for the greeting and closes again.
        const round = (t + pod.offset) % pod.period - pod.out
        elapsed = Math.min(Math.abs(round), Math.abs(round - pod.rest)) < 5 ? step / 8 : step
        dt += elapsed
      }
      if (parked) expect(visited, 'The parked visitor never drew a look').toBe(true)
    }
    expect(encounters.length, encounters.join('\n')).toBe(0)
  } finally {
    batch.dispose()
    palette.dispose()
    applyPlanet('volcanic', 1)
    snapSeaLevel()
  }
})
