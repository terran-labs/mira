/**
 * The fall into a world by a link to an animal (`?planet=ice&meet=yeti`, #1012), entered by the lobby's button. It used to end
 * behind the vehicle, and the picture then jumped fourteen metres to the family. Now the fall itself comes down to the lens the
 * link holds. A visit without such a link is to notice nothing: it lands behind the vehicle.
 *
 * The Shell's own path, the game's own camera and the link's own hold, frame by frame as the game runs them.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { arrivalPath, ARRIVAL_START_HEIGHT } from '../../src/core/arrival'
import { camClearance, camDistance, camFov, camHeight, camOffset, ChaseCamera, type CameraVehicle } from '../../src/core/ChaseCamera'
import type { Game } from '../../src/core/Game'
import { emptyInput } from '../../src/core/Input'
import { linkCameraHold } from '../../src/core/linkCamera'
import { Shell } from '../../src/ui/Shell'
import { curveOffset, updateCurve } from '../../src/world/curve'
import type { Terrain } from '../../src/world/Terrain'

const DT = 1 / 60
/** What Shell `descent` asks of the camera when it lands, seconds. */
const HANDOVER = .9
const FAMILY = { x: 1.8, y: 2.3, z: -4.6, yaw: .24, pitch: -.1, near: .1 }

interface Shot { at: THREE.Vector3; turn: THREE.Quaternion }

/** A vehicle at rest that faces -Z on open ground, in a world that repeats every `wrap` metres (0: it does not). */
function visit(link: boolean, wrap = 0, sea?: number, speed = 0, aspect = 16 / 9, borrowed: { fov?: number; uprightFov?: number } = {}) {
  const lens = new THREE.PerspectiveCamera(65, aspect, .5, 2000), object = new THREE.Object3D()
  const terrain = { size: 2048, wrapSize: wrap || undefined, heightAt: () => sea === undefined ? 0 : -8, ...(sea === undefined ? {} : { liquidKindAt: () => 'water', liquidHeightAt: () => sea }) } as unknown as Terrain
  const chase = new ChaseCamera({ camera: lens, canvas: new EventTarget(), input: { state: emptyInput(), suspended: false } } as unknown as Game, terrain)
  object.position.set(0, .6, 0); object.updateMatrixWorld(true)
  chase.setVehicle({ kind: 'buggy', object, zorb: { active: false, radius: 0 }, teleportSeq: 0,
    body: { isValid: () => true, linvel: () => ({ x: 0, y: 0, z: 0 }), translation: () => object.position } } as unknown as CameraVehicle)
  chase.update(DT)
  const hold = linkCameraHold(chase, () => wrap, { ground: () => terrain.heightAt(0, 0) })
  // Planned in the next copy of a world that repeats, as a start near its edge is.
  if (link) hold.take({ heading: 0, pose: { ...FAMILY, ...borrowed, x: FAMILY.x + wrap, ...(speed ? { turn: { hx: 1, hz: 0 } } : {}) }, animal: { x: wrap, y: 0, z: -9 } }, 0)
  const shell = { arrivalVehicle: () => ({ x: 0, z: 0, heading: 0, altitude: .6 }), ground: terrain, cinematic: chase, telemetry: { altitude: .6 } } as unknown as { descentTop?: THREE.Vector3 }
  const path = (Shell.prototype as unknown as { descentPose(this: unknown): (t: number) => void }).descentPose
  let flown = 0
  const frame = (touched = false): Shot => {
    flown += speed * DT
    hold.step(DT, 1, 0, 0, touched, speed ? { x: wrap + flown, y: 0, z: -9, hx: 1, hz: 0 } : undefined)
    chase.update(DT)
    return { at: lens.position.clone(), turn: lens.quaternion.clone() }
  }
  const run = (seconds: number) => Array.from({ length: Math.round(seconds / DT) }, () => frame())
  /** The fall, which takes `seconds`, as Shell `descent` runs it. */
  const fall = (seconds: number) => {
    path.call(shell)(0); lens.position.copy(shell.descentTop!)
    const shots: Shot[] = []
    for (let i = 1, n = Math.round(seconds / DT); i <= n; i++) { path.call(shell)(i / n); shots.push(frame()) }
    return shots
  }
  return { chase, lens, off: () => lens.position.distanceTo(new THREE.Vector3(FAMILY.x + flown, FAMILY.y, FAMILY.z)), path: () => path.call(shell), fall, run, frame, end: () => chase.dispose() }
}

const away = (shot: Shot) => shot.at.distanceTo(new THREE.Vector3(FAMILY.x, FAMILY.y, FAMILY.z))
const FACING = new THREE.Quaternion().setFromEuler(new THREE.Euler(FAMILY.pitch, FAMILY.yaw, 0, 'YXZ'))
const aside = (shot: Shot) => shot.turn.angleTo(FACING)

afterEach(() => { vi.unstubAllGlobals(); for (const p of params.all().filter(p => p.def.group === 'Camera')) params.set(p.def.id, p.def.default) })

describe('the fall into a world by a link to an animal', () => {
  // A first visit's fall and a later one's (Shell `descent`), and a world that repeats.
  it.each([[2.4, 0], [1.7, 0], [1.7, 2048]])('comes down to the animal in one motion (a fall of %s s, a world of %s m)', (seconds, wrap) => {
    const { chase, fall, run, end } = visit(true, wrap)
    const landed = fall(seconds).at(-1)!
    chase.clearCinematicPose(HANDOVER)
    let last = landed
    // An ease over the handover goes one and a half times its mean speed at its fastest. A jump is far over that.
    const step = 1.5 * DT / HANDOVER * 1.05, far = away(landed) * step + 1e-3, turn = aside(landed) * step + 1e-3
    for (const [i, shot] of run(HANDOVER + 1).entries()) {
      expect(away(shot), `frame ${i} after the landing goes away from the animal`).toBeLessThanOrEqual(away(last) + 1e-6)
      expect(shot.at.distanceTo(last.at), `frame ${i} after the landing jumps`).toBeLessThanOrEqual(far)
      expect(shot.turn.angleTo(last.turn), `frame ${i} after the landing turns at once`).toBeLessThanOrEqual(turn)
      last = shot
    }
    expect(away(last)).toBeLessThan(1e-6)
    expect(aside(last)).toBeLessThan(1e-4)
    end()
  })

  // The bug: the camera trailed the fall by 28 m, so as the cover lifted an Emberling was a speck under the picture (27 December 2026).
  it.each([2.4, 1.7])('is at the animal when a fall of %s s ends', seconds => {
    const { fall, end } = visit(true)
    const landed = fall(seconds).at(-1)!
    expect(away(landed)).toBeLessThan(.3)
    expect(aside(landed)).toBeLessThan(.1)
    end()
  })

  // The bug: the fall ended at the player's own lens, and the picture then drew closer for a second and a half after the
  // cover had lifted: a bear grew from 162 points to 294 (28 December 2026).
  it.each([
    ['computer', 16 / 9, undefined, 47], ['upright phone', 9 / 19.5, undefined, 62], ['computer under water', 16 / 9, 6, 47],
  ] as const)('is at the lens the picture is held at when the fall ends, and stays there (%s)', (_, aspect, sea, fov) => {
    const { chase, lens, fall, frame, end } = visit(true, 0, sea, 0, aspect, { fov: 47, uprightFov: 62 })
    // The ordinary lens is far enough from both for this to see the bug.
    expect(Math.abs(camFov.value - fov)).toBeGreaterThan(2)
    fall(1.7)
    expect(Math.abs(lens.fov - fov)).toBeLessThan(.5)
    chase.clearCinematicPose(HANDOVER)
    for (let i = 0; i < (HANDOVER + 1) / DT; i++) { frame(); expect(Math.abs(lens.fov - fov), `frame ${i} after the landing`).toBeLessThan(.5) }
    expect(lens.fov).toBeCloseTo(fov)
    end()
  })

  // The bug: the fall aimed where the curve of the planet draws a point 60 m off, and the held lens straight at it, so the whole
  // picture slid by 2 degrees in the first second (28 December 2026).
  it.each([['computer', 16 / 9, undefined], ['upright phone', 9 / 19.5, undefined], ['computer under water', 16 / 9, 6]] as const)('moves nothing in the picture once the fall is over, on a round planet (%s)', (_, aspect, sea) => {
    const { chase, fall, run, end } = visit(true, 2048, sea, 0, aspect, { fov: 47, uprightFov: 62 }), bend = { x: 0, y: 0, z: 0 }
    try {
      updateCurve(new THREE.Vector3(0, 2, 0), 2048)
      expect(curveOffset(0, 2, -60, bend).y, 'this planet is flat').toBeLessThan(-1)
      const landed = fall(1.7).at(-1)!
      expect(away(landed)).toBeLessThan(.02)
      expect(aside(landed)).toBeLessThan(.002)
      chase.clearCinematicPose(HANDOVER)
      for (const [i, shot] of run(HANDOVER + 1).entries()) {
        expect(away(shot), `frame ${i}`).toBeLessThan(.02)
        expect(aside(shot), `frame ${i}`).toBeLessThan(.002)
      }
    } finally { updateCurve(new THREE.Vector3(), 0); end() }
  })

  // The bug: the camera trailed an eagle at 14 m/s by five metres of the lens's nine, and a beluga's face was cut off (27 December 2026).
  it.each([undefined, 6])('keeps up with an animal that flies or swims on, through the fall and the ease after it (a sea at %s)', sea => {
    const { chase, fall, frame, off, end } = visit(true, 0, sea, 14)
    fall(1.7)
    const landed = off()
    expect(landed).toBeLessThan(sea === undefined ? .3 : .01)
    chase.clearCinematicPose(HANDOVER)
    for (let i = 0; i < (HANDOVER + 1) / DT; i++) { frame(); expect(off(), `frame ${i} after the landing`).toBeLessThanOrEqual(landed + .01) }
    expect(off()).toBeLessThan(1e-6)
    end()
  })

  // The bug: a manatee's visitor saw the town from the air, then the shore, and only then the sea.
  it('opens under water, at the animal, and stays there', () => {
    const { chase, fall, run, end } = visit(true, 0, 6)
    const shots = fall(1.7)
    chase.clearCinematicPose(HANDOVER)
    for (const [i, shot] of [...shots, ...run(HANDOVER + 1)].entries()) {
      expect(away(shot), `frame ${i}`).toBeLessThan(.01)
      expect(aside(shot), `frame ${i}`).toBeLessThan(.01)
    }
    end()
  })

  it('begins at the animal when there is no fall, as with reduced motion, or when a tap cuts the fall short', () => {
    const still = visit(true)
    expect(away(still.frame())).toBeLessThan(1e-6)
    still.end()
    const cut = visit(true)
    cut.fall(.3)
    cut.path()(1)
    cut.chase.clearCinematicPose(0)
    expect(away(cut.frame())).toBeLessThan(1e-6)
    cut.end()
  })

  it('goes on to the vehicle, without a jump, when the player drives before the picture has settled', () => {
    const { chase, fall, run, frame, end } = visit(true)
    fall(1.7)
    chase.clearCinematicPose(HANDOVER)
    let last = run(.4).at(-1)!
    const shots = [frame(true), ...run(2)]
    let most = 0
    for (const shot of shots) { most = Math.max(most, shot.at.distanceTo(last.at)); last = shot }
    expect(most).toBeLessThan(1)
    expect(chase.linkLens).toBeNull()
    expect(last.at.z).toBeGreaterThan(7)
    end()
  })

  it('leaves for the lobby from the picture on screen', () => {
    const { path, lens, frame, end } = visit(true)
    frame()
    const was = lens.position.clone()
    // The climb is the fall's path from its end.
    path()(1)
    expect(frame().at.distanceTo(was)).toBeLessThan(.5)
    end()
  })
})

describe('the fall into a world without such a link', () => {
  it('lands behind the vehicle and looks along it, as it always has', () => {
    const { chase, fall, run, end } = visit(false)
    fall(1.7)
    chase.clearCinematicPose(HANDOVER)
    const last = run(HANDOVER + 1).at(-1)!
    expect(chase.linkLens).toBeNull()
    expect(Math.abs(last.at.x)).toBeLessThan(.05)
    expect(last.at.z).toBeGreaterThan(7)
    expect(Math.abs(new THREE.Vector3(0, 0, -1).applyQuaternion(last.turn).x)).toBeLessThan(.01)
    end()
  })

  // What a link asks of the fall is for a link alone: the camera of an ordinary visit trails it as it always has, over a sea too.
  it.each([[2.4, undefined], [1.7, undefined], [1.7, 6]])('is frame by frame the fall it was (%s s, a sea at %s)', (seconds, sea) => {
    const { fall, end } = visit(false, 0, sea), floor = sea === undefined ? 0 : -8, shots = fall(seconds)
    const path = arrivalPath({ x: 0, z: 0, heading: 0, floor, altitude: .6, arm: camOffset.value + camDistance.value, heightRatio: camHeight.value, fov: camFov.value })
    expect(path.top.y).toBe(floor + ARRIVAL_START_HEIGHT)
    const at = path.top.clone(), wanted = new THREE.Vector3(), look = new THREE.Vector3(), trail = 1 - Math.exp(-DT * 2)
    for (const [i, shot] of shots.entries()) {
      path.pose((i + 1) / shots.length, wanted, look)
      wanted.y = Math.max(wanted.y, floor + camClearance.value + 1)
      at.lerp(wanted, trail)
      expect(shot.at.distanceTo(at), `frame ${i}`).toBeLessThan(1e-6)
    }
    end()
  })
})
