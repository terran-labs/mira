import { bigRedSpeed } from '../../src/weapons/bigRedParams'
import { laserSpeed } from '../../src/weapons/params'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import type { ShotInfo } from '../../shared/protocol'
import type { Game } from '../../src/core/Game'
import { FIXED_DT, RAPIER, createWorld, initPhysics } from '../../src/core/physics'
import { Lasers } from '../../src/weapons/Lasers'

beforeAll(initPhysics)
afterEach(() => vi.unstubAllGlobals())

/** Drawn frames at 50 Hz against 60 Hz steps, so the blend between steps varies frame to frame. */
const FRAME = 1 / 50
/** Tolerance for the transformed beam endpoints, metres. */
const NEAR = 1e-4

interface Run {
  frames: { tail: THREE.Vector3; head: THREE.Vector3 }[]
  shot: ShotInfo
}

/**
 * A vehicle driving along -z at `speed`, firing once on the first step, then `frames` drawn
 * frames. `lagSteps` > 0 makes it another player's: the shot is learnt of `lateBy` seconds
 * late and the vehicle is drawn `lagSteps` steps in the past, as replicas are.
 */
function fly(speed: number, opts: { lagSteps?: number; lateBy?: number; dir?: [number, number, number]; red?: boolean; frames?: number } = {}): Run {
  const world = createWorld(0)
  vi.stubGlobal('window', { performance })
  vi.stubGlobal('document', { pointerLockElement: null })
  const game = { world, scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(), canvas: {}, time: 0, renderer: { toneMappingExposure: 1 } } as unknown as Game
  const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(0, 1, 0).setGravityScale(0))
  world.createCollider(RAPIER.ColliderDesc.cuboid(0.9, 0.5, 2), body)
  // Positions after each step, oldest first: the drawn vehicle blends two of them.
  const history: THREE.Vector3[] = [new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 1, 0)]
  const lag = opts.lagSteps ?? 0
  let alphaNow = 0
  const drawn = (alpha: number, out: THREE.Vector3) => {
    const n = history.length
    const a = history[Math.max(0, n - 2 - lag)], b = history[Math.max(0, n - 1 - lag)]
    return out.lerpVectors(a, b, alpha)
  }
  const lasers = new Lasers(game, {
    bodyOf: (id) => (id === 7 ? body : undefined), judgedId: () => null, isVehicleBody: () => false, onHit: () => {},
    centreOf: (id, alpha, out) => { if (id !== 7) return false; drawn(alpha, out); return true },
  })
  const run: Run = { frames: [], shot: null as unknown as ShotInfo }
  try {
    let acc = 0, steps = 0
    const step = () => {
      body.setLinvel({ x: 0, y: 0, z: -speed }, true)
      if (steps === 0) {
        const shot = lasers.aim(body, 0)
        if (opts.dir) shot.d = opts.dir
        if (opts.red) shot.k = 'red'
        run.shot = shot
        lasers.spawn(7, shot, opts.lateBy ?? 0)
      }
      lasers.fixedUpdate(FIXED_DT)
      world.step()
      const t = body.translation()
      history.push(new THREE.Vector3(t.x, t.y, t.z))
      steps++
    }
    for (let f = 0; f < (opts.frames ?? 12); f++) {
      acc += FRAME
      while (acc >= FIXED_DT) { step(); acc -= FIXED_DT }
      alphaNow = acc / FIXED_DT
      lasers.update(FRAME, alphaNow)
      const span = lasers.drawnSpan(7, run.shot.id)
      if (!span) continue
      run.frames.push(span)
    }
  } finally {
    lasers.dispose()
    world.free()
  }
  return run
}

/** Distance from `p` to the line the shot flies along. */
function offLine(shot: ShotInfo, p: THREE.Vector3): number {
  return new THREE.Ray(new THREE.Vector3(...shot.o), new THREE.Vector3(...shot.d).normalize()).distanceToPoint(p)
}

describe('world-space plasma launch', () => {
  for (const red of [false, true]) {
    for (const dir of [[0, 0, -1], [1, 0, 0]] as [number, number, number][]) {
      for (const lateBy of [0, 0.12]) {
        it(`keeps ${red ? 'Thunder' : 'Tag'} on ray ${dir} at 200 m/s with ${lateBy}s delay`, () => {
          const run = fly(200, { dir, red, lateBy, lagSteps: lateBy ? 6 : 0 })
          expect(run.shot.boost).toBe(0)
          expect(run.frames).toHaveLength(12)
          for (const frame of run.frames) {
            expect(offLine(run.shot, frame.head)).toBeLessThan(NEAR)
            expect(offLine(run.shot, frame.tail)).toBeLessThan(NEAR)
            expect(frame.head.distanceTo(frame.tail)).toBeGreaterThan(0)
          }
          const first = run.frames[0].head
          const last = run.frames.at(-1)!.head
          expect(last.distanceTo(first) / (11 * FRAME)).toBeCloseTo(red ? bigRedSpeed.value : laserSpeed.value, 4)
        })
      }
    }
  }
})
