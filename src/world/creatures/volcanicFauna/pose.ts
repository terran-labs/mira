import type { CreaturePlan } from '../plan'
import { creaturePose, newCreaturePose, type CreatureGround } from '../pose'
import type { MothPose, TortoiseLook } from './models'

function ease(t: number) {
  const u = Math.max(0, Math.min(1, t))
  return u * u * (3 - 2 * u)
}

function newMoth(scale: number) {
  const wings: MothPose = { spread: 0, beat: 0, feelers: 0, glow: 0 }
  return { x: 0, y: 0, z: 0, yaw: 0, bank: 0, scale, wings }
}

export function newFamilyPose() {
  const look: TortoiseLook = { reach: 0, yaw: 0, pitch: 0, tuck: 0, blink: 0, bask: 0 }
  return { body: newCreaturePose(4), look, moths: [newMoth(.95), newMoth(.78)] }
}

export type FamilyPose = ReturnType<typeof newFamilyPose>
export interface Visitor { attention: number; side: number; stoppedAt?: number }

// A passer-by can buy a brief pause offline. Ease out of the stride, hold
// still, then give the time back gradually without skipping a footfall.
export function walkingTime(t: number, stoppedAt?: number) {
  if (stoppedAt === undefined) return t
  const dt = t - stoppedAt
  if (dt <= 0 || dt >= 15) return t
  if (dt < 1) return t - dt * dt * .5
  if (dt < 3) return stoppedAt + .5
  if (dt < 4) return stoppedAt + .5 + (dt - 3) * (dt - 3) * .5
  return t - 3 * (1 - ease((dt - 4) / 11))
}

// Each pair uses the same departure signal. Open both sets of wings before
// clearing the shell, then fan out. At night each pair rides a column of
// warm air above the dry bank, independent of the grazer underneath it.
export function volcanicPose(plan: CreaturePlan, index: number, t: number, hour: number, ground: CreatureGround,
  out: FamilyPose, visitor?: Visitor, glow = 1, beatRate = 1) {
  const group = plan.groups[0], member = group.members[index], scale = member.spec.scale
  const { body, look, moths } = out
  creaturePose(plan, 0, index, walkingTime(t, visitor?.stoppedAt), ground, body)
  const phase = member.seed % 631 * .01
  const day = ease(Math.min(hour - 5.5, 18.5 - hour) / 1.5)
  const still = ease(Math.min(body.since, body.until) / 4)
  const watching = visitor?.stoppedAt === undefined ? 0 : ease(Math.min(t - visitor.stoppedAt, visitor.stoppedAt + 4 - t))
  const attention = Math.max(visitor?.attention ?? 0, watching)
  // Finish putting the raised foot down as the grazer comes to a halt.
  if (watching > 0) for (const foot of body.feet) {
    foot.y += (ground(foot.x, foot.z) - foot.y) * watching
    foot.lift *= 1 - watching
  }
  const browse = still * (.5 + .5 * Math.sin(t * (.61 + .03 * index) + phase)) * (1 - attention)
  const breath = .5 + .5 * Math.sin(.82 * t + phase)
  look.bask = Math.min(1, glow * (.21 + still * (.59 + .18 * breath)))
  look.blink = ease((Math.cos(.77 * t + phase) - .982) / .018)
  look.tuck = still * (1 - day) * (1 - attention) * .36
  look.reach = .24 + .75 * browse + .27 * attention
  look.pitch = .48 * browse - .37 * attention - .064 * breath
  look.yaw = .22 * Math.sin(.47 * t + phase) * (1 - attention) + .73 * (visitor?.side ?? 0) * attention

  const air = 1 - day * still
  const lift = ease((air - .12) / .88), drift = ease((air - .32) / .68)
  // Only twilight moves the centre from the shell to the plume. A footfall
  // must never pull a moth all the way across the bank at half light.
  const plume = ease((1 - day - .32) / .68)
  const stop = group.stops[index % 2]
  const cp = Math.cos(body.pitch), sp = Math.sin(body.pitch), cr = Math.cos(body.roll), sr = Math.sin(body.roll)
  for (let j = 0; j < moths.length; j++) {
    const moth = moths[j], side = j ? 1 : -1
    // The crown is carried by a trunk tilted about its hip, 44 cm above the root.
    const up = 1.06 - .44 + .032 * moth.scale / scale
    const forward = (.13 * side * cp - up * sp) * scale
    const height = (.13 * side * sp + up * cp) * scale
    const sx = body.x + forward * body.hx - height * sr * body.hz
    const sz = body.z + forward * body.hz + height * sr * body.hx
    const sy = body.y + .44 * scale + height * cr
    const angle = t * (.81 + .08 * index + .04 * j) + phase + j * Math.PI
    const thermal = .38 * t + phase + j * 1.7
    const rise = .5 + .5 * Math.sin(thermal)
    const radius = (.82 + .48 * index + .35 * rise) * (1 - .38 * day)
    moth.x = sx + (body.x - sx + Math.cos(angle) * radius) * drift + (stop.x - body.x) * plume
    moth.z = sz + (body.z - sz + Math.sin(angle) * radius) * drift + (stop.z - body.z) * plume
    const high = 1.72 + .34 * j + (3.1 - 2.2 * day) * rise
    const seat = sy - ground(sx, sz)
    moth.y = ground(moth.x, moth.z) + seat + (high - seat) * lift
    moth.yaw = side * 1.13 + 1.35 * Math.sin(angle) * lift
    // Express the shell normal in the moth's heading. Its feet open
    // onto the same plane even when the grazer stops on a slope.
    const delta = body.yaw - moth.yaw
    const nx = -sp * Math.cos(delta) + sr * cp * Math.sin(delta)
    const nz = sp * Math.sin(delta) + sr * cp * Math.cos(delta)
    const seated = 1 - ease(lift / .12)
    const wings = moth.wings
    moth.bank = Math.atan2(nz, cr * cp) * seated + .26 * Math.sin(angle + .7) * lift
    wings.pitch = -Math.asin(nx) * seated

    // Sail on the rising part of the column. Keep the phase running
    // through the glide so that the first returning stroke eases in.
    const glide = ease((Math.cos(thermal) - .49) / .36)
    const strength = ease((lift - .06) / .22) * (1 - glide)
    const stroke = t * (23 + j * 3 + index) * beatRate + phase
    wings.spread = ease(air / .27)
    wings.beat = Math.sin(stroke) * strength
    wings.sweep = Math.cos(stroke) * strength
    wings.breath = (.5 + .5 * Math.sin(1.14 * t + phase + j * 2)) * (1 - wings.spread)
    wings.feelers = .62 * Math.sin(2 * angle)
    wings.feelerTips = .62 * Math.sin(2 * angle - .34)
    wings.glow = Math.min(1, glow * (.38 + .31 * rise + .26 * Math.sin(angle)))
  }
}
