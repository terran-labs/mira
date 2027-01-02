/** A Glacial family in a lead. The water, the room clock and the people in the room
 * are the only inputs. A distant map query and a late arrival see the same swim. */
import { wrapCoord, wrapDelta, wrapDistance } from '../../../../shared/wrap'
import { drain, type SliceStep } from '../../../core/sliced'
import type { WorldPerson } from '../../people'
import type { FloePlan } from '../../terrain/floes/plan'
import type { TerrainData } from '../../terrain/generate'
import { LOOK_GLACIAL } from '../../terrain/glacialFields'
import { subSeed } from '../../terrain/noise'
import { leadEdgeAt, leadOpenAt, shelfSampler, RAGGED_AMP, SHELF_DROP, type LeadPlan } from '../../terrain/seaLeads'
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
  /** Metres the watcher can follow the shelf up from the deep round. */
  advance: number; sea: number; size: number; offset: number
}

export const BELUGA_PERIOD = 40
export const BELUGA_NOTICE = 48
export const BELUGA_CALF = 2 / 3
export const RING_TIMES = [12, 14.25] as const
export const BELUGA_RADIUS = 17
const R = BELUGA_RADIUS, ROOM = R + 3, DEPTH = 3.55
// The watcher makes a small circle tangent to the family's outer
// track at the foot of the shelf. She can come back for another look
// without hurrying the climb or swimming the long way round.
const WATCH_RADIUS = 6, CALF_RADIUS = R - 3.3, PASS = 23.5
// First instant at full height for the watcher, mother and calf.
export const BELUGA_SURFACE = [1.8, PASS - 2.5, PASS] as const
// The spyhop and the slope check use the same vertical travel.
const WAIT_DEPTH = 2.24, STAND = -.61
// Allow .82 m for the belly and .11 m as the tail swings across
// the slope to present a cheek. Check under the stock separately.
const CHEST_WATER = .93 - STAND
export const BELUGA_BLOW = 1.2
// Equal steps along the four sides of a square. Normalising these
// headings leaves only a few metres between candidates in a small basin.
const SIDE = 96
const NOBODY: readonly WorldPerson[] = []
const TAU = 2 * Math.PI

/** Keep even the far shore of the narwhals' run free. Each cross section
 * spans both possible banks, the central lane and the paths between them. */
export function apart(x: number, z: number, size: number, pod: NarwhalPod | null, floes?: FloePlan, room = ROOM): boolean {
  if (floes) for (let i = 0; i < floes.count; i++) {
    if (wrapDistance(x, z, floes.homeX[i], floes.homeZ[i], size) < room + floes.radius[i] + floes.amp[i] + 2) return false
  }
  if (pod) {
    for (let i = 0; i < pod.line.length; i += 2) {
      const a = pod.line[i], b = pod.line[i + 1]
      let span = 0
      for (const shore of pod.shores) span = Math.max(span, wrapDistance(a, b, shore[i], shore[i + 1], size))
      // Turns, the outer swimmer's excursion, tusk and the gaps between samples.
      if (wrapDistance(x, z, a, b, size) < room + span + 17) return false
    }
  }
  return true
}

// Check the actual shelf and bed every half metre on each track.
function deepRound(world: IceWorld, top: (x: number, z: number) => number, sea: number, x: number, z: number, radius: number): boolean {
  const steps = Math.ceil(TAU * radius / .5)
  for (let i = 0; i < steps; i++) {
    const angle = i * TAU / steps
    const px = x + radius*Math.cos(angle), pz = z + radius*Math.sin(angle)
    if (sea - Math.max(top(px, pz), world.ground(px, pz)) < 2.45 + 2.5 + .1) return false
  }
  return true
}

/** The chest comes up first, with the flukes trailing back down the
 * slope. A sphere round the whole body would put her tail under the
 * bank. Follow the belly, the stock and both sides of the flukes on
 * the same shelf triangles that hold the car. */
function climb(top: (x: number, z: number) => number, sea: number, x: number, z: number,
  nx: number, nz: number, advance: number): boolean {
  const start = WAIT_DEPTH + .72
  const steps = Math.ceil(advance)
  for (let i = steps; i >= 0; i--) {
    const up = i/steps, reach = R + up*advance
    const px = x + nx*reach, pz = z + nz*reach
    const deep = start + (CHEST_WATER - start)*up
    if (sea - top(px, pz) < deep) return false
    for (const side of [-1,1]) {
      if (sea - top(px - side*.55*nz, pz + side*.55*nx) < deep - .21 ||
          sea - top(px - nx - side*.64*nz, pz - nz + side*.64*nx) < deep + .10*up) return false
    }
  }
  return true
}

/** A whole circle in one capsule, with the shelf, the most ragged ice and
 * the collider grid offset allowed for. At its seaward end the bed must really be deep
 * ocean. The other end is close enough to see a visitor on the ice.
 * `any`: the first that will do, to know whether these slabs leave them a home at all. */
export function* planBelugaSteps(data: TerrainData, world: IceWorld, leads: LeadPlan | null, pod: NarwhalPod | null,
  floes?: FloePlan, arrival?: { x: number; z: number }, any = false): Generator<SliceStep, BelugaHome | null> {
  if (!leads?.count || Math.round(data.settings.look) !== LOOK_GLACIAL) return null
  const { size, sea, caps, cell } = leads
  const water = waterBodiesForData(data, sea)
  const inset = ROOM + RAGGED_AMP * leads.ragged + cell + DEPTH * leads.shelf / SHELF_DROP
  const top = shelfSampler(data, leads)
  let home: BelugaHome | null = null, best = Infinity, nearest = 12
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
      // Put the centre of the car on dry ice. The unbroken lip of
      // the shelf must also carry both front wheels at ice level.
      let back = -RAGGED_AMP*leads.ragged
      const edgeAt = (d: number) => leadEdgeAt(leads, x + nx*(inset + d), z + nz*(inset + d))
      while (back <= 7 && edgeAt(back) < .1) back += .5
      if (back > 7) continue
      for (const step of [.25, .125, .0625]) if (edgeAt(back - step) >= .1) back -= step
      const bankX = wrapCoord(x + nx*(inset + back), size), bankZ = wrapCoord(z + nz*(inset + back), size)
      const d = wrapDistance(arrival?.x ?? 0, arrival?.z ?? 0, bankX, bankZ, size)
      if (!flatIce(world, bankX, bankZ) || !flatIce(world, bankX + nx*6, bankZ + nz*6)) continue
      const frontX = bankX - 1.5*nx, frontZ = bankZ - 1.5*nz
      if (top(frontX - nz, frontZ + nx) < sea - .02 || top(frontX + nz, frontZ - nx) < sea - .02) continue
      if (leadOpenAt(leads, x, z, DEPTH) < ROOM - .001 || !apart(x, z, size, pod, floes)) continue
      const deepX = x - R*nx, deepZ = z - R*nz
      const depth = leadDepthAt(leads, world, deepX, deepZ, cell)
      const zone = waterPropertiesAt(water, deepX, deepZ, { body: SEA_BODY, level: sea, depth })
      if (!zone?.habitat.whales || zone.class !== 'ocean' || zone.temperature !== 'cold' || zone.salinityProxy !== 1) continue
      // The ride camera is about 1.6 m high. Even the top of the
      // nodding head is under a metre up. Keep its sight line on the
      // water behind her, well short of the opposite bank or a floe.
      const start = inset + back - R
      const mid = R + (start - 7)/2
      if (!apart(x + mid*nx, z + mid*nz, size, pod, floes, (start - 7)/2 + 4)) continue
      for (let gap = 7; gap <= nearest; gap += .125) {
        if (gap >= start || (gap === nearest && d >= best)) break
        const advance = start - gap
        if (sea - top(bankX - nx*gap, bankZ - nz*gap) < CHEST_WATER) continue
        if (!climb(top, sea, x, z, nx, nz, advance)) continue
        if (!deepRound(world, top, sea, x, z, R) || !deepRound(world, top, sea, x, z, CALF_RADIUS) ||
            !deepRound(world, top, sea, x + nx*(R - WATCH_RADIUS), z + nz*(R - WATCH_RADIUS), WATCH_RADIUS)) break
        nearest = gap
        best = d
        home = { x, z, nx, nz, bankX, bankZ, advance, size, sea, offset: (subSeed(world.seed, 1298) >>> 0) % BELUGA_PERIOD }
        if (any) return home
        break
      }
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

/** 0 watches the bank. Mother and calf swim past it together while
 * the watcher turns in deeper water. No pose depends on the last frame.
 * Returns how freely this animal can surface or blow bubbles. */
export function belugaAt(home: BelugaHome, m: number, t: number, b: IceBody, p: WhalePose,
  people: readonly WorldPerson[] = NOBODY, vehicles: readonly WorldPerson[] = people): number {
  const { x, z, nx, nz, size, sea } = home, s = belugaTime(home, t)
  const phase = s * TAU / BELUGA_PERIOD
  const along = s < 0 ? -travel(-s) : travel(s - REST)
  const turn = m === 0 ? along * TAU / (BELUGA_PERIOD - REST - RAMP)
    : (s - PASS)*TAU / BELUGA_PERIOD - (m === 2 ? .21 : 0)
  const a = Math.cos(turn), c = Math.sin(turn), dx = nx*a - nz*c, dz = nz*a + nx*c
  const bank = m === 0 ? pulse(s, -7, 0, 14, 21) : 0
  const reach = R + home.advance
  let quiet = 0, noise = 0, look = 0
  if (bank) {
    // Linger facing the bank even while alone. A parked car draws the
    // gaze. All drivers contribute so two equally close cars never swap.
    for (const v of people) {
      const vx = wrapDelta(x + reach*nx, v.x, size), vz = wrapDelta(z + reach*nz, v.z, size)
      const near = smooth(Math.hypot(vx, vz, v.y - sea), BELUGA_NOTICE, BELUGA_NOTICE/2)
      if (near === 0) continue
      // The people list carries each driver's heading and hull. Velocity
      // comes from the physics list, which can also contain bots.
      let moving = v
      for (const car of vehicles) if (car.id === v.id) { moving = car; break }
      const fast = smooth(Math.hypot(moving.vx ?? 0, moving.vz ?? 0), 1, 11)
      noise = Math.max(noise, near*fast)
      const interest = near*(1 - fast)*smooth(nx*vx + nz*vz, 0, 7)
      quiet += interest
      look += interest*Math.atan2(nx*vz - nz*vx, nx*vx + nz*vz)
    }
    look /= Math.max(1, quiet)
    quiet = Math.min(1, quiet)
  }
  const shift = m === 0 ? R - WATCH_RADIUS : 0
  const radius = m === 2 ? CALF_RADIUS : R - shift - 2.8*noise*bank
  b.x = wrapCoord(x + shift*nx + radius*dx, size)
  b.z = wrapCoord(z + shift*nz + radius*dz, size)

  // Give up the surface well before a hull reaches this part of the
  // swim. Only the animal moves, never the car or the ice it rests on.
  const rise = m === 0 ? pulse(s, -5, BELUGA_SURFACE[0], 6.6, 11.9) : 0
  let duck = 0
  for (const v of vehicles) {
    // Test the whole climb so a dive cannot pull her back through a hull.
    const vx = wrapDelta(b.x, v.x, size), vz = wrapDelta(b.z, v.z, size)
    const along = Math.max(0, Math.min(home.advance*rise, vx*nx + vz*nz))
    const gap = Math.hypot(vx - nx*along, vz - nz*along) - (v.hull ?? v.radius ?? 2)
    duck = Math.max(duck, smooth(gap, 4.5, 2.75)*smooth(Math.abs(v.y - sea), 10, 4))
  }
  const up = (1 - duck)*(1 - noise)
  const watch = rise*up
  const show = watch*(.96 + .04*quiet)
  // The clock carries her up the slope even with a passing engine.
  // Otherwise pressing the accelerator can send her ten metres back.
  const approach = (home.advance - 4*noise)*rise*(1 - duck)
  b.x = wrapCoord(b.x + nx*approach, size)
  b.z = wrapCoord(b.z + nz*approach, size)
  // Breathe in turn across the driver's view. The calf surfaces just
  // before the mother's back slips under, then follows her down.
  const air = m === 1 ? pulse(s, PASS-7, BELUGA_SURFACE[1], PASS+.75, PASS+5)
    : m === 2 ? pulse(s, PASS-4, BELUGA_SURFACE[2], PASS+3.75, PASS+8) : 0
  const breath = air*(1 - duck)
  const hold = m === 0 ? pulse(s,-6,0,REST,REST + RAMP) : 0
  const rest = 2.05 + .4*Math.sin(phase*2 + m)
  const depth = rest + (WAIT_DEPTH - rest)*bank - .94*noise*rise
  const draft = m === 2 ? .12*BELUGA_CALF : .12
  b.y = sea - (depth + (2.95 - depth)*duck - (depth - draft)*breath - (depth + STAND)*show)
  // Turn before breaking the surface. The near eye alternates each
  // round, even for a visitor who first arrives in the middle of a nod.
  // When the sign changes she has already turned back to the swim.
  const side = Math.floor((t + home.offset + 8) / BELUGA_PERIOD) % 2 ? -1 : 1
  const cheek = m === 0 ? side*pulse(s,-3.6,.35,7.3,11.8)*up : 0
  const nod = m === 0 ? pulse(s,1.8,3.05,5.35,6.6)*show : 0
  const tilt = smooth(s,2.8,4.75)*nod
  b.pitch = 1.36*show - .095*nod + .12*breath + .24*bank*up*(1 - watch) + .04*Math.sin(phase*4 + m)*(1 - hold)
  const glance = .4*look + .055*Math.sin(s*1.2)*(1 - pulse(s,8,11,15,16))
  const head = glance*(1 - watch)
  b.yaw = -Math.atan2(nz,nx) - turn - Math.PI/2 + bank*(Math.PI/2 - look + head) + cheek*(1.04 + .07*tilt)
  b.roll = .09*Math.sin(phase*5 + m)*(1 - watch)
  const time = s + 8
  const push = m === 0 ? (pulse(s,10.85,12,12.2,13.2) + pulse(s,13.25,14.25,14.45,15.4))*up : 0
  b.act = duck > .5 || bank*noise > .5 ? 'dip' : show > .35 ? 'spyhop' : push > .2 ? 'blow ring' :
    breath > .75 ? 'breathe' : hold > .8 ? 'wait' : 'swim'
  p.headYaw = bank*head
  p.headPitch = nod*1.09 + .04*tilt - .09*push
  p.headRoll = side*(.035*nod - .13*tilt)
  p.blink = pulse((time + 3*m) % 10, 6.5,6.7,6.75,7.13)
  p.strokePhase = strokePhase(s, (m === 2 ? 23 : 18)/BELUGA_PERIOD, m*.37)
  p.stroke = .14 + .58*(1 - hold) + .13*show
  p.bend = .19*(1 - hold)
  p.arch = .07*push
  p.shelfRise = watch
  p.flipperL = .4 + .24*hold - .28*watch
  p.flipperR = .4 + .24*hold - .32*watch
  p.melon = push + .2*show
  p.purse = push
  p.blowhole = Math.max(smooth(breath, .8, 1), pulse(s, BELUGA_BLOW - .2, BELUGA_BLOW, 1.7, 1.9)*show)
  return up
}
