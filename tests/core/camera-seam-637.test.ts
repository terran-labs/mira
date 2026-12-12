import { describe, expect, it } from 'vitest'
import { Object3D, PerspectiveCamera, Vector3 } from 'three/webgpu'
import { params } from '../../shared/params'
import { ChaseCamera } from '../../src/core/ChaseCamera'
import { nearestImage, wrapDelta } from '../../shared/wrap'
import type { Game } from '../../src/core/Game'
import type { Terrain } from '../../src/world/Terrain'

/**
 * Issue 637. On a wrapping world ProceduralTerrain.keepSeam keeps every vehicle but the player at
 * its image nearest the player. A cinematic pose (the film tool, any setCinematicPose) asked for
 * more than half a tile from the player must therefore land on the player's copy too, or what was
 * placed beside the camera is drawn 2048 m away. Bug it catches: the film's buggies vanishing from a
 * beach shot placed near a tile edge, at either edge, on either axis.
 */
const SIZE = 2048

function harness(player: { x: number; z: number }) {
  const game = { camera: new PerspectiveCamera(60), input: { suspended: false } } as unknown as Game
  const terrain = { heightAt: () => 0, wrapSize: SIZE } as unknown as Terrain
  const chase = new ChaseCamera(game, terrain)
  const at = { x: player.x, y: 2, z: player.z }
  ;(chase as unknown as { vehicle: unknown }).vehicle = { kind: 'buggy', body: { isValid: () => true, translation: () => at } }
  const pose = () => (chase as unknown as { cinematic: { position: Vector3; target: Vector3; look: Vector3 } }).cinematic
  return { chase, game, at, pose }
}

/** Where keepSeam keeps a vehicle asked for at (x, z): its image nearest the player. */
const kept = (x: number, z: number, player: { x: number; z: number }) => ({ x: nearestImage(x, player.x, SIZE), z: nearestImage(z, player.z, SIZE) })

describe('a cinematic pose and the vehicles placed beside it share one copy of a wrapping world (issue 637)', () => {
  // The player on its pad 400 m in from one side; the shot 1100 m the other way, across each edge.
  const cases = [
    { edge: '+z', player: { x: 0, z: -400 }, camera: { x: 270, z: 936 }, bot: { x: 277, z: 945 } },
    { edge: '-z', player: { x: 0, z: 400 }, camera: { x: 270, z: -936 }, bot: { x: 277, z: -945 } },
    { edge: '+x', player: { x: -400, z: 0 }, camera: { x: 936, z: 270 }, bot: { x: 945, z: 277 } },
    { edge: '-x', player: { x: 400, z: 0 }, camera: { x: -936, z: 270 }, bot: { x: -945, z: 277 } },
  ]
  for (const c of cases) {
    it(`puts the camera on the copy where a vehicle placed beside it is kept, across ${c.edge}`, () => {
      const { chase, pose } = harness(c.player)
      chase.setCinematicPose(new Vector3(c.camera.x, 6, c.camera.z), new Vector3(c.bot.x, 0, c.bot.z + 30), 50)
      const p = pose(), bot = kept(c.bot.x, c.bot.z, c.player)
      // Same copy: the raw difference is the short one, a few metres, not a tile.
      expect(Math.abs(p.position.x - bot.x)).toBeLessThan(40)
      expect(Math.abs(p.position.z - bot.z)).toBeLessThan(40)
      expect(p.position.x - bot.x).toBeCloseTo(wrapDelta(bot.x, p.position.x, SIZE), 6)
      expect(p.position.z - bot.z).toBeCloseTo(wrapDelta(bot.z, p.position.z, SIZE), 6)
      // The framing is unchanged: target and look moved by the same whole tiles as the position.
      expect(p.target.x - p.position.x).toBeCloseTo(c.bot.x - c.camera.x, 6)
      expect(p.target.z - p.position.z).toBeCloseTo(c.bot.z + 30 - c.camera.z, 6)
      expect(p.look.distanceTo(p.target)).toBeLessThan(1e-6)
      chase.dispose()
    })
  }

  it('leaves a pose near the player exactly where it was asked (the descent into a world)', () => {
    const { chase, pose } = harness({ x: 900, z: -900 })
    chase.setCinematicPose(new Vector3(880, 520, -910), new Vector3(900, 0, -900), 64)
    expect(pose().position.toArray()).toEqual([880, 520, -910])
    chase.dispose()
  })

  it('does not move the camera twice when the player crosses the seam during a shot', () => {
    const { chase, game, at, pose } = harness({ x: 0, z: -1020 })
    const asked = () => chase.setCinematicPose(new Vector3(0, 10, 936), new Vector3(0, 0, 980), 50)
    asked()
    game.camera.position.copy(pose().position)
    // The player drives over the -z edge: keepSeam moves it and the camera a tile (+2048).
    at.z += 2048 - 8; chase.shift(0, 2048)
    const shifted = game.camera.position.clone()
    asked()
    expect(game.camera.position.distanceTo(shifted)).toBeLessThan(1e-6)
    expect(Math.abs(pose().position.z - game.camera.position.z)).toBeLessThan(1e-6)
    chase.dispose()
  })

  it('cuts to the identical ground, never sweeps across the world, when a moving pose changes copy', () => {
    const { chase, game, pose } = harness({ x: 0, z: 0 })
    chase.setCinematicPose(new Vector3(0, 10, 1020), new Vector3(0, 0, 1060), 50)
    game.camera.position.copy(pose().position)
    // One step further and the pose is more than half a tile from the player: the other copy.
    chase.setCinematicPose(new Vector3(0, 10, 1030), new Vector3(0, 0, 1070), 50)
    expect(pose().position.z).toBeCloseTo(1030 - SIZE, 6)
    // The camera moved by the same tile, so it is still 10 m from the pose it eases toward.
    expect(Math.abs(pose().position.z - game.camera.position.z)).toBeCloseTo(10, 6)
    chase.dispose()
  })

  // Camera mode 4 (roam) is a free camera a player can fly any distance from their vehicle.
  it('keeps a roaming camera on the player\'s copy: past half a tile it moves a whole tile onto identical ground', () => {
    const camera = new PerspectiveCamera(60), target = new Object3D()
    target.position.set(0, 1, -400)
    const game = { camera, input: { suspended: false } } as unknown as Game
    const terrain = { heightAt: () => 0, wrapSize: SIZE } as unknown as Terrain
    const chase = new ChaseCamera(game, terrain); chase.target = target
    params.set('camera.mode', 4)
    chase.update(0.02)
    // Roamed 1340 m from the vehicle along +z: past half a tile.
    camera.position.set(30, 20, 940)
    chase.update(0.02)
    expect(camera.position.z).toBeCloseTo(940 - SIZE, 3)
    expect(camera.position.x).toBeCloseTo(30, 3)
    // A vehicle kept beside that spot by keepSeam is on the camera's copy.
    expect(Math.abs(camera.position.z - kept(30, 950, { x: 0, z: -400 }).z)).toBeLessThan(20)
    params.set('camera.mode', 0)
    chase.dispose()
  })

  // The film tool's scripted camera (ChaseCamera.playPath, cinema tools) writes its pose each frame
  // without going through writeCinematicPose. Take 20e on 590b3f3a4 kept the camera at z 936.
  it('films a scripted free path on the player\'s copy: take 20e\'s camera lands beside its buggies', async () => {
    const camera = new PerspectiveCamera(60)
    const game = { camera, canvas: new EventTarget(), input: { suspended: false }, time: 0 } as unknown as Game
    const terrain = { size: SIZE, wrapSize: SIZE, heightAt: () => 0, liquidHeightAt: () => 0, normalAt: (_x: number, _z: number, out: Vector3) => out.set(0, 1, 0), spawnPoint: () => ({ position: new Vector3(), heading: 0 }), dispose() {} } as unknown as Terrain
    const chase = new ChaseCamera(game, terrain)
    const player = { x: 313.8, z: -224.2 }
    ;(chase as unknown as { vehicle: unknown }).vehicle = { kind: 'buggy', body: { isValid: () => true, translation: () => ({ x: player.x, y: 15, z: player.z }) } }
    await chase.playPath({ type: 'free', safety: false, keys: [{ t: 0, position: [270.5, 6, 936], target: [272.6, -1, 975] }, { t: 3, position: [270.5, 6, 936], target: [272.6, -1, 975] }] })
    chase.update(1 / 60, 1)
    const bot = kept(277.5, 945.1, player)
    expect(camera.position.z).toBeCloseTo(936 - SIZE, 3)
    expect(Math.abs(camera.position.z - bot.z)).toBeLessThan(20)
    expect(Math.abs(camera.position.x - bot.x)).toBeLessThan(20)
    chase.dispose()
  })
})
