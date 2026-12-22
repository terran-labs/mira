/**
 * An encounter: one craft's visit, as a small deterministic state machine
 *
 *   arrive -> settle -> idle -> act (sometimes) -> depart -> gone
 *
 * The whole visit is planned up front from a seed and a start time, so it is a timeline, not a
 * process: `encounterAt(plan, t)` answers what is happening at any time t, on any client, with
 * no messages. Every phase has a finite length, so every encounter reaches depart and then
 * gone (tests/ufo/encounter.test.ts holds that).
 *
 * How a room would share one (proposal, nothing in the game or the room server changes here):
 * a world already shares its seed (`world.seed`, a world-scope parameter every client receives
 * in the room's welcome) and a clock (the room server's time, `serverTime` in the welcome and
 * in each pong, which src/net/Clock.ts turns into `ServerClock.now()` on every client). Split
 * that clock into slots of `ufo.encounterMinutes`; `encounterForSlot(worldSeed, slot)` decides
 * from the two alone whether the slot holds a visit and plans it. Every client computes the same
 * plan and samples it at the same server time, so everyone sees the same craft in the same
 * place doing the same thing. Nothing new crosses the network. A solo world uses its own clock.
 * The one exception is 'mimic', which copies a vehicle's driving: for it to look the same to
 * everyone it must copy one agreed vehicle (the room's host, whose pose every client already
 * receives), not each player's own.
 */
import { arrivalPlan, departurePlan, emptySample, sanitizeSample, type ArrivalKind, type DepartureKind, type Hover, type MotionPlan, type MotionSample, type Timing } from '../motion/trajectories'
import { ACT_IDS, IDLE_IDS, actOffset, idleOffset, zeroOffset, type ActId, type BehaviourContext, type IdleId, type Offset } from './behaviours'
import { pick, smoothRange, unitHash } from '../motion/rng'
import { hiddenBeyond } from '../motion/planet'

/** 'waiting' is before the visit begins: nothing of the craft is here yet. */
export type Phase = 'waiting' | 'arrive' | 'settle' | 'idle' | 'act' | 'depart' | 'gone'
export const PHASE_ORDER: readonly Phase[] = ['waiting', 'arrive', 'settle', 'idle', 'act', 'depart', 'gone']

export interface PhaseSpan { phase: Phase; start: number; end: number }

export interface EncounterOptions {
  seed: number
  /** World time (seconds) the arrival begins. */
  start: number
  hover: Hover
  R: number
  eye: number
  halfSize: number
  timing?: Partial<Timing>
  idleSeconds?: number
  actChance?: number
  /** Force choices (the lab does); otherwise each is drawn from the seed. */
  arrival?: ArrivalKind
  departure?: DepartureKind
  idle?: IdleId
  act?: ActId | 'none'
}

export interface EncounterPlan {
  readonly seed: number
  readonly start: number
  readonly end: number
  readonly hover: Hover
  readonly arrival: MotionPlan
  readonly departure: MotionPlan
  readonly idle: IdleId
  readonly act: ActId | null
  readonly spans: readonly PhaseSpan[]
  readonly halfSize: number
  /** Yaw the idle ends on (a slow turn keeps its heading); act and departure start from it. */
  readonly idleEndYaw: number
  /**
   * What 'turns to face you' faces: the observer as the visit was planned, fixed for the whole
   * visit, so every player sampling the same plan sees the same heading.
   */
  readonly faceTarget: { readonly x: number; readonly y: number; readonly z: number }
}

export interface EncounterState { phase: Phase; local: number; duration: number }

const ARRIVALS_DRAWN: readonly ArrivalKind[] = ['fold', 'shimmer', 'condense', 'pop', 'plunge', 'horizon', 'horizon', 'present']
const DEPARTURES_DRAWN: readonly DepartureKind[] = ['streak', 'streak', 'fade', 'fold', 'ascend']

export function planEncounter(o: EncounterOptions, ctx?: Omit<BehaviourContext, 'hover' | 'halfSize'>): EncounterPlan {
  const u = (k: number) => unitHash(o.seed, 700, k)
  const arrivalKind = o.arrival ?? pick(ARRIVALS_DRAWN, u(1))
  const departureKind = o.departure ?? pick(DEPARTURES_DRAWN, u(2))
  const idle = o.idle ?? pick(IDLE_IDS, u(3))
  const actChance = o.actChance ?? 0.6
  const act: ActId | null = o.act === 'none' ? null : o.act ?? (u(4) < actChance ? pick(ACT_IDS, u(5)) : null)
  const planOpts = { seed: o.seed, hover: o.hover, R: o.R, eye: o.eye, halfSize: o.halfSize, timing: o.timing }
  const arrival = arrivalPlan(arrivalKind, planOpts)
  const settleT = arrivalKind === 'plunge' ? 2.2 : arrivalKind === 'present' ? 0 : 1.2
  const idleT = Math.max(2, Number.isFinite(o.idleSeconds) ? o.idleSeconds! : 26)
  const actT = act ? actLength(act) : 0
  const behaviourCtx: BehaviourContext = { hover: o.hover, halfSize: o.halfSize, observer: ctx?.observer ?? { x: 0, y: 0, z: 0 }, trail: ctx?.trail, coverDrop: ctx?.coverDrop }
  const endOffset = idleOffset(idle, o.seed, idleT, idleT, behaviourCtx, zeroOffset({} as Offset))
  const idleEndYaw = o.hover.yaw + (Number.isFinite(endOffset.dyaw) ? endOffset.dyaw : 0)
  const departure = departurePlan(departureKind, { ...planOpts, hover: { ...o.hover, yaw: idleEndYaw } })
  const spans: PhaseSpan[] = []
  let t = o.start
  const push = (phase: Phase, d: number) => { spans.push({ phase, start: t, end: t + d }); t += d }
  push('arrive', arrival.duration)
  push('settle', settleT)
  push('idle', idleT)
  push('act', actT)
  push('depart', departure.duration)
  const faceTarget = { ...behaviourCtx.observer }
  return { seed: o.seed, start: o.start, end: t, hover: o.hover, arrival, departure, idle, act, spans, halfSize: o.halfSize, idleEndYaw, faceTarget }
}

/** Seconds an act lasts. */
export function actLength(act: ActId): number {
  return act === 'formation' ? 16 : act === 'mimic' ? 9 : act === 'peek' ? 14 : act === 'think' ? 7 : 11
}

/** Where in its timeline the encounter is at time t: 'waiting' before it starts. */
export function encounterAt(plan: EncounterPlan, t: number): EncounterState {
  if (!(t >= plan.start)) return { phase: 'waiting', local: t - plan.start, duration: 0 }
  for (const s of plan.spans) {
    if (t < s.end) return { phase: s.phase, local: t - s.start, duration: s.end - s.start }
  }
  return { phase: 'gone', local: t - plan.end, duration: 0 }
}

/** The phases an encounter passes through in order, skipping empty ones. */
export function phasesOf(plan: EncounterPlan): Phase[] {
  return [...plan.spans.filter(s => s.end > s.start).map(s => s.phase), 'gone']
}

const scratchOffset = zeroOffset({} as Offset)
const scratchHover: Hover = { x: 0, y: 0, z: 0, yaw: 0 }

/** The craft's pose and effects at time t. `ctx` supplies the observer and any trail. */
export function sampleEncounter(plan: EncounterPlan, t: number, ctx: Omit<BehaviourContext, 'hover' | 'halfSize'>, out: MotionSample = emptySample()): MotionSample {
  const st = encounterAt(plan, t)
  // Everything a behaviour does is decided by the plan, not by a live observer, so players
  // agree: 'face' turns to the plan's face target (the trail and cover are the caller's).
  const bctx: BehaviourContext = { ...ctx, observer: plan.faceTarget, hover: plan.hover, halfSize: plan.halfSize }
  const h = plan.hover
  switch (st.phase) {
    case 'waiting':
      // Not here yet: wherever the arrival will begin, with no presence at all.
      plan.arrival.sample(0, out)
      out.presence = 0
      break
    case 'arrive':
      plan.arrival.sample(st.local, out)
      break
    case 'settle': {
      plan.arrival.sample(plan.arrival.duration, out)
      // After a dead stop, the faintest overshoot and settle, as if the stop cost nothing.
      const e = Math.exp(-st.local * 3.5)
      const amp = plan.arrival.kind === 'plunge' ? Math.max(0.05, plan.halfSize * 0.04) : Math.max(0.02, plan.halfSize * 0.01)
      out.dissolve = 0
      out.y = h.y - Math.sin(st.local * 7) * amp * e
      out.mist *= 1 - smoothRange(0, st.duration, st.local)
      break
    }
    case 'idle': {
      plan.arrival.sample(plan.arrival.duration, out)
      out.mist = 0; out.ring = 0
      idleOffset(plan.idle, plan.seed, st.local, st.duration, bctx, scratchOffset)
      applyOffset(out, scratchOffset)
      break
    }
    case 'act': {
      plan.arrival.sample(plan.arrival.duration, out)
      out.mist = 0; out.ring = 0
      out.yaw = plan.idleEndYaw
      scratchHover.x = h.x; scratchHover.y = h.y; scratchHover.z = h.z; scratchHover.yaw = plan.idleEndYaw
      actOffset(plan.act!, plan.seed, st.local, st.duration, { ...bctx, hover: scratchHover }, scratchOffset)
      applyOffset(out, scratchOffset)
      break
    }
    case 'depart':
      plan.departure.sample(st.local, out)
      break
    case 'gone':
      plan.departure.sample(plan.departure.duration, out)
      out.presence = 0
      break
  }
  return sanitizeSample(out, h)
}

/** The current formation morph (0..1), for craft made of lights in formation. */
export function formationAt(plan: EncounterPlan, t: number, ctx: Omit<BehaviourContext, 'hover' | 'halfSize'>): number {
  const st = encounterAt(plan, t)
  if (st.phase !== 'act' || plan.act !== 'formation') return 0
  return actOffset('formation', plan.seed, st.local, st.duration, { ...ctx, hover: plan.hover, halfSize: plan.halfSize }, scratchOffset).formation
}

function applyOffset(out: MotionSample, o: Offset): void {
  out.x += o.dx; out.y += o.dy; out.z += o.dz
  out.yaw += o.dyaw; out.pitch += o.dpitch; out.roll += o.droll
  out.lights = o.lights
}

// ---------------------------------------------------------------------------------------
// Scheduling from the world seed and the shared clock (a proposal; see the header)
// ---------------------------------------------------------------------------------------

export interface ScheduleOptions {
  /** Slot length, seconds. */
  slotSeconds: number
  /** Chance a slot holds a visit. */
  chance: number
  R: number
  eye: number
  idleSeconds?: number
  actChance?: number
  timing?: Partial<Timing>
  /** Centre of the world the craft visit (flat metres), and how far from it they may hover. */
  centre?: { x: number; z: number }
  spread?: number
}

/** The visit planned for slot `slot` of a world, or null if that slot is empty. Pure. */
export function encounterForSlot(worldSeed: number, slot: number, o: ScheduleOptions): EncounterPlan | null {
  const u = (k: number) => unitHash(worldSeed, slot, 900 + k)
  if (!(u(0) < o.chance)) return null
  const seed = (Math.imul(worldSeed | 0, 0x9e3779b1) ^ Math.imul(slot | 0, 0x85ebca6b)) | 0
  const spread = o.spread ?? 500
  const ang = u(1) * Math.PI * 2
  const rad = Math.sqrt(u(2)) * spread
  const huge = u(3) < 0.12
  const halfSize = huge ? 120 + u(4) * 400 : 3 + u(4) * 20
  const altitude = huge ? halfSize * (1.2 + u(5)) : 20 + u(5) * 80
  const c = o.centre ?? { x: 0, z: 0 }
  const hover: Hover = { x: c.x + Math.cos(ang) * rad, y: altitude, z: c.z + Math.sin(ang) * rad, yaw: u(6) * Math.PI * 2 }
  const idleSeconds = (o.idleSeconds ?? 26) * (huge ? 6 : 1)
  const plan = planEncounter({ seed, start: 0, hover, R: o.R, eye: o.eye, halfSize, timing: o.timing, idleSeconds, actChance: o.actChance })
  // Start inside the slot so the whole visit fits before the next slot begins.
  const room = Math.max(0, o.slotSeconds - (plan.end - plan.start))
  const start = slot * o.slotSeconds + u(7) * room
  return planEncounter({ seed, start, hover, R: o.R, eye: o.eye, halfSize, timing: o.timing, idleSeconds, actChance: o.actChance,
    arrival: plan.arrival.kind as ArrivalKind, departure: plan.departure.kind as DepartureKind, idle: plan.idle, act: plan.act ?? 'none' })
}

/** How many slots back a visit can still be running: a visit can outlast its own slot. */
const LOOKBACK_SECONDS = 3600

/**
 * The visit live at world time t, if any. A visit longer than its slot runs on into the next
 * ones, so earlier slots are checked too; if two overlap, the one that began first is returned.
 */
export function encounterAtTime(worldSeed: number, t: number, o: ScheduleOptions): EncounterPlan | null {
  if (!Number.isFinite(t) || !Number.isFinite(o.slotSeconds) || !(o.slotSeconds > 0)) return null
  const now = Math.floor(t / o.slotSeconds)
  const back = Math.min(64, Math.ceil(LOOKBACK_SECONDS / Math.max(1, o.slotSeconds)))
  let live: EncounterPlan | null = null
  for (let slot = now; slot >= now - back; slot--) {
    const plan = encounterForSlot(worldSeed, slot, o)
    if (plan && plan.start <= t && t < plan.end && (!live || plan.start < live.start)) live = plan
  }
  return live
}

/** For the notes: how far out a craft of this size at this height must arrive to be unseen. */
export function unseenArrivalDistance(R: number, eye: number, altitude: number, halfSize: number): number {
  return hiddenBeyond(R, eye, altitude + halfSize)
}

export function emptyEncounterSample(): MotionSample { return emptySample() }
