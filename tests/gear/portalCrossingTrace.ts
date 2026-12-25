/**
 * A crossing of a portal pair as numbers (#1075). A real vehicle (the buggy unless another is asked
 * for) drives over flat ground, flies level above it or crosses water, through a real pair while
 * the real chase camera follows; every frame records where the vehicle and the
 * camera are, how fast and which way. The frames after the crossing are also given "unfolded":
 * mapped back through the pair, as if the far portal stood exactly behind the near one. In that
 * frame a continuous crossing is a straight line, and any step in it is a jolt the player feels.
 *
 * Used by tests/gear/portal-crossing-1075.test.ts, and for before and after comparisons.
 */
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import type { Game } from '../../src/core/Game'
import { ChaseCamera, camAutoFollow } from '../../src/core/ChaseCamera'
import { emptyInput } from '../../src/core/Input'
import { FIXED_DT, GROUP_ALL, GROUP_TERRAIN, RAPIER, createWorld, groups, initPhysics } from '../../src/core/physics'
import { PortalGun, type PortalVehicle } from '../../src/gear/portal/PortalGun'
import { PORTAL_RADIUS, type PortalPose, portalTurn } from '../../src/gear/portal/portalMath'
import { createVehicle, type VehicleKind } from '../../src/vehicles'
import type { Terrain } from '../../src/world/Terrain'

/** One frame to one physics step, so the camera is told the time that really passed. */
export const TRACE_DT = FIXED_DT

export interface TraceFrame {
  /** Seconds since the drive began. */
  t: number
  /** Vehicle centre, velocity and nose direction, unfolded after the crossing. */
  p: THREE.Vector3
  v: THREE.Vector3
  nose: THREE.Vector3
  /** Camera position and view direction, unfolded after the crossing. */
  cam: THREE.Vector3
  dir: THREE.Vector3
  /** Camera position in the vehicle's own frame: needs no unfolding. */
  rel: THREE.Vector3
  fov: number
  /** Signed distance of the vehicle's centre in front of the entry (unfolded: negative once through). */
  depth: number
  /** Crossings completed by the end of this frame. */
  crossings: number
  /** True when this frame is drawn from before the crossing (the "through" view, lens not yet out). */
  before: boolean
}

export interface CrossingJolt {
  /** Metres between where the vehicle is and where one step of its own motion would have put it. */
  position: number
  /** Metres a second of velocity change in one step. */
  velocity: number
  /** Degrees the nose turned in one step. */
  heading: number
  /** Metres between where the camera is and where its own motion would have put it. */
  camera: number
  /** Degrees the view turned in one step. */
  view: number
  /** Metres the camera moved in the vehicle's own frame in one step. */
  boom: number
}

export interface CrossingTrace {
  frames: TraceFrame[]
  /** Index of the first frame after the crossing, or -1 when the vehicle never crossed. */
  at: number
  /** The step across the crossing. */
  jolt: CrossingJolt | null
  /** The largest ordinary step in the half second either side of it, for scale. */
  ordinary: CrossingJolt
  /** The largest step in the second after the crossing, the camera settling again. */
  after: CrossingJolt
  /** The furthest the lens went back in behind the opening after it had come out, metres. 0 when it never did. */
  backIn: number
  /** Index of the first frame drawn from the far side after frames drawn from before, or -1. */
  out: number
  /** The step onto that frame, and the largest ordinary step in the half second either side of it. */
  emerge: CrossingJolt | null
  ordinaryOut: CrossingJolt
  /**
   * Metres between where the move handed to the camera says the vehicle came from and where its
   * own motion had it going. The camera must be carried by the very move the vehicle made.
   * -1 when it never crossed.
   */
  handed: number
  /** Metres beyond the pair's own turn that the crossing set the vehicle: its lead and lift. -1 when it never crossed. */
  beyond: number
  /**
   * Metres between where the far side was drawn from on the last frame before the crossing and
   * where the crossing then set the vehicle: how far what was seen through the opening jumps.
   * -1 when it never crossed.
   */
  picture: number
}

export interface CrossingSetup {
  /** Metres a second toward the entry. */
  speed: number
  /** Degrees between the vehicle's path and the entry's normal. 0 is straight in. */
  angle?: number
  /** Metres the path passes beside the entry's centre. */
  beside?: number
  /** Seconds to keep recording after the crossing. */
  seconds?: number
  /** Which vehicle. The buggy when not given. */
  kind?: VehicleKind
  /** Metres above the ground to fly level at on the way in, with the pair up there too. */
  height?: number
  /** Metres of water over the ground, with the pair standing in it. */
  water?: number
  /**
   * Rock a foot behind each opening, as for a pair shot onto cliff faces. The hull is taken
   * before its centre reaches the entry and set down that far out of the exit (the gun's lead).
   */
  wall?: boolean
  /**
   * The player has turned the view and left it there, with auto-follow off: degrees round from
   * straight behind, and degrees of pitch (negative looks down). A view straight behind and level
   * is where a camera that was reset lands too, so only a turned one tells a carry from a reset.
   */
  orbit?: { yaw: number; pitch: number }
  /**
   * The "through" view: the lens swings round behind the vehicle on the way in, and frames are
   * drawn from before the crossing until the lens has followed it through (ChaseCamera.carry).
   * Replaces onTransit and onApproach.
   */
  through?: boolean
  /** With `through`: the lens eases into the driver's seat on the way in as well, and back out (ChaseCamera.approach). */
  seat?: boolean
  /** Wire the camera the way the game does (main.ts). Given the gun's own arguments. */
  onTransit?: (chase: ChaseCamera, turn: THREE.Matrix4, exit: PortalPose) => void
  /** The gun's prediction each step: seconds to the crossing ahead, or null. */
  onApproach?: (chase: ChaseCamera, seconds: number | null) => void
}

function flat(world: RAPIER.World, water = 0, size = 2048): Terrain {
  const body = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(0, -0.5, 0))
  world.createCollider(RAPIER.ColliderDesc.cuboid(size * 0.5, 0.5, size * 0.5).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)), body)
  return {
    size,
    heightAt: () => 0,
    normalAt: (_x: number, _z: number, out = new THREE.Vector3()) => out.set(0, 1, 0),
    spawnPoint: () => ({ position: new THREE.Vector3(0, 1.2, 0), heading: 0 }),
    surfaceAt: () => 'rock',
    gripAt: () => 1,
    liquidHeightAt: () => water > 0 ? water : -1e6,
    liquidKindAt: () => water > 0 ? 'water' : null,
    windAt: (_x: number, _y: number, _z: number, out = new THREE.Vector3()) => out.set(0, 0, 0),
  } as unknown as Terrain
}

const degrees = (a: THREE.Vector3, b: THREE.Vector3) => Math.acos(Math.max(-1, Math.min(1, a.dot(b) / Math.max(1e-9, a.length() * b.length())))) * 180 / Math.PI

function step(frames: TraceFrame[], i: number): CrossingJolt {
  const a = frames[i - 2], b = frames[i - 1], c = frames[i]
  return {
    position: c.p.distanceTo(b.p.clone().addScaledVector(b.v, TRACE_DT)),
    velocity: c.v.distanceTo(b.v),
    heading: degrees(c.nose, b.nose),
    camera: c.cam.distanceTo(b.cam.clone().multiplyScalar(2).sub(a.cam)),
    view: degrees(c.dir, b.dir),
    boom: c.rel.distanceTo(b.rel),
  }
}

function largest(frames: TraceFrame[], from: number, to: number, skip: number): CrossingJolt {
  const out: CrossingJolt = { position: 0, velocity: 0, heading: 0, camera: 0, view: 0, boom: 0 }
  // A step needs the two frames before it, so the two frames after a crossing still lean on it.
  for (let i = Math.max(2, from); i <= Math.min(frames.length - 1, to); i++) {
    if (skip >= 0 && i >= skip && i <= skip + 1) continue
    const s = step(frames, i)
    for (const k of Object.keys(out) as (keyof CrossingJolt)[]) out[k] = Math.max(out[k], s[k])
  }
  return out
}

/** Drive the buggy through a pair and record it. The entry stands at the origin, the exit far off and turned. */
export async function traceCrossing(setup: CrossingSetup): Promise<CrossingTrace> {
  await initPhysics()
  const world = createWorld(9.81)
  const terrain = flat(world, setup.water ?? 0)
  const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 20000)
  let time = 10
  const game = {
    world, scene: new THREE.Scene(), tick: 0, camera,
    input: { state: emptyInput(), external: { fire: false }, suspended: false, typing: false },
    get time() { return time },
    invalidatePostHistory() {},
  } as unknown as Game

  const angle = (setup.angle ?? 0) * Math.PI / 180
  // Standing on the ground, or with its middle on the path of a vehicle that flies or floats.
  const level = Math.max(2.6, (setup.height ?? 0) + 0.5, (setup.water ?? 0) + 1.4)
  const entry: PortalPose = { p: [-(setup.beside ?? 0), level, 0], n: [Math.sin(angle), 0, Math.cos(angle)], up: [0, 1, 0] }
  const exit: PortalPose = { p: [140, level, -90], n: [0.6, 0, 0.8], up: [0, 1, 0] }
  // The pair's own turn, undone. On this flat ground the gun adds no lead and no lift to it, so
  // any it did add would show as a step in the unfolded frames.
  const pure = new THREE.Matrix4().fromArray(portalTurn(entry, exit))
  const back = pure.clone().invert()
  const backTurn = new THREE.Quaternion().setFromRotationMatrix(back)
  const pA = new THREE.Vector3(...entry.p), nA = new THREE.Vector3(...entry.n)

  // Far enough out that the push to cruising speed has settled before the entry.
  const startZ = setup.speed * 1.5 + 4
  const flying = (setup.height ?? 0) > 0
  const buggy = createVehicle(game, terrain, setup.kind ?? 'buggy', new THREE.Vector3(0, Math.max(1.2, setup.height ?? 0, (setup.water ?? 0) + 0.6), startZ))
  buggy.isLocal = false
  const chase = new ChaseCamera(game, terrain)
  chase.setVehicle(buggy)
  let crossings = 0
  let handed = -1, beyond = -1, picture = -1
  // How far beyond the pair's own turn the far side was drawn from on the frame just shown.
  const promised = new THREE.Vector3()
  if (setup.wall) for (const end of [entry, exit]) {
    // Two metres of rock, its face a foot behind the opening.
    const yaw = Math.atan2(end.n[0], end.n[2])
    const rock = world.createRigidBody(RAPIER.RigidBodyDesc.fixed()
      .setTranslation(end.p[0] - end.n[0] * 1.3, 8, end.p[2] - end.n[2] * 1.3)
      .setRotation({ x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) }))
    world.createCollider(RAPIER.ColliderDesc.cuboid(8, 8, 1).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)), rock)
  }
  // Where the vehicle's own motion has it going by the end of the next step, before any carry.
  const going = new THREE.Vector3()
  const autoFollowWas = camAutoFollow.value
  if (setup.orbit) params.set(camAutoFollow.def.id, false)
  const gun = new PortalGun(game, {
    self: () => 1,
    localVehicle: () => buggy as unknown as PortalVehicle,
    terrain: () => terrain,
    wrapSize: () => 0,
    inHand: () => false,
    onTransit: (turn, out) => {
      crossings++
      const now = buggy.body.translation(), here = new THREE.Vector3(now.x, now.y, now.z)
      const from = here.clone().applyMatrix4(turn.clone().invert())
      handed = Math.max(handed, from.distanceTo(going))
      const made = here.clone().sub(from.clone().applyMatrix4(pure))
      beyond = made.length()
      picture = made.distanceTo(promised)
      // With a lead the vehicle is carried by more than the pair's own turn: unfold by the move it made.
      if (setup.wall) { back.copy(turn).invert(); backTurn.setFromRotationMatrix(back) }
      if (setup.through) chase.carry(turn, { p: out.p, n: out.n, r: PORTAL_RADIUS }, true)
      else setup.onTransit?.(chase, turn, out)
    },
    // As the game wires it (main.ts): whatever the view, the camera is told a crossing is due.
    onApproach: seconds => { chase.crossingAhead(seconds); if (setup.through) { chase.trail(seconds); if (setup.seat) chase.approach(seconds) } else setup.onApproach?.(chase, seconds) },
  })

  const frames: TraceFrame[] = []
  // The way the vehicle is held to: into the entry, and after the crossing where the pair's turn points that.
  const ahead = new THREE.Vector3(0, 0, -1)
  const frame = (hold: 'free' | 'hover' | 'cruise') => {
    if (hold !== 'free') {
      // Hold the pace, and the height of one that flies. The hold is set before the step, so a
      // change of speed made by a crossing is still read after it (the velocity step).
      const lv = buggy.body.linvel(), pace = hold === 'cruise' ? setup.speed : 0
      buggy.body.setLinvel({ x: ahead.x * pace, y: flying ? 0 : lv.y, z: ahead.z * pace }, true)
    }
    // The game's own order (Game.ts): fixed updates, the step, what follows the step, then the frame.
    buggy.fixedUpdate(TRACE_DT); gun.fixedUpdate(TRACE_DT); world.step(); buggy.postPhysics(TRACE_DT); gun.postPhysics(TRACE_DT)
    buggy.update(TRACE_DT, 1); gun.update(TRACE_DT); chase.update(TRACE_DT)
    time += TRACE_DT
  }
  try {
    // Parked and settled on its springs, with the camera at rest behind it. One that flies is held level instead.
    for (let i = 0; i < 120; i++) frame(flying ? 'hover' : 'free')
    if (!gun.placeLocalPose(0, entry) || !gun.placeLocalPose(1, exit)) throw new Error('the pair was not placed')
    if (setup.orbit) {
      // As a drag does: the angles the view eases toward. The shown ones follow on the way in.
      const view = chase as unknown as { yaw: number; pitch: number }
      view.yaw += setup.orbit.yaw * Math.PI / 180
      view.pitch = setup.orbit.pitch * Math.PI / 180
    }

    const q = new THREE.Quaternion(), t0 = time
    let at = -1
    const keep = Math.round((setup.seconds ?? 1.5) / TRACE_DT)
    for (let i = 0; i < 1200 && (at < 0 || frames.length < at + keep); i++) {
      // The pace is held on both sides: a vehicle left to coast would be slowing, turning or
      // settling in the second after, and that is not the camera catching up.
      frame('cruise')
      const through = crossings > 0
      if (!through && !gun.crossingOffsetOf(0, promised)) promised.set(0, 0, 0)
      if (through && at < 0) { at = frames.length; ahead.applyQuaternion(backTurn.clone().invert()) }
      const bp = buggy.body.translation(), bv = buggy.body.linvel(), br = buggy.body.rotation()
      going.set(bp.x + ahead.x * setup.speed * TRACE_DT, bp.y + (flying ? 0 : bv.y * TRACE_DT), bp.z + ahead.z * setup.speed * TRACE_DT)
      q.set(br.x, br.y, br.z, br.w)
      const p = new THREE.Vector3(bp.x, bp.y, bp.z), v = new THREE.Vector3(bv.x, bv.y, bv.z)
      const nose = new THREE.Vector3(0, 0, -1).applyQuaternion(q)
      const cam = camera.position.clone(), dir = camera.getWorldDirection(new THREE.Vector3())
      if (through) {
        p.applyMatrix4(back)
        v.applyQuaternion(backTurn); nose.applyQuaternion(backTurn); q.premultiply(backTurn)
        // A frame still drawn from before the crossing is unfolded already.
        if (!chase.drawnBefore) { cam.applyMatrix4(back); dir.applyQuaternion(backTurn) }
      }
      // In the vehicle's own frame, from the unfolded places: the same either side of a rigid turn.
      const rel = cam.clone().sub(p).applyQuaternion(q.clone().invert())
      frames.push({ t: time - t0, p, v, nose, cam, dir, rel, fov: camera.fov, depth: p.clone().sub(pA).dot(nA), crossings, before: chase.drawnBefore !== null })
    }
    let out = -1
    for (let i = Math.max(1, at); i < frames.length && out < 0; i++) if (frames[i - 1].before && !frames[i].before) out = i
    const lens = (r: TraceFrame) => r.cam.clone().sub(pA).dot(nA)
    return {
      frames, at,
      backIn: out < 0 ? 0 : Math.max(0, ...frames.slice(out).map(lens)),
      jolt: at >= 2 ? step(frames, at) : null,
      ordinary: largest(frames, at - 30, at + 30, at),
      after: largest(frames, at + 2, at + 60, -1),
      out,
      emerge: out >= 2 ? step(frames, out) : null,
      ordinaryOut: largest(frames, out - 30, out + 30, out),
      handed, beyond, picture,
    }
  } finally {
    params.set(camAutoFollow.def.id, autoFollowWas)
    gun.dispose(); chase.dispose(); buggy.dispose(); world.free()
  }
}

const f = (n: number, d = 3) => n.toFixed(d).padStart(9)

/** The frames either side of the crossing as a table, for a person to read. */
export function printCrossing(name: string, trace: CrossingTrace, before = 4, after = 10): string {
  const lines = [`# ${name}`, '  frame        t     depth     speed   nose.x   camDist  boom.x   boom.y   boom.z   view.x   view.y      fov']
  for (let i = Math.max(0, trace.at - before); i <= Math.min(trace.frames.length - 1, trace.at + after); i++) {
    const r = trace.frames[i]
    lines.push(`${i === trace.at ? '>' : ' '}${String(i - trace.at).padStart(6)}${f(r.t)}${f(r.depth)}${f(r.v.length())}${f(r.nose.x)}${f(r.cam.distanceTo(r.p))}${f(r.rel.x)}${f(r.rel.y)}${f(r.rel.z)}${f(r.dir.x)}${f(r.dir.y)}${f(r.fov, 1)}`)
  }
  const row = (label: string, j: CrossingJolt | null) => j
    ? `  ${label.padEnd(18)} position ${f(j.position)} m   velocity ${f(j.velocity)} m/s   heading ${f(j.heading)} deg   camera ${f(j.camera)} m   view ${f(j.view)} deg   boom ${f(j.boom)} m`
    : `  ${label.padEnd(18)} none: the vehicle never crossed`
  lines.push(row('crossing step', trace.jolt), row('ordinary step', trace.ordinary), row('second after', trace.after))
  lines.push(`  the move handed to the camera is ${f(trace.handed)} m from the vehicle's own`)
  lines.push(`  set down ${f(trace.beyond)} m beyond the pair's own turn; the far side was drawn ${f(trace.picture)} m from there the frame before`)
  if (trace.out >= 0) lines.push(`  the lens came out ${trace.out - trace.at} frames after the vehicle`, row('as it came out', trace.emerge), row('ordinary there', trace.ordinaryOut))
  return lines.join('\n')
}
