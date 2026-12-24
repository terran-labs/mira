/**
 * UFO Studies (issue #630): the motion studies the lab page mounts.
 *
 *  - arrivals: "Arrivals and departures" on a curved planet with a real horizon
 *  - behaviour: an encounter's idle and act behaviours
 *  - tractor-beam: the two tractor beam variants side by side
 *
 * Each study follows the page's mount contract (src/dev/theLab/ufoStudiesMounts.ts on branch
 * ufo/craft-lab, copied structurally in ./contract.ts): `mount(container, ctx)` builds its
 * scene, compiles every material before it shows anything, and returns a function that
 * releases all of it.
 */
import * as THREE from 'three/webgpu'
import type { UfoLabContext, UfoLabStudy } from './contract'
import { Theatre, labGround } from './theatre'
import { BeamLight, Motes, Seam, Streak, Wisps } from './fx'
import { ACTIVE_CRAFT_CHOICE_IDS, CRAFT_CHOICE_LABELS, halfSizeOf, makeCraft, type StudyCraft, type CraftChoiceId } from './craftChoices'
import { ARRIVAL_KINDS, ARRIVAL_LABELS, DEPARTURE_KINDS, DEPARTURE_LABELS, emptySample, type ArrivalKind, type DepartureKind, type Hover, type MaterialiseLook, type MotionSample } from './trajectories'
import { planEncounter, sampleEncounter, encounterAt, formationAt, type EncounterPlan, type Phase } from '../encounter/machine'
import { ACT_IDS, ACT_INFO, IDLE_IDS, IDLE_INFO, lightPattern, type ActId, type IdleId, type Trail } from '../encounter/behaviours'
import { beamLevel, makeBody, stepBody, type Beam, type BeamVariant, type Body } from '../encounter/tractor'
import { hiddenBeyond } from './planet'
import { unitHash } from './rng'
import { button, check, choices, dial, fieldset, readChoice, readSeed, select, seedField } from './controls'
import { renderNotes } from '../encounter/notes'
import { ufoActChance, ufoBeamLift, ufoBeamRadius, ufoBeamSeconds, ufoBeamStrength, ufoCruiseSpeed, ufoDepartSeconds, ufoHoverAltitude, ufoHoverDistance, ufoIdleSeconds, ufoMaterialiseSeconds, ufoPlungeHeight, ufoPlungeSpeed } from './params'
import { UfoSound } from '../../../audio/ufo/stage'
import { familyFor } from '../../../audio/ufo/voices'

const MATERIALISE: readonly ArrivalKind[] = ['fold', 'shimmer', 'condense', 'pop']

function timing() {
  return {
    materialise: ufoMaterialiseSeconds.value, depart: ufoDepartSeconds.value, cruiseSpeed: ufoCruiseSpeed.value,
    plungeSpeed: ufoPlungeSpeed.value, plungeHeight: ufoPlungeHeight.value,
  }
}

/** Effects every craft can show, built once per study. */
class CraftFx {
  readonly seam = new Seam()
  readonly motes = new Motes()
  readonly ring = new Wisps('ring', 90)
  readonly spill = new Wisps('spill', 140, 0xe9edf0)
  readonly streak = new Streak()
  private readonly history: { t: number; p: THREE.Vector3 }[] = []
  private readonly head = new THREE.Vector3()
  constructor(scene: THREE.Scene) {
    scene.add(this.seam.sprite, this.motes.mesh, this.ring.mesh, this.spill.mesh, this.streak.mesh)
  }
  update(th: Theatre, craft: StudyCraft, s: MotionSample, now: number): void {
    const half = halfSizeOf(craft)
    const p = th.bend(s.x, s.y, s.z, this.head)
    this.seam.place(p.x, p.y, p.z, half * 2.2, Math.max(0, s.glow) * (s.fold < 0.999 ? 1 : 0.35) * (s.presence < 1 || s.fold < 1 ? 1 : 0))
    this.motes.set(p.x, p.y, p.z, half, s.condense, s.condense < 0.999 ? 1 : 0)
    const ground = labGround(s.x, s.z)
    const g = th.bend(s.x, Math.min(s.y, ground + Math.max(2, half * 0.6)), s.z)
    this.ring.set(p.x, (p.y + g.y) / 2, p.z, Math.max(2.5, half * 0.9), half, s.ring, s.mist)
    // A huge hull trails mist over its crest while it is here.
    const env = craft.anchors.hullEnvelope
    const spill = craft.id === 'monolith' ? s.presence * (1 - s.dissolve) : 0
    this.spill.set(p.x, p.y + env.topY * 0.92, p.z, Math.max(...env.sections.map(x => x.rx)) * 0.55, (env.topY - env.bottomY) * 1.05, 0, spill * 0.9)
    // The streak: from where it was a breath ago to where it is.
    // The study clock can jump back (a loop, Replay, a new plan) or stand still (paused, or
    // frozen by a link switch): drop anything not from the last breath of this clock, and
    // keep one entry per moment, so the history never grows and never reaches across a reset.
    const h = this.history
    while (h.length && (h[0].t > now || now - h[0].t > 0.14)) h.shift()
    const last = h[h.length - 1]
    if (last && last.t === now) last.p.copy(p)
    else h.push({ t: now, p: p.clone() })
    const speed = Math.hypot(s.vx, s.vy, s.vz)
    const lvl = s.stretch > 1.05 && speed > 40 ? Math.min(1, (s.stretch - 1) / 6) : 0
    // At least a few pixels wide however far it is: a streak exists to be seen.
    this.streak.place(this.history[0].p, p, Math.max(0.6, half * 0.7, th.camera.position.distanceTo(p) * 0.004), lvl * 1.6, th.camera)
  }
  dispose(): void { this.seam.dispose(); this.motes.dispose(); this.ring.dispose(); this.spill.dispose(); this.streak.dispose() }
}

/**
 * The craft a study shows. A new choice is built hidden, compiled against the scene, and only
 * then swapped in for the old one, which is released: nothing builds in view, and a study
 * holds one craft at a time however many the picker offers.
 */
class Hangar {
  current: StudyCraft
  private key: string
  constructor(private readonly th: Theatre, id: CraftChoiceId, seed: number) {
    this.current = this.build(id, seed)
    this.th.scene.add(this.current.object)
    this.current.object.visible = true
    this.key = id + ':' + seed
  }
  private build(id: CraftChoiceId, seed: number): StudyCraft {
    const c = makeCraft(id, seed)
    c.object.visible = false
    return c
  }
  /** The craft for this choice and seed, built and compiled first if it is new. */
  async show(id: CraftChoiceId, seed: number): Promise<StudyCraft> {
    const key = id + ':' + seed
    if (key === this.key) return this.current
    this.key = key
    const next = this.build(id, seed)
    this.th.status.textContent = 'Preparing the craft…'
    await this.th.compile(next.object)
    this.th.status.textContent = ''
    // Compiled outside the scene, so the live view never draws it half-placed; it joins now.
    if (this.key !== key) { next.dispose(); return this.current }
    const old = this.current
    this.th.scene.remove(old.object)
    old.dispose()
    this.th.scene.add(next.object)
    next.object.visible = true
    this.current = next
    return next
  }
  dispose(): void { this.current.dispose() }
}

function hoverFor(craft: StudyCraft, seed: number, bearingJitter = 0.25): Hover {
  const half = halfSizeOf(craft)
  // A huge hull hovers close enough to stay above the horizon for a driver (see the notes).
  const dist = Math.max(ufoHoverDistance.value, half * 2.2)
  const alt = Math.max(ufoHoverAltitude.value, half * 1.25 + 6)
  const b = (unitHash(seed, 77) - 0.5) * bearingJitter
  const x = Math.sin(b) * dist, z = -Math.cos(b) * dist
  return { x, z, y: labGround(x, z) + alt, yaw: unitHash(seed, 78) * Math.PI * 2 }
}

function pathOf(plan: EncounterPlan, points = 90): number[] {
  const out: number[] = []
  const s = emptySample()
  const ctx = { observer: { x: 0, y: 0, z: 0 } }
  for (let i = 0; i <= points; i++) {
    const t = plan.start + ((plan.end - plan.start) * i) / points
    sampleEncounter(plan, t, ctx, s)
    if (s.presence > 0) out.push(s.x, s.y, s.z)
  }
  return out
}

/** Sound for a study: follows the craft, marks phase changes with events and silence. */
class StudySound {
  readonly sound: UfoSound
  private departTimer = 0
  constructor(portal: boolean) { this.sound = new UfoSound(portal) }
  dispose(): void { clearTimeout(this.departTimer); this.sound.dispose() }
  private lastPhase: Phase | null = null
  private readonly v = new THREE.Vector3()
  private readonly r = new THREE.Vector3()
  follow(th: Theatre, craft: StudyCraft, plan: EncounterPlan, s: MotionSample, t: number): void {
    if (!this.sound.enabled) return
    this.sound.setCraft(familyFor(craft.classId, craft.scale, craft.form), craft.seed, craft.scale)
    const eye = th.eyePosition(this.v)
    const p = th.bend(s.x, s.y, s.z, this.r)
    const d = eye.distanceTo(p)
    const dir = p.clone().sub(eye).normalize()
    const radial = s.vx * dir.x + s.vy * dir.y + s.vz * dir.z
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(th.camera.quaternion)
    this.sound.follow(d, radial, s.presence, dir.dot(right), s.lights)
    const phase = encounterAt(plan, t).phase
    if (phase !== this.lastPhase) {
      if (phase === 'arrive') {
        if (MATERIALISE.includes(plan.arrival.kind as ArrivalKind)) this.sound.event('materialise', d, plan.arrival.kind as MaterialiseLook)
        this.sound.hush(1, plan.arrival.kind === 'pop' ? 0.6 : 4)
      }
      if (phase === 'idle' && plan.arrival.kind === 'present') this.sound.hush(1, 2)
      if (phase === 'depart') {
        if (plan.departure.kind === 'streak') { clearTimeout(this.departTimer); this.departTimer = window.setTimeout(() => { this.sound.event('depart', d); this.sound.release() }, 340) }
        else this.sound.hush(0, plan.departure.duration)
      }
      this.lastPhase = phase
    }
  }
  reset(): void { this.lastPhase = null }
}

function soundToggle(parent: HTMLElement, sound: UfoSound, signal: AbortSignal): void {
  check(parent, 'Sound (synthesised, starts on this click)', false, on => { if (on) void sound.enable(); else sound.disable() }, signal)
}

// ---------------------------------------------------------------------------------------
// Arrivals and departures
// ---------------------------------------------------------------------------------------

function mountArrivals(container: HTMLElement, ctx: UfoLabContext): () => void {
  const ac = new AbortController()
  const signal = AbortSignal.any([ac.signal, ctx.signal])
  const q = ctx.query
  const state = {
    arrival: readChoice(q, 'u.arrival', ARRIVAL_KINDS, 'horizon'),
    departure: readChoice(q, 'u.depart', DEPARTURE_KINDS, 'streak'),
    craft: readChoice(q, 'u.craft', ACTIVE_CRAFT_CHOICE_IDS, 'triangle'),
    seed: readSeed(q, 'u.seed', 630),
    playing: true,
  }
  // u.at=<seconds> opens the study frozen at that moment of its loop (a link to one moment).
  const at = Number(q.get('u.at'))
  const frozenAt = q.has('u.at') && Number.isFinite(at) ? at : null
  const th = new Theatre(container, {
    title: 'Arrivals and departures', signal, diagram: true, shared: ctx.views,
    views: [{ id: 'eye', label: 'Driver\'s eye, 2 m' }, { id: 'flight', label: 'Flying, 120 m' }, { id: 'orbit', label: 'The whole planet' }],
  })
  const hangar = new Hangar(th, state.craft, state.seed)
  const fx = new CraftFx(th.scene)
  const audio = new StudySound(ctx.portal)
  let craft = hangar.current
  let plan!: EncounterPlan
  let clock = 0
  const sample = emptySample()
  const levels = new Float32Array(16)

  /** Switch craft if the choice changed (compiled before it shows), then plan the visit again. */
  const replan = async () => {
    craft = await hangar.show(state.craft, state.seed)
    if (!signal.aborted) applyPlan()
  }
  const applyPlan = () => {
    const hover = hoverFor(craft, state.seed)
    plan = planEncounter({
      seed: state.seed, start: 1.2, hover, R: th.R, eye: 2, halfSize: halfSizeOf(craft), timing: timing(),
      // Already there: it stays until well after the observer has crested the ridge.
      idleSeconds: state.arrival === 'present' ? 16 : 7, arrival: state.arrival, departure: state.departure, idle: 'bob', act: 'none',
    })
    th.diagramState.path = pathOf(plan)
    th.diagramState.half = halfSizeOf(craft)
    clock = 0
    audio.reset()
    const top = hover.y + halfSizeOf(craft)
    const hide = hiddenBeyond(th.R, 2, top)
    const dist = Math.hypot(hover.x, hover.z)
    const words: Record<ArrivalKind, string> = {
      horizon: `Born on the surface ${Math.round(Math.hypot(plan.arrival.sample(0, emptySample()).x, plan.arrival.sample(0, emptySample()).z))} m out, below a driver's horizon; level flight and the planet's curve bring it up over the edge.`,
      plunge: `Drops ${Math.round(ufoPlungeHeight.value)} m in ${(plan.arrival.duration).toFixed(1)} s and stops dead, no braking arc.`,
      present: 'No arrival at all. Crest the ridge and it is simply there.',
      fold: 'A seam of light opens, and the craft unfolds out of it.',
      shimmer: 'A shimmer in the air resolves into a hull.',
      condense: 'Scattered motes of light gather and become the craft.',
      pop: 'Nothing, then a craft, and a ring of displaced air and mist.',
    }
    th.setCaption(`${words[state.arrival]} Hovering ${Math.round(dist)} m away; from a driver's eye it would hide beyond ${Math.round(hide)} m.`)
    th.diagramState.label = ARRIVAL_LABELS[state.arrival]
  }

  // Bench.
  const b = th.bench
  const f1 = fieldset(b, 'Arrival')
  choices(f1, ARRIVAL_KINDS, k => ARRIVAL_LABELS[k], state.arrival, k => { state.arrival = k; ctx.save('arrival', k); applyPlan() }, signal)
  const f2 = fieldset(b, 'Departure')
  choices(f2, DEPARTURE_KINDS, k => DEPARTURE_LABELS[k], state.departure, k => { state.departure = k; ctx.save('depart', k); applyPlan() }, signal)
  const f3 = fieldset(b, 'Craft')
  select(f3, ACTIVE_CRAFT_CHOICE_IDS, id => CRAFT_CHOICE_LABELS[id], state.craft, id => { state.craft = id; ctx.save('craft', id); void replan() }, signal)
  seedField(f3, state.seed, v => { state.seed = v; ctx.save('seed', String(v)); void replan() }, signal)
  const f4 = fieldset(b, 'Playback')
  const row = document.createElement('div'); row.className = 'ufs-choices'; f4.append(row)
  const playBtn = button(row, 'Pause', () => { state.playing = !state.playing; playBtn.textContent = state.playing ? 'Pause' : 'Play' }, signal)
  button(row, 'Replay', () => { clock = 0; audio.reset() }, signal)
  button(row, 'Skip to departure', () => { clock = plan.spans.find(x => x.phase === 'depart')!.start - 0.3 }, signal)
  soundToggle(f4, audio.sound, signal)
  audio.sound.watch(th.stage, signal)
  const f5 = fieldset(b, 'Tuning (parameter registry)')
  for (const p of [ufoHoverDistance, ufoHoverAltitude, ufoMaterialiseSeconds, ufoDepartSeconds, ufoCruiseSpeed, ufoPlungeHeight, ufoPlungeSpeed]) dial(f5, p, signal, applyPlan)
  renderNotes(b, ['arrivals', 'entry', 'cost'], 'Notes: horizons, entry, cost')

  applyPlan()
  if (frozenAt !== null) { clock = frozenAt; state.playing = false; playBtn.textContent = 'Play' }
  th.onFrame(dt => {
    if (state.playing) clock += dt
    const present = state.arrival === 'present'
    // Cresting the ridge: the observer walks up and over it during the first nine seconds.
    const walk = present ? Math.min(1, clock / 9) : 1
    th.observer.z = present ? 80 - 70 * (walk * walk * (3 - 2 * walk)) : 0
    th.observer.x = 0
    const t = present ? Math.max(plan.start, clock) : clock
    const observer = { x: th.observer.x, y: 2, z: th.observer.z }
    sampleEncounter(plan, t, { observer }, sample)
    if (t < plan.start) sample.presence = present ? 1 : 0
    th.poseCraft(craft, sample)
    for (let i = 0; i < levels.length; i++) levels[i] = 0.55 + 0.25 * Math.sin(t * 1.3 + i)
    craft.setLightLevels?.(levels)
    craft.update(dt)
    fx.update(th, craft, sample, t)
    th.diagramState.x = sample.x; th.diagramState.y = sample.y; th.diagramState.z = sample.z
    audio.follow(th, craft, plan, sample, t)
    if (clock > plan.end + 2) { clock = 0; audio.reset(); audio.sound.release() }
  })
  void th.prepare()
  return () => { ac.abort(); audio.dispose(); fx.dispose(); hangar.dispose(); th.dispose() }
}

// ---------------------------------------------------------------------------------------
// Behaviour
// ---------------------------------------------------------------------------------------

/** The stand-in vehicle's scripted manoeuvre for the mimic act: a swerve, a hop and a stop. */
export function demoManoeuvre(t: number): { x: number; y: number; z: number; yaw: number } {
  const s = Math.max(0, Math.min(7, t))
  const x = 6 * Math.sin(s * 1.25) * Math.min(1, s / 2) * (1 - Math.max(0, s - 5.5) / 1.5)
  const z = -s * 2.6
  const hop = s > 3 && s < 4 ? Math.sin((s - 3) * Math.PI) * 1.6 : 0
  const yaw = -Math.atan2(6 * 1.25 * Math.cos(s * 1.25) * Math.min(1, s / 2), 2.6) * 0.8
  return { x, y: hop, z, yaw }
}

function demoTrail(): Trail {
  const dt = 0.1, n = 71
  const x = new Float32Array(n), y = new Float32Array(n), z = new Float32Array(n)
  for (let i = 0; i < n; i++) { const p = demoManoeuvre(i * dt); x[i] = p.x; y[i] = p.y; z[i] = p.z }
  return { dt, x, y, z }
}

/** How far a craft at `hover` must sink to be hidden behind the terrain from the eye. */
function coverDropFor(th: Theatre, hover: Hover, half: number): number {
  const eye = th.bend(0, labGround(0, 0) + 2, 0)
  const visible = (drop: number) => {
    const top = th.bend(hover.x, hover.y - drop + half * 0.6, hover.z)
    for (let i = 1; i < 60; i++) {
      const p = eye.clone().lerp(top, i / 60)
      const r = Math.hypot(p.x, p.y + th.R, p.z)
      const ang = Math.acos(Math.min(1, (p.y + th.R) / r))
      const d = ang * th.R
      const hz = Math.hypot(p.x, p.z)
      const fx = hz > 1e-6 ? (p.x / hz) * d : 0, fz = hz > 1e-6 ? (p.z / hz) * d : 0
      if (r - th.R < labGround(fx, fz)) return false
    }
    return true
  }
  let lo = 0, hi = Math.max(1, hover.y - labGround(hover.x, hover.z))
  if (visible(hi)) return hi
  for (let i = 0; i < 18; i++) { const mid = (lo + hi) / 2; if (visible(mid)) lo = mid; else hi = mid }
  return hi + half * 0.2
}

function mountBehaviour(container: HTMLElement, ctx: UfoLabContext): () => void {
  const ac = new AbortController()
  const signal = AbortSignal.any([ac.signal, ctx.signal])
  const q = ctx.query
  const state = {
    idle: readChoice(q, 'u.idle', IDLE_IDS, 'face'),
    act: readChoice(q, 'u.act', [...ACT_IDS, 'none'] as const, 'think') as ActId | 'none',
    craft: readChoice(q, 'u.bcraft', ACTIVE_CRAFT_CHOICE_IDS, 'triangle'),
    seed: readSeed(q, 'u.bseed', 1947),
  }
  const at = Number(q.get('u.bat'))
  const frozenAt = q.has('u.bat') && Number.isFinite(at) ? at : null
  const th = new Theatre(container, {
    title: 'Behaviour', signal, shared: ctx.views,
    views: [{ id: 'eye', label: 'Driver\'s eye' }, { id: 'chase', label: 'Behind the vehicle' }],
  })
  th.chase.target.set(-4, 4, -24); th.chase.distance = 26; th.chase.yaw = 0.25; th.chase.pitch = 0.18
  if (state.act === 'formation') state.craft = 'formation'
  if (state.act === 'mimic') state.craft = 'orb'
  const hangar = new Hangar(th, state.craft, state.seed)
  const fx = new CraftFx(th.scene)
  const audio = new StudySound(ctx.portal)
  // The stand-in vehicle the orb mimics: a small rounded box, nothing more.
  const rover = new THREE.Mesh(new THREE.BoxGeometry(2, 1.1, 3.6), new THREE.MeshStandardNodeMaterial({ color: 0xc9572f, roughness: 0.5, metalness: 0.2 }))
  th.scene.add(rover)
  const trail = demoTrail()
  let craft = hangar.current
  let plan!: EncounterPlan
  let coverDrop = 0
  let clock = 0
  const sample = emptySample()
  const levels = new Float32Array(16)

  /** Formation and mimic need their own craft; switch (compiled before it shows), then plan. */
  const replan = async () => {
    if (state.act === 'formation') state.craft = 'formation'
    if (state.act === 'mimic' && state.craft !== 'orb') state.craft = 'orb'
    craftSelect.value = state.craft
    craft = await hangar.show(state.craft, state.seed)
    if (!signal.aborted) applyPlan()
  }
  const applyPlan = () => {
    const half = halfSizeOf(craft)
    // Behaviour is watched closer than an arrival: two thirds of the hover distance.
    let hover = hoverFor(craft, state.seed, 0)
    hover = { ...hover, x: hover.x * 0.66, z: hover.z * 0.66, y: labGround(hover.x * 0.66, hover.z * 0.66) + (hover.y - labGround(hover.x, hover.z)) * 0.7 }
    if (state.act === 'mimic') hover = { x: 4, z: -38, y: labGround(4, -38) + 9, yaw: 0 }
    if (state.act === 'peek') {
      // Just behind the hill ahead, high enough to be seen until it sinks.
      const x = 34, z = -150
      hover = { x, z, y: labGround(x, z) + Math.max(26, half * 2.4), yaw: 0 }
      coverDrop = coverDropFor(th, hover, half)
    }
    plan = planEncounter({
      seed: state.seed, start: 0.8, hover, R: th.R, eye: 2, halfSize: half, timing: timing(),
      idleSeconds: ufoIdleSeconds.value, actChance: ufoActChance.value,
      arrival: 'fold', departure: 'fade', idle: state.idle, act: state.act,
    }, { observer: { x: 0, y: 2, z: 0 }, trail, coverDrop })
    clock = 0
    audio.reset()
    const idle = IDLE_INFO[state.idle], act = state.act === 'none' ? null : ACT_INFO[state.act]
    th.setCaption(`${idle.label}: ${idle.note}${act ? ` Then: ${act.label.toLowerCase()}. ${act.note}` : ''}`)
  }

  const b = th.bench
  const f1 = fieldset(b, 'While it stays (idle)')
  choices(f1, IDLE_IDS, k => IDLE_INFO[k].label, state.idle, k => { state.idle = k; ctx.save('idle', k); applyPlan() }, signal)
  const f2 = fieldset(b, 'Once, before it leaves (act)')
  choices(f2, [...ACT_IDS, 'none'] as const, k => k === 'none' ? 'Nothing' : ACT_INFO[k].label, state.act, k => { state.act = k; ctx.save('act', k); void replan() }, signal)
  const f3 = fieldset(b, 'Craft and seed')
  const craftSelect = select(f3, ACTIVE_CRAFT_CHOICE_IDS, id => CRAFT_CHOICE_LABELS[id], state.craft, id => { state.craft = id; ctx.save('bcraft', id); void replan() }, signal)
  seedField(f3, state.seed, v => { state.seed = v; ctx.save('bseed', String(v)); void replan() }, signal)
  const f4 = fieldset(b, 'Playback')
  const row = document.createElement('div'); row.className = 'ufs-choices'; f4.append(row)
  button(row, 'Replay', () => { clock = 0; audio.reset() }, signal)
  button(row, 'Skip to the act', () => { const s = plan.spans.find(x => x.phase === 'act' || x.phase === 'depart')!; clock = s.start - 1.5 }, signal)
  soundToggle(f4, audio.sound, signal)
  audio.sound.watch(th.stage, signal)
  const phaseLine = document.createElement('p'); phaseLine.className = 'ufs-note'; f4.append(phaseLine)
  const f5 = fieldset(b, 'Tuning (parameter registry)')
  dial(f5, ufoIdleSeconds, signal, applyPlan)
  renderNotes(b, ['behaviour'], 'Notes: the timeline, sharing it in a room')

  applyPlan()
  if (frozenAt !== null) clock = frozenAt
  th.onFrame(dt => {
    if (frozenAt === null) clock += dt
    const t = clock
    const st = encounterAt(plan, t)
    const actSpan = plan.spans.find(s => s.phase === 'act')!
    // The rover drives its manoeuvre in the seconds before a mimic act, then sits still.
    const roverT = plan.act === 'mimic' ? t - (actSpan.start - 7.4) : -1
    const rp = demoManoeuvre(roverT)
    // Only the mimic act needs the stand-in vehicle; it drives off to the left, ahead of the eye.
    rover.visible = plan.act === 'mimic'
    th.placeObject(rover, -7 + rp.x, labGround(-7 + rp.x, -16 + rp.z) + 0.55 + rp.y, -16 + rp.z, rp.yaw, 0, 0)
    sampleEncounter(plan, t, { observer: { x: 0, y: 2, z: 0 }, trail, coverDrop }, sample)
    if (t < plan.start) sample.presence = 0
    if (plan.act === 'formation') craft.setFormation?.(formationAt(plan, t, { observer: { x: 0, y: 2, z: 0 } }))
    th.poseCraft(craft, sample)
    const patterned = (st.phase === 'idle' && plan.idle === 'pulse') || (st.phase === 'act' && plan.act === 'signal')
    for (let i = 0; i < levels.length; i++) levels[i] = patterned ? lightPattern(plan.seed, i, st.local, plan.act === 'signal' && st.phase === 'act') * 1.4 : 0.35 + sample.lights * 0.6
    craft.setLightLevels?.(levels)
    craft.update(dt)
    fx.update(th, craft, sample, t)
    audio.follow(th, craft, plan, sample, t)
    phaseLine.textContent = `Now: ${st.phase}${st.phase !== 'gone' ? ` (${st.local.toFixed(0)} of ${st.duration.toFixed(0)} s)` : ''}`
    if (t > plan.end + 2.5) { clock = 0; audio.reset(); audio.sound.release() }
  })
  void th.prepare()
  return () => { ac.abort(); audio.dispose(); fx.dispose(); hangar.dispose(); rover.geometry.dispose(); (rover.material as THREE.Material).dispose(); th.dispose() }
}

// ---------------------------------------------------------------------------------------
// Tractor beam
// ---------------------------------------------------------------------------------------

function makeRover(tint: number): THREE.Group {
  const g = new THREE.Group()
  const bodyMat = new THREE.MeshStandardNodeMaterial({ color: tint, roughness: 0.5, metalness: 0.2 })
  const wheelMat = new THREE.MeshStandardNodeMaterial({ color: 0x2a2724, roughness: 0.9 })
  const body = new THREE.Mesh(new THREE.BoxGeometry(2, 0.8, 3.6), bodyMat)
  body.position.y = 0.25
  const cab = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.6, 1.5), bodyMat)
  cab.position.set(0, 0.9, 0.2)
  g.add(body, cab)
  const wheelGeo = new THREE.CylinderGeometry(0.45, 0.45, 0.35, 20)
  wheelGeo.rotateZ(Math.PI / 2)
  for (const [x, z] of [[-1.1, -1.2], [1.1, -1.2], [-1.1, 1.2], [1.1, 1.2]]) {
    const w = new THREE.Mesh(wheelGeo, wheelMat)
    w.position.set(x, -0.15, z)
    g.add(w)
  }
  return g
}

function mountTractor(container: HTMLElement, ctx: UfoLabContext): () => void {
  const ac = new AbortController()
  const signal = AbortSignal.any([ac.signal, ctx.signal])
  const q = ctx.query
  const state = { surface: readChoice(q, 'u.surface', ['dust', 'water'] as const, 'dust'), heavy: q.get('u.heavy') === '1', fight: q.get('u.fight') !== '0' }
  // u.tat=<seconds> runs the first beam to that moment and holds it there.
  const tat = Number(q.get('u.tat'))
  const frozenAt = q.has('u.tat') && Number.isFinite(tat) ? tat : null
  const th = new Theatre(container, {
    title: 'Tractor beam', signal, shared: ctx.views,
    views: [{ id: 'chase', label: 'Side by side' }, { id: 'eye', label: 'From the roadside' }],
  })
  const Z = -22
  th.chase.target.copy(th.bend(0, labGround(0, Z) + 7, Z)); th.chase.distance = 38; th.chase.yaw = 0; th.chase.pitch = 0.1
  const lanes: { variant: BeamVariant; x: number; body: Body; rover: THREE.Group; craft: StudyCraft; beam: BeamLight; dust: Wisps; beamDef: Beam; label: HTMLElement }[] = []
  const water = new THREE.Mesh(new THREE.CircleGeometry(30, 64), new THREE.MeshStandardNodeMaterial({ color: 0x3d6a78, roughness: 0.08, metalness: 0.1 }))
  water.rotation.x = -Math.PI / 2
  water.position.copy(th.bend(0, labGround(0, Z) + 0.08, Z))
  th.scene.add(water)
  const audio = new UfoSound(ctx.portal)
  let clock = 0
  let beamOn = 0
  const sample = emptySample()
  const labelBox = document.createElement('div')
  labelBox.className = 'ufs-choices'
  for (const [variant, x, tint] of [['force', -7, 0xc9572f], ['hold', 7, 0x4f7fb3]] as const) {
    const rover = makeRover(tint)
    th.scene.add(rover)
    const craft = makeCraft('saucer', variant === 'force' ? 11 : 12)
    th.scene.add(craft.object)
    const beam = new BeamLight()
    th.scene.add(beam.group)
    const dust = new Wisps('column', 220, 0xd8c7a6, true)
    th.scene.add(dust.mesh)
    const body = makeBody(x, Z)
    const label = document.createElement('p')
    label.className = 'ufs-note'
    lanes.push({ variant, x, body, rover, craft, beam, dust, label, beamDef: { x, z: Z, radius: 4.5, lift: 1.2, strength: 1.25, start: -100, seconds: 4 } })
  }
  const resetBodies = () => {
    for (const l of lanes) {
      Object.assign(l.body, makeBody(l.x, Z, state.heavy ? 3400 : 1200))
      l.body.y = labGround(l.x, Z) + l.body.ride
    }
  }
  const fire = () => {
    resetBodies()
    beamOn = clock + 0.6
    for (const l of lanes) Object.assign(l.beamDef, {
      start: beamOn, seconds: ufoBeamSeconds.value, lift: ufoBeamLift.value, radius: ufoBeamRadius.value,
      // A heavy vehicle feels the same beam as a smaller pull for its weight.
      strength: ufoBeamStrength.value * (state.heavy ? 1200 / 3400 * 1.6 : 1),
    })
  }

  const b = th.bench
  const intro = document.createElement('p'); intro.className = 'ufs-note'
  intro.textContent = 'Left (orange): (a) a real force you can fight or wait out. Right (blue): (b) a full hold that suspends control. Lab only: nothing here touches the game\'s vehicles or physics.'
  b.append(intro)
  const f1 = fieldset(b, 'Play')
  const row = document.createElement('div'); row.className = 'ufs-choices'; f1.append(row)
  button(row, 'Beam now', fire, signal)
  check(f1, 'The driver tries to steer out', state.fight, v => { state.fight = v; ctx.save('fight', v ? '1' : '0') }, signal)
  check(f1, 'Heavy vehicle (3.4 t instead of 1.2 t)', state.heavy, v => { state.heavy = v; ctx.save('heavy', v ? '1' : '0'); fire() }, signal)
  const fs = fieldset(b, 'Surface')
  choices(fs, ['dust', 'water'] as const, k => k === 'dust' ? 'Dust' : 'Shallow water', state.surface, k => { state.surface = k; ctx.save('surface', k) }, signal)
  soundToggle(f1, audio, signal)
  audio.watch(th.stage, signal)
  for (const l of lanes) f1.append(l.label)
  const f2 = fieldset(b, 'Tuning (parameter registry)')
  for (const p of [ufoBeamLift, ufoBeamSeconds, ufoBeamStrength, ufoBeamRadius]) dial(f2, p, signal)
  renderNotes(b, ['tractor'], 'Notes: the choice, and the rule it touches')
  th.setCaption('Both beams fire together. Watch the controls line under each: the force leaves them to the driver; the hold takes them.')

  resetBodies()
  fire()
  th.onFrame(dt => {
    if (frozenAt !== null) {
      // Step the physics in fixed steps up to the frozen moment once, then hold.
      if (clock >= frozenAt) dt = 0
      else dt = Math.min(1 / 60, frozenAt - clock)
    }
    clock += dt
    if (clock - beamOn > Math.max(9, ufoBeamSeconds.value + 6)) fire()
    water.visible = state.surface === 'water'
    let loudest = 0, lift = 0
    for (const l of lanes) {
      const level = beamLevel(l.beamDef, clock)
      const active = level > 0
      // The driver waits a beat, then steers hard for the edge.
      const trying = state.fight && active && clock - l.beamDef.start > 1.2
      stepBody(l.body, l.beamDef, l.variant, { throttle: trying ? 1 : 0, steer: trying ? (l.variant === 'force' ? -1 : 1) : 0 }, clock, dt, labGround)
      const g = labGround(l.body.x, l.body.z)
      th.placeObject(l.rover, l.body.x, l.body.y, l.body.z, l.body.yaw, l.body.pitch, l.body.roll)
      sample.x = l.x; sample.z = Z; sample.y = labGround(l.x, Z) + 15; sample.yaw = clock * 0.05; sample.presence = 1; sample.fold = 1; sample.scale = 0.55
      th.poseCraft(l.craft, sample)
      l.craft.setLightLevels?.(Array.from({ length: 8 }, (_, i) => 0.4 + 0.8 * level * (0.5 + 0.5 * Math.sin(clock * 4 + i))))
      const top = th.bend(l.x, sample.y - 0.8, Z)
      const gp = th.bend(l.x, labGround(l.x, Z), Z)
      l.beam.place(top.x, top.y, top.z, gp.y + (state.surface === 'water' ? 0.1 : 0), 1.2, l.beamDef.radius, level, Math.max(0, l.body.y - g - l.body.ride))
      const wet = state.surface === 'water'
      l.dust.tint.value.set(wet ? 0xdff3ff : 0xd8c7a6)
      l.dust.set(gp.x, gp.y, gp.z, l.beamDef.radius * 0.8, Math.max(2, top.y - gp.y) * (wet ? 0.45 : 0.9), 0, level * (wet ? 1.3 : 0.9))
      // Ground sampled at the body's centre: round away the last few centimetres of relief.
      const h = Math.max(0, l.body.y - g - l.body.ride)
      l.label.textContent = `${l.variant === 'force' ? '(a) Force' : '(b) Hold'}: controls ${l.body.controlled ? 'yours' : 'held'}, ${h.toFixed(1)} m up${active ? ', beam on' : ''}`
      loudest = Math.max(loudest, level)
      lift = Math.max(lift, Math.min(1, h / Math.max(0.2, l.beamDef.lift)))
    }
    audio.beam(loudest, lift)
  })
  void th.prepare()
  return () => {
    ac.abort(); audio.dispose()
    for (const l of lanes) {
      l.beam.dispose(); l.dust.dispose(); l.craft.dispose()
      l.rover.traverse(o => { const m = o as THREE.Mesh; m.geometry?.dispose(); (m.material as THREE.Material | undefined)?.dispose() })
    }
    water.geometry.dispose(); (water.material as THREE.Material).dispose()
    th.dispose()
  }
}

export const studies: UfoLabStudy[] = [
  { slot: 'arrivals', mount: mountArrivals },
  { slot: 'behaviour', mount: mountBehaviour },
  { slot: 'tractor-beam', mount: mountTractor },
]
