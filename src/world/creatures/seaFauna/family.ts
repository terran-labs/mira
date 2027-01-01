/**
 * Sea families (issue #863): what every one of them does the same way.
 *
 * A family is the sea residents of one world. Each has its own animals and plan, and all of
 * them share this: one skinned batch and its two materials, a plan that follows the settled
 * sea, a clock that follows the room's and stops with the game, drawing distances scaled by
 * fauna.range, a warm-up under the loading cover, and a clean dispose.
 *
 * Time: every pose is read at `t`, which follows `dayNow()` and holds while the game is paused
 * or a redraw comes with no time passing (Ultra Shot, #796). `dt` is 0 on such a frame, and
 * anything a client eases on its own must not move then.
 */
import { FarGroup } from '../../../core/farGroup'
import { buildResident, nearArrival } from '../residentBuild'
import * as THREE from 'three/webgpu'
import { retire } from '../../../core/retire'
import { worldLavaAltitude } from '../../../../shared/params'
import { faunaRange, faunaShield, faunaShieldBounce } from '../../../../shared/faunaParams'
import { wrapDistance } from '../../../../shared/wrap'
import { resolvedQualityProfile } from '../../../core/quality'
import type { Game, System } from '../../../core/Game'
import { drain, LateJob, orTakenBack, runSliced, type SliceStep } from '../../../core/sliced'
import { deflectVehicle, worldPeople, worldVehicles, type WorldPerson } from '../../people'
import { markStaticCurveTree } from '../../curve'
import { dayNow } from '../../sky/dayCycle'
import { seaSettled } from '../../seaLevel'
import type { TerrainData } from '../../terrain/generate'
import { sameValue } from '../../terrain/groundTiles'
import type { TerrainMaterial } from '../../terrain/material'
import { seaFrozen } from '../../terrain/seaIce'
import { worldSeaKind } from '../../terrain/settings'
import type { WhaleSharkSea } from '../../water/whaleSharks/world'
import { registerWildlifeSource, type WildlifeVisitor } from '../../wildlifeRegistry'
import type { Whereabouts } from '../meet'
import { createCreatureShieldState, createShieldBounce, stepCreatureShield, type CreatureShieldState, type ShieldActor } from '../shield'
import { CreatureShieldVisual } from '../shieldVisual'
import type { SwimBody } from '../swim/pose'
import { crossesWay, type Way } from '../ways'
import { FaunaBatch } from '../worldFauna/batch'
import { randomStream, type Coat } from '../worldFauna/sculpt'
import { seaSkin } from './skin'

export interface SeaFamilyContext { data: TerrainData; game: Game; look?: TerrainMaterial; clear?: (x: number, z: number, radius: number) => boolean }

/** An animal that carries the tight force field. */
export interface Shielded {
  shield: CreatureShieldState
  field?: CreatureShieldVisual
  pulse: number
}
export const newShielded = (): Shielded => ({ shield: createCreatureShieldState(), pulse: 0 })

/** The field's fit round an animal: contact radius, then the lit ellipsoid's half axes. */
export interface FieldFit { radius: number; rx: number; ry: number; rz: number }

/**
 * A family's force fields: fast contact with a large animal turns the hull aside and the
 * animal carries on along its plan. A small pool of the shared visual, the first one built
 * under the loading cover, and one cooldown per vehicle across the whole family.
 */
export class SeaFields {
  private readonly pool: CreatureShieldVisual[]
  private readonly actor: ShieldActor = { x: 0, y: 0, z: 0, radius: 1, naturalEscape: false }
  private readonly bounce = createShieldBounce()
  private readonly cooldowns = new Map<number, number>()
  /** Every animal that has a field now, and when it was last stepped. A lent field hangs in the scene, not in the family's group. */
  private readonly lent = new Map<Shielded, number>()
  private warming = false

  constructor(private readonly scene: THREE.Scene, private readonly size: number, private readonly mobile: boolean) {
    this.pool = [new CreatureShieldVisual(scene)]
    this.pool[0].resetForPool()
  }

  release(s: Shielded): void {
    this.lent.delete(s)
    if (!s.field) return
    if (this.pool.length < 2) { s.field.resetForPool(); this.pool.push(s.field) }
    else s.field.dispose()
    s.field = undefined
  }

  /** Step one animal's field for this frame. Not called while the game is held. */
  sync(s: Shielded, fit: FieldFit, x: number, y: number, z: number, yaw: number, frame: SeaFrame, far: boolean): void {
    if (!(frame.dt > 0)) return
    if (!(faunaShield.value > 0)) { this.release(s); return }
    const a = this.actor
    a.x = x; a.y = y; a.z = z; a.radius = fit.radius
    const b = this.bounce
    if (stepCreatureShield(s.shield, a, frame.vehicles, frame.now, faunaShieldBounce.value, b, undefined, this.cooldowns, this.size)) {
      deflectVehicle(b.vehicleId, b.vx, b.vy, b.vz, b.wx, b.wy, b.wz)
    }
    const fresh = s.shield.pulseSeq > s.pulse
    if (!fresh && !s.field) return
    if (fresh) s.pulse = s.shield.pulseSeq
    if (!s.field) {
      const pooled = this.pool.pop()
      if (pooled) pooled.activateFromPool()
      s.field = pooled ?? new CreatureShieldVisual(this.scene)
    }
    this.lent.set(s, frame.now)
    s.field.update(frame.dt, frame.now, s.shield, x, y, z, fit.rx, fit.ry, fit.rz, yaw, this.mobile || far)
    if (!s.field.mesh.visible) this.release(s)
  }

  /** Put away the field of every animal its part has not stepped at `now`: one that is hidden, or whose home is gone. All of them without a time. */
  gather(now?: number): void {
    for (const [s, at] of this.lent) if (at !== now) this.release(s)
  }

  /** The one field staged in front of the camera for the covered build. */
  *warm(camera: THREE.Camera): Iterable<THREE.Mesh> {
    const field = this.pool[0]
    if (field) { field.prepareForWarm(camera); this.warming = true; yield field.mesh }
  }

  /** Put the staged field back once play begins. */
  settle(): void {
    if (!this.warming) return
    this.warming = false
    for (const field of this.pool) field.resetForPool()
  }

  dispose(): void {
    this.gather()
    for (const field of this.pool) field.dispose()
    this.pool.length = 0
  }
}

/** What a family's builder is given to sculpt into. */
export interface SeaStage {
  /** Silt and sand need the terrain's own colour at their position. */
  look?: TerrainMaterial
  /** The game itself, for a splash (water/splash.ts). */
  game: Game
  group: THREE.Group
  coat: Coat
  mobile: boolean
  data: TerrainData
  fields: SeaFields
  /** Optional real-time solid rock/building obstacle clearance predicate (#1738). */
  clear?: (x: number, z: number, radius: number) => boolean
  /**
   * Leave a skin for later: it is sculpted into `coat` in the order asked, while the entry's shaders compile (#1113).
   * Make the root and its joints now. They are what a pose moves and what Search and the links ask about.
   */
  later(sculpt: () => void): void
  /** Build a continuous swimming skin in pieces while keeping the joints ready for the first pose. */
  laterSteps(sculpt: () => Generator<SliceStep, unknown>): void
}

/** One frame, as every family sees it. */
export interface SeaFrame {
  /** Room time the poses are read at, and seconds since the last frame (0 while held). */
  t: number
  dt: number
  /** The game's own seconds, which the force field's cooldowns run on. */
  now: number
  /** Camera position, world side, and fauna.range. */
  view: { x: number; y: number; z: number; size: number; reach: number }
  vehicles: readonly WorldPerson[]
  people: readonly WorldPerson[]
  /** The hulls as bodies to part round. */
  bodies: readonly SwimBody[]
}

/** A family's animals. `P` is its plan. */
export interface SeaCast<P> extends Pick<System, 'queueLateShaders'> {
  /** Rigid scenery drawn separately from the animal coat. */
  sceneryTriangles?(level: number): number
  /** Called once the batch is built. In pieces, if it takes long (#866). */
  built?(): void | Generator<SliceStep, void>
  /**
   * The plan can change in play: a host who moves the sea level gets a new one, with fewer homes or none. An animal
   * without a home is not drawn and not reported.
   */
  update(frame: SeaFrame, plan: P): void
  /** Nothing is drawn (fauna.range is 0). The force fields are put away for it. */
  hide(): void
  /**
   * Each animal where it is now, in sight or not: Search finds them by this, and bots and gear keep clear of them.
   * It asks before the first frame too, and after any change of the plan.
   * The last argument is how near its own code notices a visitor from, 0 for one that notices nobody (#1194).
   */
  visit?(visit: WildlifeVisitor): void
  /**
   * Where one of its animals is at room time `t`, whether or not anybody is near it (meet.ts). `t` may be hours from now,
   * so it must leave the pose alone that is drawn and reported.
   */
  whereabouts?(animal: string, t: number, plan: P): Whereabouts | undefined
  /** What it still has to sculpt while the entry's shaders compile (#1113). Until then it draws nothing, and `meshes` stands in for it. */
  later?: readonly { job: LateJob; far: FarGroup }[]
  /** Furthest draw distance for each animal wearing the shared coat. */
  coatSight?(kind: string): number
  /** Instanced meshes of its own, for the covered warm-up draw. */
  meshes?(): Iterable<THREE.Mesh>
  dispose(): void
}

export interface SeaFamilyHandle<P> {
  /** Borrowed by animals on the shore. The sea family owns its lifetime. */
  readonly palette: Coat['palette']
  update(seconds: number): void
  dispose(): void
  /** After somebody shaped the world (cast.ts): where the seabed moved it plans again, with the animals it has, so it always stays. */
  stays(ctx: Pick<SeaFamilyContext, 'data'>): true
  round(): unknown
  /** Every place on the bed a home asked for room, for a player who builds there (ways.ts). */
  ways(): Iterable<Way>
  plan(): P
  whereabouts(animal: string, t: number): Whereabouts | undefined
  /** Triangles in the skinned animals at the near, middle and far levels. */
  triangles(): readonly number[]
}

/** The image of (x, z) nearest the camera across the world's seam. */
export const nearX = (frame: SeaFrame, x: number): number => x + Math.round((frame.view.x - x) / frame.view.size) * frame.view.size
export const nearZ = (frame: SeaFrame, z: number): number => z + Math.round((frame.view.z - z) / frame.view.size) * frame.view.size
/** Squared distance from the camera. */
export const fromEye2 = (frame: SeaFrame, x: number, y: number, z: number): number =>
  (x - frame.view.x) ** 2 + (y - frame.view.y) ** 2 + (z - frame.view.z) ** 2
/** The detail level for a squared distance: 0 near, 1 middle, 2 far. Hero fauna (near >= 25 m) never drop inside 25 m (#1738). */
export const levelAt = (frame: SeaFrame, d2: number, near: number, mid: number): number => {
  const nearFloor = near >= 25 ? Math.max(25, near * frame.view.reach) : near * frame.view.reach
  const midFloor = Math.max(nearFloor + 6, mid * frame.view.reach)
  return d2 > midFloor * midFloor ? 2 : d2 > nearFloor * nearFloor ? 1 : 0
}

let active: { name: string; plan(): unknown; triangles(): readonly number[] } | null = null
/** The sea family mounted now, if any, for diagnostics and capture scripts. */
export function activeSeaFamily(): { name: string; plan(): unknown; triangles(): readonly number[] } | null { return active }

/** Whether two makings of a world have the same ground under the sea. */
function sameBed({ heights: a }: TerrainData, { heights: b }: TerrainData, sea: number): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i] && !(a[i] > sea && b[i] > sea)) return false
  return true
}

/** A family's plan names every place it asked for room among the player's pieces, if it did. */
interface SeaPlan { asked?: readonly Way[] }

type SeaBuilder<P> = (stage: SeaStage, plan: P) => Generator<SliceStep, SeaCast<P>>

/**
 * Mount a family: `planOf` plans it for a sea, `build` sculpts its animals before the batch is built.
 * A piece at a time (#866). Closed early or failing, it takes back what it had made.
 * `bones`: how many the largest animal in the stage's own batch has. A family that says so may leave its skins for later (`SeaStage.later`).
 */
export const mountSeaFamily = <P extends SeaPlan>(ctx: SeaFamilyContext, name: string, planOf: (data: TerrainData, sea: WhaleSharkSea) => Generator<SliceStep, P>,
  build: SeaBuilder<P>, bones = 0): Generator<SliceStep, SeaFamilyHandle<P>> => orTakenBack(taken => mount(taken, ctx, name, planOf, build, bones))

function* mount<P extends SeaPlan>(
  taken: { drop: () => void }, ctx: SeaFamilyContext, name: string,
  planOf: (data: TerrainData, sea: WhaleSharkSea) => Generator<SliceStep, P>,
  build: SeaBuilder<P>, bones: number,
): Generator<SliceStep, SeaFamilyHandle<P>> {
  const { game } = ctx
  let { data } = ctx
  const { scene, camera } = game
  const mobile = resolvedQualityProfile() === 'mobile'

  // The plan follows the settled sea: a rising sea replans once, not every frame.
  let plan!: P
  let key = '', kind = '', requested = ''
  let groundChanged = false
  const seaNow = () => ({ sea: worldLavaAltitude.value, seaKind: worldSeaKind.value, frozen: seaFrozen() })
  const keyOf = (s: ReturnType<typeof seaNow>): string => `${s.sea}|${s.seaKind}|${s.frozen}`
  const planSteps = function* (): Generator<SliceStep, void> {
    const s = seaNow()
    plan = yield* planOf(data, s)
    requested = key = keyOf(s)
    kind = `${s.seaKind}|${s.frozen}`
    groundChanged = false
  }
  const current = (covered = false): P => {
    const s = seaNow(), next = keyOf(s)
    if (requested !== next) {
      if (replanning) groundChanged = true
      replanning = undefined
      requested = next
    }
    if (key !== next && (covered || kind !== `${s.seaKind}|${s.frozen}`)) {
      replanning = undefined
      drain(planSteps())
    } else if ((key !== next || groundChanged) && seaSettled()) {
      // The reef also asks for shark routes for meet links. Let the shark planner get
      // ahead during the glide, then survey the new homes in pieces instead of draining them.
      replan()
    }
    return plan
  }
  // A brush stroke moves the bed under the same sea (#542). The animals live on by the plan they have while the next
  // one is made between frames, as the whale sharks do: in one go it held a frame for a tenth of a second and more.
  let replanning: Generator<SliceStep, void> | undefined
  const replan = (): void => {
    // Strokes made meanwhile are taken together when it is done.
    if (replanning) return
    const on = data, s = seaNow()
    const job = function* (): Generator<SliceStep, void> {
      try {
        const making = planOf(on, s)
        while (replanning === mine) {
          const step = making.next()
          if (step.done) { plan = step.value; key = keyOf(s); break }
          yield step.value
        }
      } catch (error) { console.warn(`[cast] ${name}: its animals keep their old homes`, error) }
      if (replanning !== mine) return
      replanning = undefined
      groundChanged = on !== data && !holds(on)
      if (groundChanged) replan()
    }
    const mine: Generator<SliceStep, void> = replanning = job()
    void runSliced(mine, 3)
  }
  const ways = () => plan.asked ?? []
  /** Whether the plan holds that was made on this ground: the bed is as it was, and so is every piece where a home asked for room. */
  const holds = (on: TerrainData): boolean => {
    const inTheWay = ({ built = [] }: TerrainData) => built.filter(piece => crossesWay(piece, ways(), data.size))
    return sameBed(on, data, worldLavaAltitude.value) && sameValue(inTheWay(on), inTheWay(data))
  }
  yield* planSteps()
  yield

  const group = new THREE.Group()
  group.name = name
  scene.add(group)
  const palette = seaSkin(mobile)
  const batch = new FaunaBatch()
  const coat: Coat = { mobile, batch, palette, random: randomStream(data.seed ^ 0x863) }
  const fields = new SeaFields(scene, data.size, mobile)
  const putAway = (): void => {
    fields.dispose()
    batch.dispose()
    scene.remove(group)
    retire(group)
    palette.dispose()
  }
  taken.drop = putAway
  // Nobody will open a cover for a family without a game.
  const registered = typeof game.add === 'function'
  const skins: (() => Generator<SliceStep, unknown>)[] = []
  const laterSteps: SeaStage['laterSteps'] = sculpt => {
    if (registered && bones > 0) skins.push(sculpt)
    else drain(sculpt())
  }
  const later: SeaStage['later'] = sculpt => laterSteps(function* () { sculpt() })
  const cast = yield* build({ game, group, coat, mobile, data, fields, clear: ctx.clear, later, laterSteps, look: ctx.look }, plan)
  taken.drop = () => { cast.dispose(); putAway() }
  const coats = new LateJob(coatSteps())
  if (skins.length) {
    batch.standIn(group, palette.fur, palette.polished, !mobile, bones)
    markStaticCurveTree(group)
  } else yield* coats.steps()
  function* coatSteps(): Generator<SliceStep, void> {
    for (const sculpt of skins) {
      // One that fails must not cost the sea its other animals.
      try { yield* sculpt() } catch (error) { console.error(`[cast] ${name}: an animal could not be sculpted`, error) }
      yield
    }
    yield* batch.buildSteps(group, palette.fur, palette.polished, !mobile)
    // Only a near coat casts a shadow: nothing here is culled by the view, so every mesh that
    // casts is drawn again in each shadow cascade (a close pod came to 45 draws, two thirds of
    // them shadows of things too small or too far to shade anything). Local, until #886.
    for (const child of group.children) if (child.name !== 'Wildlife warm-up' && !child.name.endsWith(', near coat')) child.castShadow = false
    const finishing = cast.built?.()
    if (finishing) yield* finishing
    markStaticCurveTree(group)
  }

  let disposed = false
  const warmMeshes = function* (): Iterable<THREE.Mesh> {
    if (disposed) return
    yield* batch.warmMeshes(camera)
    if (cast.meshes) yield* cast.meshes()
    yield* fields.warm(camera)
  }
  // The shared coat is needed when any wearer comes into sight. Great
  // whales have their own skins and their own queue entry.
  const untilCoat = (p: { x: number; z: number }) => {
    let distance = Infinity
    cast.visit?.((x, _y, z, _radius, _height, kind) => {
      const sight = kind && cast.coatSight?.(kind)
      if (sight) distance = Math.min(distance, wrapDistance(x, z, p.x, p.z, data.size) - sight * faunaRange.value)
    })
    return distance
  }
  const nearCoat = () => nearArrival(game, untilCoat, 0)
  const far = new FarGroup(name, () => batch.warmMeshes(camera), untilCoat, p => untilCoat(p) <= 0, 'there', 0,
    { inSight: nearCoat, sight: () => 0 })
  const warmUp = {
    farGroups: () => [...(skins.length ? [far] : []), ...cast.later?.map(one => one.far) ?? []],
    precompileMeshes: warmMeshes, precompileQualityMeshes: warmMeshes, queueLateShaders: cast.queueLateShaders,
    async warmCpuDuringBatch(yieldFrame: (label: string) => Promise<void>) {
      current(true)
      const unplaced = !camera.position.lengthSq() && !game.arrivalView
      const jobs = []
      if (!coats.done && (unplaced || nearCoat())) jobs.push(coats)
      for (const { job, far } of cast.later ?? []) {
        if (!job.done && (unplaced || far.resident?.inSight())) jobs.push(job)
      }
      for (const job of jobs) await job.covered(yieldFrame, 'Building sea animals', 2)
      // Pose them again as they were last, so that those by the arrival are drawn and uploaded under the cover too.
      if (jobs.length && !disposed && Number.isFinite(last)) update(last)
    },
    prepareWorldCapture() {
      for (const job of [coats, ...cast.later?.map(one => one.job) ?? []]) if (!job.done) job.now()
    },
    dispose() {},
  }
  if (registered) game.add(warmUp, `${name} warm-up`)

  const eye = new THREE.Vector3()
  const bodies: SwimBody[] = []
  const pool: SwimBody[] = []
  const frame: SeaFrame = { t: 0, dt: 0, now: 0, view: { x: 0, y: 0, z: 0, size: data.size, reach: 1 }, vehicles: [], people: [], bodies }
  let shown = Number.NaN
  let last = Number.NaN

  const update = (seconds: number): void => {
    const p = current()
    camera.getWorldPosition(eye)
    if (!Number.isFinite(eye.x + eye.y + eye.z)) return
    const reach = faunaRange.value
    // Play that opened without their skins, after an entry that ran out of time.
    if (!coats.done && game.worldInView) {
      buildResident(coats, game, untilCoat, eye.x || eye.y || eye.z ? eye : undefined, 0)
    }
    far.mayDraw(eye)
    fields.settle()
    const initialized = Number.isFinite(shown)
    const rawDt = seconds - last
    // Pause and Ultra Shot redraws come with no time passing: hold every pose (#796).
    const frozen = initialized && (Boolean(game.isPaused) || !(rawDt > 0))
    const dt = frozen ? 0 : Number.isFinite(rawDt) ? rawDt : 0
    if (!frozen) {
      last = seconds
      const room = dayNow()
      // Follow the room's clock; after a long gap take it at once, otherwise close on it gently
      // so a resumed game does not jump its animals forward (matches the land animals).
      if (!initialized || !(Math.abs(room - shown) < 20) || !(dt > 0 && dt < 0.6)) shown = room
      else shown += dt * (1 + Math.max(-0.5, Math.min(0.5, (room - shown - dt) * 0.5)))
    }
    frame.t = shown; frame.dt = dt; frame.now = last
    frame.view.x = eye.x; frame.view.y = eye.y; frame.view.z = eye.z; frame.view.reach = reach
    if (!(reach > 0) || key !== requested) { cast.hide(); fields.gather(); batch.sync(); return }
    frame.vehicles = worldVehicles(); frame.people = worldPeople()
    bodies.length = 0
    for (const v of frame.vehicles) {
      const b = pool[bodies.length] ??= { x: 0, y: 0, z: 0, radius: 0 }
      b.x = v.x; b.y = v.y; b.z = v.z; b.radius = v.radius ?? 2
      bodies.push(b)
    }
    cast.update(frame, p)
    if (dt > 0) fields.gather(frame.now)
    batch.sync()
  }

  const unregister = registerWildlifeSource(visit => {
    if (!(faunaRange.value > 0) || key !== requested) return
    cast.visit?.(visit)
  })

  const handle: SeaFamilyHandle<P> = {
    palette, update,
    plan: current, ways,
    round() {
      current(true)
      while (replanning) drain(replanning)
      return plan
    },
    whereabouts: (animal, t) => {
      if (disposed) return undefined
      const p = current()
      const at = key === requested ? cast.whereabouts?.(animal, t, p) : undefined
      return at?.film && Number.isFinite(shown) ? { ...at, drawnAt: shown } : at
    },
    triangles: () => batch.triangles.map((n, i) => n + (cast.sceneryTriangles?.(i) ?? 0)),
    stays({ data: now }): true {
      const was = data
      data = now
      if (!holds(was)) groundChanged = true
      current()
      return true
    },
    dispose(): void {
      if (disposed) return
      if (active === entry) active = null
      disposed = true
      replanning = undefined
      unregister()
      far.dispose()
      if (registered) game.remove(warmUp)
      coats.drop()
      cast.dispose()
      putAway()
    },
  }
  const entry = { name, plan: current, triangles: handle.triangles }
  active = entry
  return handle
}
