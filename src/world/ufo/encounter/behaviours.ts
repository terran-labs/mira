/**
 * What a craft does while it is here: idle behaviours that last the whole stay, and acts, a
 * single short thing it does once. Each is a pure function of its own time, the encounter's
 * seed and what the craft can see, returning an offset from the hover pose. Every offset fades
 * in and out over the behaviour's window, so phases join without a jump.
 *
 * Signatures drawn from the issue's research taxonomy (motion signatures table): stationary in
 * wind, slow apparent rotation, a regular flashing rhythm, rigid formations whose members
 * rearrange, a slow low glide, mirroring a pursuer. The funny ones are the owner's brief
 * ("maybe do something funny or mysterious"), kept tasteful: nothing slapstick, nothing that
 * breaks the stillness for long.
 */
import { clamp01, smoothRange, stream, unitHash, wrapAngle } from '../motion/rng'

export type IdleId = 'still' | 'turn' | 'bob' | 'pulse' | 'face' | 'drift'
export type ActId = 'formation' | 'mimic' | 'peek' | 'think' | 'signal'

export const IDLE_IDS: readonly IdleId[] = ['still', 'turn', 'bob', 'pulse', 'face', 'drift']
export const ACT_IDS: readonly ActId[] = ['formation', 'mimic', 'peek', 'think', 'signal']

export const IDLE_INFO: Record<IdleId, { label: string; mood: 'chill' | 'mysterious'; note: string }> = {
  still: { label: 'Perfect stillness', mood: 'chill', note: 'Holds dead still in the wind. The documented "stationary in winds aloft".' },
  turn: { label: 'Slow rotation', mood: 'chill', note: 'Turns about its axis, one revolution in a minute or more.' },
  bob: { label: 'A bob you almost miss', mood: 'chill', note: 'Rises and settles a few centimetres, slower than breathing.' },
  pulse: { label: 'Lights in a pattern', mood: 'mysterious', note: 'Lights pulse in a seeded rhythm that repeats, like a phrase.' },
  face: { label: 'Turns to face you', mood: 'mysterious', note: 'Slowly yaws until its front is on the observer, then holds.' },
  drift: { label: 'Enormous slow drift', mood: 'mysterious', note: 'A huge hull drifts sideways for minutes, barely moving.' },
}

export const ACT_INFO: Record<ActId, { label: string; mood: 'mysterious' | 'funny'; note: string }> = {
  formation: { label: 'Formation rearranges', mood: 'mysterious', note: 'Lights in formation slide from one rigid pattern to another.' },
  mimic: { label: 'Mimics your last manoeuvre', mood: 'funny', note: 'An orb repeats the vehicle\'s last few seconds of driving, small and a beat late.' },
  peek: { label: 'Peeks from behind a hill', mood: 'funny', note: 'Sinks behind cover, then rises just enough to look, twice.' },
  think: { label: 'Wobbles like it is thinking', mood: 'funny', note: 'An uneven wobble that grows, stops, then a small decided hop.' },
  signal: { label: 'Flashes a phrase', mood: 'mysterious', note: 'All lights flash a short phrase, pause, and flash it again.' },
}

export interface Offset {
  dx: number; dy: number; dz: number
  dyaw: number; dpitch: number; droll: number
  /** 0..1 overall light level, 0.5 a quiet steady glow. */
  lights: number
  /** 0..1 how far a formation has moved from its first pattern to its second. */
  formation: number
}

export function zeroOffset(out: Offset): Offset {
  out.dx = 0; out.dy = 0; out.dz = 0; out.dyaw = 0; out.dpitch = 0; out.droll = 0; out.lights = 0.5; out.formation = 0
  return out
}

/** A recorded vehicle manoeuvre: positions relative to where it started, one per step. */
export interface Trail { dt: number; x: ArrayLike<number>; y: ArrayLike<number>; z: ArrayLike<number> }

export interface BehaviourContext {
  /** The craft's settled pose. */
  hover: { x: number; y: number; z: number; yaw: number }
  /** The observer the craft attends to. */
  observer: { x: number; y: number; z: number }
  /** Half the craft's greatest extent. */
  halfSize: number
  /** The observer's last few seconds of motion, for 'mimic'. */
  trail?: Trail
  /** How far the craft must sink to be behind cover, for 'peek'. */
  coverDrop?: number
}

/** Window envelope: 0 at both ends, 1 in the middle, easing over `ramp` seconds. */
export function envelope(t: number, duration: number, ramp: number): number {
  if (!(duration > 0)) return 0
  const r = Math.min(ramp, duration / 2)
  return smoothRange(0, r, t) * (1 - smoothRange(duration - r, duration, t))
}

/** The craft's front yaw that points at the observer (three.js: yaw 0 faces -z). */
export function yawToward(from: { x: number; z: number }, to: { x: number; z: number }): number {
  return Math.atan2(-(to.x - from.x), -(to.z - from.z))
}

/**
 * A light's level in the 'pulse' and 'signal' patterns. A seeded phrase of short and long
 * notes per light, staggered by the light's index, repeating. Pure, so the lab and any client
 * draw the same lights at the same time.
 */
export function lightPattern(seed: number, light: number, t: number, phrase = false): number {
  const notes = 5 + Math.floor(unitHash(seed, 31) * 4)
  const beat = 0.42 + unitHash(seed, 32) * 0.3
  const rest = phrase ? 2.4 : 0.9
  const cycle = notes * beat + rest
  const local = ((t - (phrase ? 0 : light * beat * 0.5)) % cycle + cycle) % cycle
  const n = Math.floor(local / beat)
  if (n >= notes) return 0.12
  const long = unitHash(seed, 40 + n) > 0.55
  const within = (local - n * beat) / beat
  const on = long ? within < 0.85 : within < 0.35
  return on ? 1 : 0.12
}

/** Positions of `count` formation lights, metres in craft space, morphing from pattern A to B. */
export function formationSlots(seed: number, count: number, morph: number, spacing: number, out: Float32Array): Float32Array {
  const rnd = stream(seed ^ 0x5a17)
  const shapes = ['line', 'vee', 'arc', 'ring'] as const
  const a = shapes[Math.floor(rnd() * shapes.length)]
  let b = shapes[Math.floor(rnd() * shapes.length)]
  if (b === a) b = shapes[(shapes.indexOf(a) + 1) % shapes.length]
  const m = clamp01(morph)
  const place = (shape: typeof shapes[number], i: number, o: number[]) => {
    const c = (count - 1) / 2
    const k = i - c
    switch (shape) {
      case 'line': o[0] = k * spacing; o[1] = 0; o[2] = 0; break
      case 'vee': o[0] = k * spacing; o[1] = 0; o[2] = Math.abs(k) * spacing * 0.8; break
      case 'arc': { const ang = (k / Math.max(1, c)) * 1.1; o[0] = Math.sin(ang) * spacing * c; o[1] = 0; o[2] = (1 - Math.cos(ang)) * spacing * c; break }
      case 'ring': { const ang = (i / count) * Math.PI * 2; o[0] = Math.cos(ang) * spacing * count / 6.283 * 1.2; o[1] = 0; o[2] = Math.sin(ang) * spacing * count / 6.283 * 1.2; break }
    }
  }
  const pa = [0, 0, 0], pb = [0, 0, 0]
  for (let i = 0; i < count; i++) {
    place(a, i, pa); place(b, i, pb)
    // Each member moves on its own beat: rigid patterns, members not in step.
    const lag = (i / Math.max(1, count - 1)) * 0.35
    const mi = smoothRange(lag, lag + 0.65, m)
    out[i * 3] = pa[0] + (pb[0] - pa[0]) * mi
    out[i * 3 + 1] = pa[1] + (pb[1] - pa[1]) * mi + Math.sin(mi * Math.PI) * spacing * 0.25
    out[i * 3 + 2] = pa[2] + (pb[2] - pa[2]) * mi
  }
  return out
}

/** Idle offset at time t into an idle window of `duration`. */
export function idleOffset(id: IdleId, seed: number, t: number, duration: number, ctx: BehaviourContext, out: Offset): Offset {
  zeroOffset(out)
  const env = envelope(t, duration, 3)
  const u = (k: number) => unitHash(seed, 500, k)
  switch (id) {
    case 'still':
      break
    case 'turn': {
      const period = 50 + u(1) * 60
      const dir = u(2) > 0.5 ? 1 : -1
      // Rotation accumulates, so it eases in and holds where it got to rather than unwinding.
      const ramp = Math.min(4, duration / 2)
      const eff = t < ramp ? (t * t) / (2 * ramp) : t - ramp / 2
      out.dyaw = dir * (eff / period) * Math.PI * 2
      break
    }
    case 'bob': {
      const period = 7 + u(1) * 5
      out.dy = Math.sin((t / period) * Math.PI * 2) * Math.max(0.03, ctx.halfSize * 0.012) * env
      out.droll = Math.sin((t / period) * Math.PI * 2 + 1.3) * 0.004 * env
      break
    }
    case 'pulse':
      out.lights = 0.5 + (lightPattern(seed, 0, t) - 0.5) * env
      break
    case 'face': {
      const want = wrapAngle(yawToward(ctx.hover, ctx.observer) - ctx.hover.yaw)
      // Turns at a fixed slow rate, so a big turn takes longer, then holds.
      const rate = 0.08 + u(1) * 0.06
      const ramp = Math.min(Math.abs(want) / rate, duration * 0.6)
      // It keeps the heading it turned to: the encounter carries the idle's last yaw onwards.
      out.dyaw = want * smoothRange(1.5, 1.5 + ramp, t)
      break
    }
    case 'drift': {
      const ang = u(1) * Math.PI * 2
      const reach = Math.min(60, 6 + ctx.halfSize * 0.15)
      const s = Math.sin(Math.PI * Math.min(1, Math.max(0, t / Math.max(1e-6, duration))))
      out.dx = Math.cos(ang) * reach * s * s
      out.dz = Math.sin(ang) * reach * s * s
      out.droll = 0.006 * Math.sin(t * 0.07) * env
      break
    }
  }
  return out
}

/** Act offset at time t into an act window of `duration`. */
export function actOffset(id: ActId, seed: number, t: number, duration: number, ctx: BehaviourContext, out: Offset): Offset {
  zeroOffset(out)
  const env = envelope(t, duration, 1.5)
  const u = (k: number) => unitHash(seed, 600, k)
  switch (id) {
    case 'formation': {
      // Slide to the second pattern, hold, and slide back before it leaves.
      out.formation = smoothRange(0.5, duration * 0.45, t) * (1 - smoothRange(duration * 0.7, duration - 0.5, t))
      break
    }
    case 'mimic': {
      const tr = ctx.trail
      if (!tr || tr.x.length < 2) break
      const scale = Math.min(0.6, Math.max(0.15, ctx.halfSize / 4))
      const span = (tr.x.length - 1) * tr.dt
      const delay = 0.6
      const local = Math.min(span, Math.max(0, t - delay))
      const f = local / tr.dt
      const i = Math.min(tr.x.length - 2, Math.floor(f))
      const w = f - i
      const at = (a: ArrayLike<number>) => a[i] + (a[i + 1] - a[i]) * w
      // Relative to the observer's heading at the start, mapped into the craft's frame.
      const yaw = ctx.hover.yaw
      const lx = at(tr.x) * scale, lz = at(tr.z) * scale
      out.dx = (lx * Math.cos(yaw) + lz * Math.sin(yaw)) * env
      out.dz = (-lx * Math.sin(yaw) + lz * Math.cos(yaw)) * env
      out.dy = at(tr.y) * scale * env
      const j = Math.min(tr.x.length - 2, i)
      const vx = tr.x[j + 1] - tr.x[j], vz = tr.z[j + 1] - tr.z[j]
      out.droll = Math.max(-0.4, Math.min(0.4, -vx * 0.6)) * env
      out.dpitch = Math.max(-0.3, Math.min(0.3, vz * 0.3)) * env
      break
    }
    case 'peek': {
      // Down behind cover, two careful looks, then back up to where it was.
      const drop = ctx.coverDrop ?? Math.max(4, ctx.halfSize * 2)
      const T = duration
      const sink = smoothRange(0.3, T * 0.2, t) * (1 - smoothRange(T * 0.85, T - 0.2, t))
      const look1 = smoothRange(T * 0.3, T * 0.38, t) * (1 - smoothRange(T * 0.46, T * 0.5, t))
      const look2 = smoothRange(T * 0.58, T * 0.64, t) * (1 - smoothRange(T * 0.72, T * 0.78, t))
      const peekH = Math.max(0.6, ctx.halfSize * 0.8)
      out.dy = -drop * sink + (look1 + look2 * 1.15) * peekH
      out.droll = (look1 * 0.12 - look2 * 0.15)
      out.dx = (look2 - look1) * ctx.halfSize * 0.6
      break
    }
    case 'think': {
      const T = duration
      const ph = u(1) * 6.28
      const grow = smoothRange(0, T * 0.6, t) * (1 - smoothRange(T * 0.6, T * 0.65, t))
      out.droll = (Math.sin(t * 5.1 + ph) * 0.09 + Math.sin(t * 8.3) * 0.04) * grow
      out.dpitch = Math.sin(t * 3.7 + ph * 2) * 0.06 * grow
      // The decision: a single small hop, up and down, after a beat of stillness.
      const hop = smoothRange(T * 0.72, T * 0.78, t) * (1 - smoothRange(T * 0.78, T * 0.88, t))
      out.dy = hop * Math.max(0.3, ctx.halfSize * 0.35)
      out.lights = 0.5 + 0.4 * hop
      break
    }
    case 'signal':
      out.lights = 0.5 + (lightPattern(seed, 0, t, true) - 0.5) * env
      break
  }
  return out
}
