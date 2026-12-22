/**
 * The camera rig (issue 619, src/core/cameraRig.ts). Bugs these catch:
 *   - a move that jerks at a key: position or velocity jumping where two spans meet (the
 *     owner's "static camera, then a linear zoom");
 *   - a lens or orbit curve overshooting a key (a zoom that pumps past its mark and back);
 *   - a look-at that snaps when its subject jumps, or lags a vehicle at speed;
 *   - a take that differs between two runs of the same scene;
 *   - a rig that breaks the shot types every older scene uses.
 */
import { describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { CameraPathPlayer, parseCameraPath, type CameraPathSpec, type CameraPose } from '../../src/core/CameraPath'
import { Curve, Follower, PointPath, readCurve, focalToFov } from '../../src/core/cameraRig'
import type { PathSubject } from '../../src/core/cameraPathShared'
import type { Terrain } from '../../src/world/Terrain'

const flat = {
  size: 4000,
  heightAt: () => 0,
  liquidHeightAt: () => -100,
  normalAt: (_x: number, _z: number, out: THREE.Vector3) => out.set(0, 1, 0),
  spawnPoint: () => ({ position: new THREE.Vector3(0, 1, 0), heading: 0 }),
  dispose() {},
} as unknown as Terrain

/** A vehicle at `pos(t)`, read through the same interface the bots and player give a path. */
function movingSubject(pos: (t: number) => THREE.Vector3, clock: { t: number }): PathSubject {
  const object = new THREE.Object3D()
  return {
    object,
    body: { translation: () => pos(clock.t), rotation: () => ({ x: 0, y: 0, z: 0, w: 1 }), isValid: () => true },
    drawnCentre: (_a: number, out: THREE.Vector3) => out.copy(pos(clock.t)),
    drawnQuaternion: (_a: number, out: THREE.Quaternion) => out.identity(),
  }
}

function pose(): CameraPose { return { position: new THREE.Vector3(), target: new THREE.Vector3(), fov: 50, roll: 0 } }

/** Sample a path at `fps` over [0, seconds], returning positions (and targets, fovs) by frame. */
function run(spec: CameraPathSpec, seconds: number, fps: number, subjectAt?: (t: number) => THREE.Vector3) {
  const clock = { t: 0 }
  const player = new CameraPathPlayer(parseCameraPath(spec, flat), 0)
  const subject = subjectAt ? movingSubject(subjectAt, clock) : null
  const out: { p: THREE.Vector3; target: THREE.Vector3; fov: number }[] = []
  for (let i = 0; i <= Math.round(seconds * fps); i++) {
    clock.t = i / fps
    const o = pose()
    expect(player.sample(clock.t, { terrain: flat, player: subject, alpha: 1 }, o)).toBe(true)
    out.push({ p: o.position.clone(), target: o.target.clone(), fov: o.fov })
  }
  return out
}

/** Largest change of velocity between consecutive frames, in m/s: a jerk at a key shows as a spike. */
function worstVelocityStep(ps: THREE.Vector3[], fps: number): number {
  let worst = 0
  for (let i = 2; i < ps.length; i++) {
    const v1 = ps[i - 1].clone().sub(ps[i - 2]).multiplyScalar(fps)
    const v2 = ps[i].clone().sub(ps[i - 1]).multiplyScalar(fps)
    worst = Math.max(worst, v2.distanceTo(v1))
  }
  return worst
}

describe('curves', () => {
  it('pass through every key, never overshoot, and keep speed through middle keys', () => {
    const c = readCurve([[0, 10], [2, 20], [3, 60], [6, 60], [8, 30]], 'c', 1)
    for (const [t, v] of [[0, 10], [2, 20], [3, 60], [6, 60], [8, 30]]) expect(c.value(t)).toBeCloseTo(v, 9)
    let before = c.value(0)
    for (let t = 0; t <= 8; t += 0.001) {
      const v = c.value(t)
      expect(v).toBeGreaterThanOrEqual(10 - 1e-9); expect(v).toBeLessThanOrEqual(60 + 1e-9)
      // Rising spans never dip, falling ones never rise: no pumping past a mark.
      if (t < 3) expect(v).toBeGreaterThanOrEqual(before - 1e-9)
      before = v
    }
    // Speed through the middle key at 2 s is the same from both sides, and not zero (no stop).
    const h = 1e-5, left = (c.value(2) - c.value(2 - h)) / h, right = (c.value(2 + h) - c.value(2)) / h
    expect(Math.abs(left - right)).toBeLessThan(1e-2)
    expect(left).toBeGreaterThan(1)
  })

  it('ease out of the first key and into the last, unless that end is moving', () => {
    const still = readCurve([[0, 0], [4, 1]], 'c', 1)
    const moving = readCurve({ keys: [[0, 0], [4, 1]], start: 'moving' }, 'c', 1)
    const h = 1e-5
    expect((still.value(h) - still.value(0)) / h).toBeLessThan(1e-3)
    expect((still.value(4) - still.value(4 - h)) / h).toBeLessThan(1e-3)
    expect((moving.value(h) - moving.value(0)) / h).toBeCloseTo(0.25, 3)
  })

  it('refuse a bad curve by name', () => {
    expect(() => readCurve([[0, 1], [0, 2]], 'shots[0].fov', 1)).toThrow(/shots\[0\]\.fov\[1\]/)
    expect(() => readCurve('fast', 'shots[0].crane', 1)).toThrow(/crane/)
    expect(() => readCurve({ keys: [[0, 1]], end: 'quick' }, 'c', 1)).toThrow(/still or moving/)
  })
})

describe('paths through points', () => {
  it('are travelled at the share of their length the curve says, with continuous position and velocity', () => {
    // Uneven spacing and a sharp turn: where a uniform spline would loop or cusp.
    const spec: CameraPathSpec = { type: 'rig', path: [[0, 5, 0], [40, 5, 0], [42, 5, 30], [90, 20, 40]], along: [[0, 0], [3, 0.3], [9, 1]], look: { at: [0, 0, 100] } }
    const frames = run(spec, 9, 240)
    const ps = frames.map((f) => f.p)
    expect(ps[0].distanceTo(new THREE.Vector3(0, 5, 0))).toBeLessThan(1e-6)
    expect(ps.at(-1)!.distanceTo(new THREE.Vector3(90, 20, 40))).toBeLessThan(1e-3)
    // Velocity changes by at most a few cm/s between 240 Hz frames anywhere, keys included.
    expect(worstVelocityStep(ps, 240)).toBeLessThan(0.25)
    const path = new PointPath([[0, 5, 0], [40, 5, 0], [42, 5, 30], [90, 20, 40]])
    const a = new THREE.Vector3(), b = new THREE.Vector3()
    // Even pace by length: equal shares are equal distances along it (to the table's resolution).
    path.along(0.5, a); path.along(0.51, b)
    expect(a.distanceTo(b)).toBeCloseTo(path.length * 0.01, 0)
  })
})

describe('the rig on a moving vehicle', () => {
  // A car at 30 m/s along +x, bouncing 5 cm at 7 Hz on its suspension.
  const car = (t: number) => new THREE.Vector3(30 * t, 1 + 0.05 * Math.sin(2 * Math.PI * 7 * t), 0)

  it('orbits and tightens smoothly, looking at the vehicle without lag or jitter', () => {
    const spec: CameraPathSpec = {
      type: 'rig', subject: 'player',
      orbit: { radius: [[0, 30], [6, 8]], height: [[0, 6], [6, 2]], angle: [[0, 0], [6, 120]] },
      crane: [[0, 0], [3, 2], [6, 0]],
      focal: [[0, 35], [6, 50]],
    }
    const frames = run(spec, 6, 60, car)
    // Look point on the car (aim 0.8 m up) once settled: no lag at 30 m/s.
    for (const i of [120, 240, 360]) {
      const want = car(i / 60).add(new THREE.Vector3(0, 0.8, 0))
      expect(frames[i].target.x).toBeCloseTo(want.x, 1)
      expect(Math.abs(frames[i].target.y - 1.8)).toBeLessThan(0.03)
    }
    // Relative to the car the lens moves smoothly: the 7 Hz bounce is filtered out of the move.
    const rel = frames.map((f, i) => f.p.clone().sub(new THREE.Vector3(30 * i / 60, 0, 0)))
    expect(worstVelocityStep(rel, 60)).toBeLessThan(1.5)
    expect(frames[360].fov).toBeCloseTo(focalToFov(50), 6)
    expect(frames[0].fov).toBeCloseTo(focalToFov(35), 6)
  })

  it('never snaps the look when its subject jumps', () => {
    const follower = new Follower(0.25)
    const out = new THREE.Vector3()
    let last = follower.step(0, new THREE.Vector3(0, 0, 0), out).clone()
    for (let i = 1; i <= 120; i++) {
      // The subject teleports 20 m at 0.5 s.
      const t = i / 60, target = new THREE.Vector3(t < 0.5 ? 0 : 20, 0, 0)
      follower.step(t, target, out)
      expect(out.distanceTo(last)).toBeLessThan(3)
      last = out.clone()
    }
    expect(out.x).toBeCloseTo(20, 0)
  })

  it('is not flung by a subject placed somewhere else just as the take starts', () => {
    // Bug caught: a cue placing the subject 300 m away at t 0 read as 9 km/s of speed, and the
    // camera shot past it and was still swinging back on the first recorded frame.
    const follower = new Follower(0.25)
    const out = new THREE.Vector3()
    follower.step(0, new THREE.Vector3(0, 0, 0), out)
    for (let i = 1; i <= 90; i++) {
      const t = i / 30, target = new THREE.Vector3(300 + 12 * t, 0, 0)
      follower.step(t, target, out)
      expect(out.x).toBeLessThan(target.x + 1)
    }
    expect(out.x).toBeCloseTo(300 + 12 * 3, 0)
  })

  it('is the same take every run, and the same pose at the same time at any frame rate', () => {
    const spec: CameraPathSpec = { type: 'rig', subject: 'player', follow: { offset: [[0, [0, 3, 12]], [4, [2, 1.5, 5]]] }, handheld: { amount: 0.3, seed: 7 } }
    const a = run(spec, 4, 60, car), b = run(spec, 4, 60, car)
    for (let i = 0; i < a.length; i++) { expect(a[i].p.equals(b[i].p)).toBe(true); expect(a[i].target.equals(b[i].target)).toBe(true) }
    // At 30 fps the same moments land within a centimetre of the 60 fps run (for smooth motion:
    // a 7 Hz bounce sampled at 30 and 60 fps is a different signal, so it is left out here).
    const glide = (t: number) => new THREE.Vector3(30 * t, 1 + 0.5 * t, 4 * Math.sin(0.5 * t))
    const a60 = run(spec, 4, 60, glide), c = run(spec, 4, 30, glide)
    a.splice(0, a.length, ...a60)
    for (let i = 0; i < c.length; i++) {
      expect(c[i].p.distanceTo(a[2 * i].p)).toBeLessThan(0.01)
      expect(c[i].target.distanceTo(a[2 * i].target)).toBeLessThan(0.05)
    }
  })

  it('eases a follow into a push-in with continuous velocity', () => {
    const spec: CameraPathSpec = { type: 'rig', subject: 'player', follow: { offset: [[0, [0, 3, 14]], [3, [0, 3, 14]], [6, [0, 1.2, 4]]] }, dolly: [[4, 0], [6, 2]] }
    const frames = run(spec, 6, 240, car)
    const rel = frames.map((f, i) => f.p.clone().sub(new THREE.Vector3(30 * i / 240, 0, 0)))
    expect(worstVelocityStep(rel, 240)).toBeLessThan(0.5)
  })
})

describe('past the last key and relative to heading', () => {
  it('keeps following a moving subject after its last key, as ChaseCamera samples it', () => {
    // Bug caught: after the last key the camera parked in the world while the vehicle drove off.
    const car = (t: number) => new THREE.Vector3(12 * t, 1, 0)
    const spec: CameraPathSpec = { type: 'rig', subject: 'player', orbit: { radius: [[0, 20], [2, 10]], angle: 90 } }
    const frames = run(spec, 5, 30, car)
    for (const i of [90, 150]) expect(frames[i].p.distanceTo(car(i / 30).setY(1))).toBeCloseTo(10, 1)
  })

  it('orbits at an angle relative to where the vehicle points when the frame is heading', () => {
    // A car driving along +x (heading -90 degrees): 90 degrees in its heading frame is its left, -z.
    const clock = { t: 0 }
    const subject: PathSubject = {
      object: new THREE.Object3D(),
      body: { translation: () => new THREE.Vector3(10 * clock.t, 0, 0), rotation: () => new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), -Math.PI / 2), isValid: () => true },
      drawnCentre: (_a: number, out: THREE.Vector3) => out.set(10 * clock.t, 0, 0),
      drawnQuaternion: (_a: number, out: THREE.Quaternion) => out.setFromAxisAngle(new THREE.Vector3(0, 1, 0), -Math.PI / 2),
    }
    const player = new CameraPathPlayer(parseCameraPath({ type: 'rig', subject: 'player', orbit: { radius: 10, angle: 90, frame: 'heading' } }, flat), 0)
    const p = pose()
    for (let i = 0; i <= 60; i++) { clock.t = i / 30; player.sample(clock.t, { terrain: flat, player: subject, alpha: 1 }, p) }
    expect(p.position.z).toBeCloseTo(-10, 1)
    expect(p.position.x).toBeCloseTo(20, 1)
  })
})

describe('the camera clock', () => {
  it('runs a path on its own clock when given one, whatever world time does', () => {
    // Bug caught: an orbit round a frozen moment that froze with the world.
    let own = 0
    const parsed = parseCameraPath({ type: 'rig', orbit: { center: [0, 0, 0], radius: 10, angle: [[0, 0], [4, 90]] } }, flat)
    const player = new CameraPathPlayer(parsed, 0, () => own)
    expect(player.clock?.()).toBe(0)
    const p = pose()
    own = 4
    player.sample(player.clock!(), { terrain: flat, player: null, alpha: 1 }, p)
    expect(p.position.x).toBeCloseTo(-10, 6)
  })
})

describe('the world seam', () => {
  // Bug caught (12 December 2026, cold open 18Y5): a followed vehicle crossing the wrapping world's
  // seam jumps a whole tile, and the rig eased its anchor and look across the world for about 0.7 s.
  // A subject at 60 m/s crosses mid-shot; the camera's pose relative to it must not notice.
  const TILE = (flat as unknown as { size: number }).size
  const unwrapped = (t: number) => new THREE.Vector3(TILE / 2 - 200 + 60 * t, 30 + 2 * Math.sin(t), 40)
  const wrapped = (t: number) => { const p = unwrapped(t); if (p.x > TILE / 2 + 4) p.x -= TILE; return p }
  const spec: CameraPathSpec = { type: 'rig', subject: 'player', smooth: 0.3,
    follow: { frame: 'world', offset: [[0, [-16, 3, 7]], [4, [-12, 2.5, 5]], [8, [-6, 6, 1.5]]] }, look: { smooth: 0.25, aim: [[0, [14, 0, 0]], [8, [8, -2, 0]]] } }
  /** Camera offset from the subject and look direction, every frame; `seam` says how the jump arrives. */
  function relative(at: (t: number) => THREE.Vector3, seam: 'none' | 'shift' | 'jump') {
    const clock = { t: 0 }
    const player = new CameraPathPlayer(parseCameraPath(spec, flat), 0)
    const subject = movingSubject(at, clock)
    const out: { offset: THREE.Vector3; look: THREE.Vector3 }[] = []
    let shifted = false
    for (let i = 0; i <= 8 * 60; i++) {
      clock.t = i / 60
      // The player's wrap: the terrain shifts the camera, and so the path, in the same step.
      if (seam === 'shift' && !shifted && at(clock.t).x < 0) { player.shift(-TILE, 0); shifted = true }
      const o = pose()
      expect(player.sample(clock.t, { terrain: flat, player: subject, alpha: 1 }, o)).toBe(true)
      out.push({ offset: o.position.clone().sub(at(clock.t)), look: o.target.clone().sub(o.position).normalize() })
    }
    return out
  }
  it('keeps the camera\'s pose relative to a subject continuous when it wraps, shifted or re-seated', () => {
    const ref = relative(unwrapped, 'none')
    for (const seam of ['shift', 'jump'] as const) {
      const got = relative(wrapped, seam)
      let worstOffset = 0, worstLook = 0
      for (let i = 0; i < ref.length; i++) {
        worstOffset = Math.max(worstOffset, got[i].offset.distanceTo(ref[i].offset))
        worstLook = Math.max(worstLook, got[i].look.distanceTo(ref[i].look))
      }
      expect(worstOffset, `${seam}: camera offset from the subject`).toBeLessThan(1e-6)
      expect(worstLook, `${seam}: look direction`).toBeLessThan(1e-9)
    }
  })
})

describe('scene files', () => {
  it('refuse a rig with no base, two bases or nothing to look at', () => {
    expect(() => parseCameraPath({ type: 'rig', duration: 4, look: { at: [0, 0, 0] } } as CameraPathSpec, flat)).toThrow(/exactly one of/)
    expect(() => parseCameraPath({ type: 'rig', path: [[0, 0, 0]], orbit: { radius: 5, center: [0, 0, 0] }, duration: 2 } as CameraPathSpec, flat)).toThrow(/exactly one of/)
    expect(() => parseCameraPath({ type: 'rig', path: [[0, 0, 0], [5, 0, 0]], duration: 2 } as CameraPathSpec, flat)).toThrow(/look/)
    expect(() => parseCameraPath({ type: 'rig', orbit: { radius: 5, center: [0, 0, 0] }, fov: 50, focal: 35 } as CameraPathSpec, flat)).toThrow(/not both/)
  })

  it('mix rig shots with the older shot types in one path', () => {
    const spec: CameraPathSpec = { shots: [
      { at: 0, type: 'free', keys: [{ t: 0, position: [0, 5, 0], target: [10, 0, 0] }, { t: 2, position: [5, 5, 0], target: [10, 0, 0] }] },
      { at: 2, type: 'rig', orbit: { center: [0, 0, 0], radius: 20, angle: [[0, 0], [4, 90]] } },
    ] }
    const parsed = parseCameraPath(spec, flat)
    expect(parsed.duration).toBe(6)
    const p = pose(), player = new CameraPathPlayer(parsed, 0)
    player.sample(1, { terrain: flat, player: null, alpha: 1 }, p)
    expect(p.position.x).toBeCloseTo(2.5, 6)
    player.sample(6, { terrain: flat, player: null, alpha: 1 }, p)
    expect(p.position.x).toBeCloseTo(-20, 6)
  })
})
