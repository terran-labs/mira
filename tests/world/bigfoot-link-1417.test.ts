import { expect, it } from 'vitest'
import { PerspectiveCamera, Scene } from 'three/webgpu'
import { roomSeconds } from '../../src/core/clock'
import type { Game } from '../../src/core/Game'
import { linkCameraHold } from '../../src/core/linkCamera'
import { createForestWalker } from '../../src/world/creatures/bigfootAlpine'
import { meetReply, meetThrough, type MeetGround } from '../../src/world/creatures/meet'
import { planetHourFor } from '../../src/world/linkStart'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel, seaLevel } from '../../src/world/seaLevel'
import { bindDayClock, setDayClock } from '../../src/world/sky/dayCycle'
import { sunDayEpoch, sunTimeOfDay } from '../../src/world/sky/skyParams'
import { sunWhere } from '../../src/world/sky/sunWhere'
import type { MeetPose } from '../../src/world/Terrain'
import { applyRealHoleOpenings } from '../../src/world/terrain/caves/realHoles'
import { forestOccupancy } from '../../src/world/terrain/forest'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { buildSolidObstacleGrid } from '../../src/world/terrain/solidObstacleGrid'
import { plantGround } from '../../tools/lib/plantGround'
import { sharedTerrain } from './sharedTerrain'

it('keeps Bigfoot in view on the walk between redwoods, alone and joining a friend', () => {
  const seed = 373048
  applyPlanet('alpine', seed, { fresh: true })
  snapSeaLevel()
  const data = sharedTerrain(seed, currentTerrainSettings(), { sealed: true })
  applyRealHoleOpenings(data)
  const sampler = new HeightSampler(data), trees = forestOccupancy(data), solids = buildSolidObstacleGrid(data, true)
  const liquidHeightAt = plantGround(sampler, seaLevel()).liquid
  const up = { x: 0, y: 1, z: 0 }
  const clear = (x: number, z: number, r: number) => {
    if (trees.overlaps(x, z, r)) return false
    let open = true
    solids.forEachNear(x, z, r, (ox, oz, radius) => { if (Math.hypot(x - ox, z - oz) < r + radius) open = false })
    return open
  }
  const ground: MeetGround = {
    heightAt: (x, z) => sampler.heightAt(x, z), upAt: (x, z) => sampler.normalAt(x, z, up).y, size: data.size,
    liquidHeightAt, clear, lavaAt: () => false, sunAt: (x, z) => sunWhere(x, z, data.size),
  }
  const game = { scene: new Scene(), camera: new PerspectiveCamera(), add() {}, remove() {} } as unknown as Game
  const walker = createForestWalker({ game, data, sampler, liquidHeightAt })
  const ask = (t: number) => walker.whereabouts('bigfoot', t)!
  let now = 0
  setDayClock(() => now)
  // As in Environment, resolve the automatic day to the planet's day before asking for the walk.
  const unbind = bindDayClock()
  try {
    const home = ask(0).about!()
    sunTimeOfDay.value = planetHourFor(home.home, data.size, home.hour!, 0)
    sunDayEpoch.value = 0
    // Representative crossings from the five-second sweep, including all four starts that got only the chase view.
    for (const t of [55, 60, 155, 165, 245, 345, 525, 725, 985, 1085, 1170, 1355, 1970, 2555]) {
      now = t
      for (const aspect of [390 / 844, 1.6]) {
        const others: { x: number; y: number; z: number }[] = []
        for (const slot of [0, 1]) {
          const start = meetReply('bigfoot', ask, now, ground, aspect, others, slot)
          const which = `time ${t}, aspect ${aspect}, visitor ${slot + 1}`
          if (!start?.position || !start.pose) throw Error('No lens at ' + which)
          const car = start.position
          others.push(car)
          let eye: MeetPose | undefined
          const hold = linkCameraHold({
            armHeld: true, holdArm() {}, holdLine() {}, releaseArm() {}, holdPose(p) { eye = p },
          }, () => data.size, { ground: ground.heightAt, clear })
          hold.take(start, 0)
          for (let frame = 0; frame <= 300; frame++) {
            const at = ask(t + frame / 30)
            hold.step(1 / 30, 1, car.x, car.z, false, at)
            if (!hold.posed || !eye) throw Error(`Lost lens at frame ${frame}, ${which}`)
            const chest = at.y + at.tall! * .65
            const p = meetThrough(eye, at.x, chest, at.z, aspect, data.size)
            if (!(p.ahead > 0 && p.at > 0 && p.at < 1 && p.up > 0 && p.up < 1)) throw Error('Out of frame at ' + which)
            // Check the actual eased view between the planner's samples, including right by the lens.
            const steps = Math.ceil(Math.hypot(eye.x - at.x, eye.z - at.z) * 2)
            for (let i = 1; i < steps; i++) {
              const k = i / steps, x = eye.x + k * (at.x - eye.x), z = eye.z + k * (at.z - eye.z)
              if (!clear(x, z, .25) || ground.heightAt(x, z) > eye.y + k * (chest - eye.y))
                throw Error(`Blocked at frame ${frame}, ${which}, ${clear(x,z,.25) ? 'ground' : 'obstacle'} at ${x}, ${z}`)
            }
          }
          hold.step(1 / 30, 1, car.x, car.z, true)
          expect(hold.held).toBe(false)
        }
      }
    }
  } finally {
    unbind()
    setDayClock(roomSeconds)
    walker.dispose()
  }
})
