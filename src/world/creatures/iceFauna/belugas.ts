/** A Glacial family in a lead. The water, the room clock and the people in the room
 * are the only inputs. A distant map query and a late arrival see the same swim. */
import { wrapCoord, wrapDelta, wrapDistance } from '../../../../shared/wrap'
import { drain, type SliceStep } from '../../../core/sliced'
import type { WorldPerson } from '../../people'
import type { FloePlan } from '../../terrain/floes/plan'
import type { TerrainData } from '../../terrain/generate'
import { LOOK_GLACIAL } from '../../terrain/glacialFields'
import { subSeed } from '../../terrain/noise'
import { leadEdgeAt, leadOpenAt, RAGGED_AMP, SHELF_DROP, type LeadPlan } from '../../terrain/seaLeads'
import { SEA_BODY } from '../../water/localSurface'
import { waterBodiesForData, waterPropertiesAt } from '../../water/waterProperties'
import { strokePhase } from '../seaFauna/swimBody'
import type { WhalePose } from './models/types'
import { leadDepthAt, type NarwhalPod } from './narwhals'
import { flatIce, type IceWorld } from './plan'
import type { IceBody } from './pose'

export interface BelugaHome {
  /** Centre of the swim, outward unit normal and the place on firm ice facing the spyhop. */
  x: number; z: number; nx: number; nz: number; bankX: number; bankZ: number
  sea: number; size: number; offset: number
}

export const BELUGA_PERIOD = 90
export const BELUGA_NOTICE = 48
export const BELUGA_CALF = 2 / 3
export const RING_TIMES = [12, 14.25] as const
export const BELUGA_RADIUS = 17
const R = BELUGA_RADIUS, ROOM = R + 3, DEPTH = 4.6
// Equal steps along the four sides of a square. Normalising these
// headings leaves only a few metres between candidates in a small basin.
const SIDE = 16
const NOBODY: readonly WorldPerson[] = []
const TAU = 2 * Math.PI

/** Keep even the far shore of the narwhals' run free. Each cross section
 * spans both possible banks, the central lane and the paths between them. */
function apart(x: number, z: number, size: number, pod: NarwhalPod | null, floes?: FloePlan): boolean {
  if (floes) for (let i = 0; i < floes.count; i++) {
    if (wrapDistance(x, z, floes.homeX[i], floes.homeZ[i], size) < ROOM + floes.radius[i] + floes.amp[i] + 2) return false
  }
  if (pod) {
    for (let i = 0; i < pod.line.length; i += 2) {
      const a = pod.line[i], b = pod.line[i + 1]
      let span = 0
      for (const shore of pod.shores) span = Math.max(span, wrapDistance(a, b, shore[i], shore[i + 1], size))
      // Turns, the outer swimmer's excursion, tusk and the gaps between samples.
      if (wrapDistance(x, z, a, b, size) < ROOM + span + 17) return false
    }
  }
  return true
}

/** A whole circle in one capsule, with the shelf, the most ragged ice and
 * the collider grid offset allowed for. At its seaward end the bed must really be deep
 * ocean. The other end is close enough to see a visitor on the ice. */
export function* planBelugaSteps(data: TerrainData, world: IceWorld, leads: LeadPlan | null, pod: NarwhalPod | null,
  floes?: FloePlan, arrival?: { x: number; z: number }): Generator<SliceStep, BelugaHome | null> {
  if (!leads?.count || Math.round(data.settings.look) !== LOOK_GLACIAL) return null
  const { size, sea, caps, cell } = leads
  const water = waterBodiesForData(data, sea)
  const inset = ROOM + RAGGED_AMP * leads.ragged + cell + DEPTH * leads.shelf / SHELF_DROP
  let home: BelugaHome | null = null, best = Infinity
  // Sample each round end. Use the endpoint furthest
  // along the bearing so the length of a lead never hides the bank.
  for (let i = 0; i < caps.length; i += 5) {
    const r = caps[i + 4]
    if (r < inset) continue
    for (let j = 0; j < 4 * SIDE; j++) {
      if (j % 8 === 0) yield
      const side = Math.floor(j / SIDE), edge = 2 * (j % SIDE) / SIDE - 1
      const u = side === 0 ? 1 : side === 1 ? -edge : side === 2 ? -1 : edge
      const v = side === 0 ? edge : side === 1 ? 1 : side === 2 ? -edge : -1
      const len = Math.sqrt(u*u + v*v), nx = u/len, nz = v/len
      const end = (caps[i + 2] - caps[i])*nx + (caps[i + 3] - caps[i + 1])*nz > 0 ? i + 2 : i
      const x = wrapCoord(caps[end] + nx*(r - inset), size), z = wrapCoord(caps[end + 1] + nz*(r - inset), size)
      const bankX = wrapCoord(x + nx*(inset + 5), size), bankZ = wrapCoord(z + nz*(inset + 5), size)
      const d = wrapDistance(arrival?.x ?? 0, arrival?.z ?? 0, bankX, bankZ, size)
      if (d >= best || leadEdgeAt(leads, bankX, bankZ) < 3 || !flatIce(world, bankX, bankZ)) continue
      if (leadOpenAt(leads, x, z, DEPTH) < ROOM - .001 || !apart(x, z, size, pod, floes)) continue
      const deepX = x - R*nx, deepZ = z - R*nz
      const depth = leadDepthAt(leads, world, deepX, deepZ, cell)
      const zone = waterPropertiesAt(water, deepX, deepZ, { body: SEA_BODY, level: sea, depth })
      if (!zone?.habitat.whales || zone.class !== 'ocean' || zone.temperature !== 'cold' || zone.salinityProxy !== 1) continue
      best = d
      home = { x, z, nx, nz, bankX, bankZ, size, sea, offset: (subSeed(world.seed, 1298) >>> 0) % BELUGA_PERIOD }
    }
  }
  return home
}

export function planBelugas(...args: Parameters<typeof planBelugaSteps>): BelugaHome | null {
  return drain(planBelugaSteps(...args))
}

const smooth = (t: number, a: number, b: number): number => {
  const u = Math.min(1, Math.max(0, (t - a) / (b - a)))
  return u*u*(3 - 2*u)
}
const pulse = (t: number, a: number, b: number, c: number, d: number) => smooth(t, a, b) * smooth(t, d, c)

export function belugaTime(home: BelugaHome, t: number): number {
  const phase = t + home.offset
  return phase - BELUGA_PERIOD * Math.floor((phase + 8) / BELUGA_PERIOD)
}

// Integral of a smooth start. A six second coast either side of the
// stop keeps both speed and acceleration continuous over the join.
const REST = 16, RAMP = 6
function travel(t: number): number {
  if (t <= 0) return 0
  if (t >= RAMP) return t - RAMP/2
  const k = t / RAMP
  return RAMP*k*k*k*(1 - .5*k)
}

/** 0 watches the bank. Mother and calf keep station on two concentric
 * tracks. The calf is three metres inside and a little behind, including
 * when the mother slows to wait. No pose depends on the last frame.
 * Returns how freely this animal can surface or blow bubbles. */
export function belugaAt(home: BelugaHome, m: number, t: number, b: IceBody, p: WhalePose,
  people: readonly WorldPerson[] = NOBODY, vehicles: readonly WorldPerson[] = people): number {
  const { x, z, nx, nz, size, sea } = home, s = belugaTime(home, t)
  const run = BELUGA_PERIOD - REST, along = s < 0 ? -travel(-s) : travel(s - REST) - travel(s - BELUGA_PERIOD + RAMP)
  const phase = s * TAU / BELUGA_PERIOD
  const turn = along * TAU / (run - RAMP) - (m ? .64 + .075*Math.sin(phase) : 0) - (m === 2 ? .21 : 0)
  const a = Math.cos(turn), c = Math.sin(turn), dx = nx*a - nz*c, dz = nz*a + nx*c
  const bank = m === 0 ? pulse(s, -6, 1, 14, 21) : 0
  let quiet = 0, noise = 0, look = 0
  if (bank) {
    // Linger facing the bank even while alone. A parked car draws the
    // gaze. All drivers contribute so two equally close cars never swap.
    for (const v of people) {
      const vx = wrapDelta(x + R*nx, v.x, size), vz = wrapDelta(z + R*nz, v.z, size)
      const near = smooth(Math.hypot(vx, vz, v.y - sea), BELUGA_NOTICE, BELUGA_NOTICE - 12)
      const fast = smooth(Math.hypot(v.vx ?? 0, v.vz ?? 0), 1, 11)
      noise = Math.max(noise, near*fast)
      const interest = near*(1 - fast)*smooth(nx*vx + nz*vz, 0, 7)
      quiet += interest
      look += interest*Math.atan2(nx*vz - nz*vx, nx*vx + nz*vz)
    }
    look /= Math.max(1, quiet)
    quiet = Math.min(1, quiet)
  }
  const radius = R - (m === 2 ? 3.3 : 0) - 2.8*noise*bank
  b.x = wrapCoord(x + radius*dx, size)
  b.z = wrapCoord(z + radius*dz, size)

  // Give up the surface well before a hull reaches this part of the
  // swim. Only the animal moves, never the car or the ice it rests on.
  let duck = 0
  for (const v of vehicles) {
    const gap = wrapDistance(b.x, b.z, v.x, v.z, size) - (v.hull ?? v.radius ?? 2)
    duck = Math.max(duck, smooth(gap, 12, 3)*smooth(Math.abs(v.y - sea), 10, 4))
  }
  const up = (1 - duck)*(1 - noise)
  const watch = m === 0 ? pulse(s,-4,2,6,11)*up : 0
  const show = watch*(.7 + .3*quiet)
  const air = m === 0 ? pulse(s,39,44,46,51) : pulse(s,1 + m*4,5 + m*4,7 + m*4,12 + m*4)
    + pulse(s,48 + m*3,52 + m*3,54 + m*3,59 + m*3)
  const breath = air*(1 - duck)
  const hold = pulse(s,-6,0,REST,REST + RAMP)
  const rest = 2.05 + .4*Math.sin(phase*2 + m)
  const depth = rest + (2.24 - rest)*bank + 1.2*noise*bank
  b.y = sea - (depth + (3.8 - depth)*duck - (depth - .18)*breath - (depth - .08)*show)
  b.pitch = 1.14*show + .12*breath + .24*bank*up*(1 - watch) + .04*Math.sin(phase*4 + m)*(1 - hold)
  b.yaw = -Math.atan2(nz,nx) - turn - Math.PI/2 + bank*(Math.PI/2 - .6*look)
  b.roll = .09*Math.sin(phase*5 + m) - .14*watch
  const time = s + 8
  const push = m === 0 ? (pulse(s,10.85,12,12.2,13.2) + pulse(s,13.25,14.25,14.45,15.4))*up : 0
  b.act = duck > .5 || bank*noise > .5 ? 'dip' : show > .35 ? 'spyhop' : push > .2 ? 'blow ring' :
    breath > .75 ? 'breathe' : hold > .8 ? 'wait' : 'swim'
  p.headYaw = bank*(.4*look + .055*Math.sin(s*1.2)*(1 - pulse(s,8,11,15,16)))
  p.headPitch = -.13*watch - .09*push
  p.headRoll = -.22*watch
  p.blink = pulse((time + 3*m) % 9, 3,3.2,3.25,3.63)
  p.strokePhase = strokePhase(s, (m === 2 ? 51 : 40)/BELUGA_PERIOD, m*.37)
  p.stroke = .14 + .58*(1 - hold) + .13*show
  p.bend = .19*(1 - hold)
  p.arch = .18*show + .07*push
  p.flipperL = .4 + .24*hold + .17*show
  p.flipperR = .4 + .24*hold - .13*show
  p.melon = push + .2*show
  p.purse = push
  p.blowhole = smooth(Math.max(breath, show), .8, 1)
  return up
}
