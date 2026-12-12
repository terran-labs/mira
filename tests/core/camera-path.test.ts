/**
 * Scripted camera paths for filmed shots (issue 535, src/core/CameraPath.ts):
 *   - with safety on, the lens never goes below the ground or a liquid surface, even where the
 *     path is keyed through a hill (a capture that films the inside of a hill is a broken take);
 *   - the pose is a function of simulation time alone: a capture rendering one frame per second
 *     of wall time lands on exactly the frames a 60 fps run does;
 *   - a path passes through its keys exactly, and ends by handing back to the chase camera
 *     when it says "release".
 */
import { describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { ChaseCamera } from '../../src/core/ChaseCamera'
import { CameraPathPlayer, parseCameraPath, type CameraPathSpec, type CameraPose } from '../../src/core/CameraPath'
import type { Game } from '../../src/core/Game'
import { emptyInput } from '../../src/core/Input'
import { FIXED_DT } from '../../src/core/physics'
import type { Terrain } from '../../src/world/Terrain'
import { updateCurve } from '../../src/world/curve'

/** Rolling hills from -6 to 14 m and a lake at 2 m wherever the ground is lower. */
const hillHeight = (x: number, z: number) => 4 + 10 * Math.sin(x * 0.05) * Math.cos(z * 0.04)
const LAKE = 2
const hills = {
  size: 1000,
  heightAt: hillHeight,
  liquidHeightAt: () => LAKE,
  normalAt: (_x: number, _z: number, out: THREE.Vector3) => out.set(0, 1, 0),
  spawnPoint: () => ({ position: new THREE.Vector3(0, 1, 0), heading: 0 }),
  dispose() {},
} as unknown as Terrain

/** A free path flown at ground level through the hills, under the lake and back. */
const lowPath: CameraPathSpec = {
  type: 'free',
  keys: [
    { t: 0, position: [-200, -8, 0], target: [0, 0, 0] },
    { t: 3, position: [-60, 0, 40], target: [0, 5, 0] },
    { t: 6, position: [60, -3, -40], target: [100, 0, 0], ease: 'linear' },
    { t: 10, position: [200, 1, 10], target: [200, 0, 100] },
  ],
}

function sampleAll(spec: CameraPathSpec, each: (time: number, pose: CameraPose) => void) {
  const player = new CameraPathPlayer(parseCameraPath(spec, hills), 0)
  const pose: CameraPose = { position: new THREE.Vector3(), target: new THREE.Vector3(), fov: 0, roll: 0 }
  for (let time = 0; time <= 10.0001; time += 1 / 120) {
    expect(player.sample(time, { terrain: hills, player: null, alpha: 1 }, pose)).toBe(true)
    each(time, pose)
  }
}

describe('camera path safety', () => {
  it('keeps the lens above the ground and the lake while safety is on', () => {
    sampleAll({ ...lowPath, safety: { clearance: 0.5 } }, (time, { position: p }) => {
      expect(Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z), `finite at ${time}`).toBe(true)
      expect(p.y, `above ground at ${time.toFixed(3)} s`).toBeGreaterThanOrEqual(hillHeight(p.x, p.z) + 0.5 - 1e-9)
      if (LAKE > hillHeight(p.x, p.z)) expect(p.y, `above the lake at ${time.toFixed(3)} s`).toBeGreaterThanOrEqual(LAKE + 0.5 - 1e-9)
    })
  })

  it('may go under the lake but never under the bed with liquid safety off', () => {
    let underwater = 0
    sampleAll({ ...lowPath, safety: { liquid: false, clearance: 0.5 } }, (time, { position: p }) => {
      expect(p.y, `above ground at ${time.toFixed(3)} s`).toBeGreaterThanOrEqual(hillHeight(p.x, p.z) + 0.5 - 1e-9)
      if (p.y < LAKE) underwater++
    })
    expect(underwater, 'the keyed path does pass under the lake').toBeGreaterThan(0)
  })

  it('passes through its keys exactly', () => {
    const keys = lowPath.keys!
    const player = new CameraPathPlayer(parseCameraPath({ ...lowPath, safety: false }, hills), 0)
    const pose: CameraPose = { position: new THREE.Vector3(), target: new THREE.Vector3(), fov: 0, roll: 0 }
    for (const key of keys) {
      player.sample(key.t, { terrain: hills, player: null, alpha: 1 }, pose)
      const [x, y, z] = key.position as number[]
      expect(pose.position.distanceTo(new THREE.Vector3(x, y, z))).toBeLessThan(1e-9)
    }
  })
})

describe('camera path in the chase camera', () => {
  function rig() {
    const camera = new THREE.PerspectiveCamera(65, 16 / 9, 0.2, 2000)
    const game = { camera, canvas: new EventTarget(), input: { state: emptyInput(), suspended: false }, time: 0 } as unknown as Game & { time: number }
    return { game, camera, chase: new ChaseCamera(game, hills) }
  }

  it('takes its pose from simulation time, however long each frame took', async () => {
    const frames = [0.5, 1.25, 3, 4.75, 7.5, 9.9]
    const poses = async (frameDt: number) => {
      const { game, camera, chase } = rig()
      game.time = 10
      await chase.playPath(lowPath)
      return frames.map((t) => {
        // Simulation has advanced t seconds past the start; the frame's own dt is whatever the
        // renderer took (a 60 fps player, or a capture at one frame a second).
        game.time = 10 + t + FIXED_DT
        chase.update(frameDt, 1)
        return [camera.position.clone(), camera.quaternion.clone(), camera.fov] as const
      })
    }
    const realtime = await poses(1 / 60), slow = await poses(1)
    realtime.forEach(([p, q, fov], i) => {
      expect(p.distanceTo(slow[i][0]), `position at ${frames[i]} s`).toBeLessThan(1e-9)
      const o = slow[i][1]
      expect(Math.max(Math.abs(q.x - o.x), Math.abs(q.y - o.y), Math.abs(q.z - o.z), Math.abs(q.w - o.w)), `orientation at ${frames[i]} s`).toBeLessThan(1e-12)
      expect(fov).toBe(slow[i][2])
    })
  })

  it('hands back to the chase camera after a path that ends with release', async () => {
    const { game, chase } = rig()
    await chase.playPath({ ...lowPath, end: 'release' })
    game.time = 5; chase.update(1 / 60, 1)
    expect(chase.pathActive).toBe(true)
    game.time = 11; chase.update(1 / 60, 1)
    expect(chase.pathActive).toBe(false)
  })

  // Bug caught (issue 619, cold open 18Y5 at 13.67 s): on the frame a wrapping world moves
  // everything a tile, the curve's state still held the last frame's camera, a tile away, and the
  // path's look was bent about it: the camera swung to the far side of the planet for one frame.
  it('aims a path round the curve about this frame\'s camera, not the last frame\'s', async () => {
    const aim = async (curveAt: THREE.Vector3) => {
      const { game, camera, chase } = rig()
      updateCurve(curveAt, hills.size)
      await chase.playPath({ type: 'free', keys: [{ t: 0, position: [-1030, 340, 808], target: [-1005, 344, 809] }] })
      game.time = 1; chase.update(1 / 60, 1)
      return camera.quaternion.clone()
    }
    const here = await aim(new THREE.Vector3(-1030, 340, 808))
    const lastFrame = await aim(new THREE.Vector3(-1030 + hills.size, 340, 808))
    expect(here.angleTo(lastFrame)).toBeLessThan(1e-9)
  })
})
