import { afterEach, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import type { Game } from '../../src/core/Game'
import { planCreatures } from '../../src/world/creatures/plan'
import { creaturePose, creatureStanding, newCreaturePose } from '../../src/world/creatures/pose'
import { planVisit, visitPlay, visitPose } from '../../src/world/creatures/visit'
import { setWorldPeople, setWorldVehicles, type WorldPerson } from '../../src/world/people'
import { setDayClock } from '../../src/world/sky/dayCycle'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { defaultTerrainSettings, KIND_ALPINE, LOOK_ALPINE } from '../../src/world/terrain/settings'
import { createAlpineFauna } from '../../src/world/creatures/worldFauna'
import { smallGroupsIn } from '../../src/world/creatures/worldFauna/speciesSmall'
import { sierraWorld } from './sierraWorlds'

afterEach(() => {
  setDayClock(() => Date.now() / 1000)
  setWorldPeople(() => [])
  setWorldVehicles(() => [])
})

it('lets curious cottontails and chipmunk plan playful visits and return to exact footprints', () => {
  const { ground, frame, world } = sierraWorld(373048, 1)
  const plan = planCreatures(world, smallGroupsIn(frame))
  const home = { x: 0, z: 0, hx: 1, hz: 0 }
  const start = 1_800_000_000

  for (const [groupIdx, minSpare, margin, opts] of [
    [0, 7.5, 2.2, { near: 2.6, far: 9.5, keeps: 2.2, maxWalk: 2.6, rest: 6.5, least: 2.2 }],
    [1, 3.2, 0.5, { near: 1.8, far: 7.5, keeps: 1.4, maxWalk: 0.9, rest: 2.2, least: 0.8 }],
  ] as const) {
    const grp = plan.groups[groupIdx]
    let found = false
    for (let s = 0; s < grp.cycle && !found; s += 0.5) {
      const t0 = start + s
      const spare = creatureStanding(plan, groupIdx, 0, t0, home) - margin
      if (spare < minSpare) continue
      for (let k = 0; k < 8 && !found; k++) {
        const a = k * Math.PI / 4
        const dist = (opts.near + opts.far) * 0.45
        const px = home.x + dist * Math.cos(a), pz = home.z + dist * Math.sin(a)
        const visit = planVisit(grp, 0, home, t0, px, pz, spare, opts)
        if (!visit) continue
        found = true
        const pose = newCreaturePose(4), endPose = newCreaturePose(4)
        let peakPlay = 0, nearest = Infinity
        for (let t = visit.start; t <= visit.end; t += 0.1) {
          creaturePose(plan, groupIdx, 0, t, ground, pose)
          visitPose(grp, visit, t, ground, pose)
          expect(Number.isFinite(pose.x + pose.y + pose.z + pose.yaw)).toBe(true)
          peakPlay = Math.max(peakPlay, visitPlay(visit, t))
          nearest = Math.min(nearest, Math.hypot(pose.x - px, pose.z - pz))
        }
        expect(peakPlay, `group ${groupIdx} reaches playful greeting peak`).toBeGreaterThan(0.8)
        expect(nearest, `group ${groupIdx} keeps respectful distance`).toBeGreaterThan(opts.keeps - 0.5)
        creaturePose(plan, groupIdx, 0, visit.end + 0.5, ground, endPose)
        expect(Math.hypot(pose.x - endPose.x, pose.z - endPose.z)).toBeLessThan(0.05)
      }
    }
    expect(found, `group ${groupIdx} plans a curious visit`).toBe(true)
  }
})

it('triggers zero planetary shields while a patient player enjoys a curious small-animal visit', () => {
  const terrain = generateTerrain(373048, {
    ...defaultTerrainSettings(), kind: KIND_ALPINE, look: LOOK_ALPINE, alpineAscent: 1, alpineRelief: 4,
  })
  const sampler = new HeightSampler(terrain)
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
  let now = 1_800_000_000
  setDayClock(() => now)
  const animals = createAlpineFauna({ scene, camera } as Game, (x, z) => sampler.heightAt(x, z), () => 0.04, true)
  let seconds = 0
  const tick = (span: number) => { for (let t = 0; t < span; t += 0.1) { seconds += 0.1; now += 0.1; animals.update(seconds) } }
  try {
    tick(2)
    const rabbit = scene.getObjectByName('Cottontail')!
    const px = rabbit.position.x + 4.5, py = sampler.heightAt(rabbit.position.x + 4.5, rabbit.position.z), pz = rabbit.position.z
    camera.position.set(px + 2, py + 2, pz + 2)
    const patient: WorldPerson[] = [{ id: 1, x: px, y: py, z: pz, vx: 0, vy: 0, vz: 0, radius: 2.1 }]
    setWorldPeople(() => patient)
    setWorldVehicles(() => patient)
    tick(10)
    // Gentle parked visitor never triggers any defensive Zorb shield.
    let visibleShields = 0
    scene.traverse(o => { if (o.name === 'creature-zorb-shield' && o.visible) visibleShields++ })
    expect(visibleShields).toBe(0)
  } finally {
    animals.dispose()
  }
})
