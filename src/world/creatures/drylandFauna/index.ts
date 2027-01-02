import * as T from 'three/webgpu'
import { buildResident, nearArrival } from '../residentBuild'
import { faunaDetail, faunaRange, faunaShield, faunaShieldBounce } from '../../../../shared/faunaParams'
import { defineParam, worldLavaAltitude } from '../../../../shared/params'
import { nearestImage, wrapDelta } from '../../../../shared/wrap'
import { resolvedQualityProfile } from '../../../core/quality'
import { retire } from '../../../core/retire'
import { FarGroup } from '../../../core/farGroup'
import { LateJob, orTakenBack, type SliceStep } from '../../../core/sliced'
import { markStaticCurveTree, overHorizon } from '../../curve'
import { DISTURBANCE_LASER, forEachActiveShot, onDisturbance } from '../../disturbance'
import { deflectVehicle, worldPeople, worldVehicles } from '../../people'
import { dayNow } from '../../sky/dayCycle'
import { hourWhere } from '../../sky/hourWhere'
import { registerWildlifeSource } from '../../wildlifeRegistry'
import {
  absorbCreatureShieldLaser, absorbCreatureShieldShot, createCreatureShieldState,
  createShieldBounce, stepCreatureShield,
} from '../shield'
import { CreatureShieldVisual } from '../shieldVisual'
import type { WorldFaunaContext } from '../worldFauna'
import { FaunaBatch, HORIZON_ROOM, shieldBetween } from '../worldFauna/batch'
import { joint, materials, randomStream, type Coat } from '../worldFauna/sculpt'
import { burrowingOwl } from './models/burrowingOwl'
import { fennecFox } from './models/fennecFox'
import { jerboa } from './models/jerboa'
import { prairieDog } from './models/prairieDog'
import type { DrylandModel } from './models/types'
import { buildMounds, moundGround, SEEN_FROM } from './mounds'
import { homeAhead, homeSteps, staysHome } from '../home'
import { keepsake } from '../keepsakes'
import { CLEARING, DRYLAND_HOME, DRYLAND_SIZE, matchesDrylands, type DrylandPlan } from './plan'
import { CYCLE, drylandPose, newFrame, SAND, TOWN, type Frame, type Moment, type Role } from './pose'

const watch = defineParam({
  id: 'fauna.drylands.watch', label: 'Drylands curiosity distance (m)', group: 'World: Animals',
  scope: 'client', default: 14, min: 4, max: 30, step: .5,
})
const names = {
  sentinel: 'Prairie dog sentinel', west: 'Prairie dog west', east: 'Prairie dog east',
  owl: 'Burrowing owl', fox: 'Fennec fox', jerboa: 'Jerboa',
}
const speciesIds: Record<Role, string> = {
  sentinel: 'dryland-prairie-dog', west: 'dryland-prairie-dog', east: 'dryland-prairie-dog',
  owl: 'dryland-burrowing-owl', fox: 'dryland-fennec-fox', jerboa: 'dryland-jerboa',
}

/** The most bones of anyone in the town (the prairie dog, creatures-model-drylands.test.ts): its shaders are made before its bodies. */
const TOWN_BONES = 19
/** The Creature Ship Gate (src/world/AGENTS.md): nobody sees a coarse body nearer than this, metres, at any quality level. */
const WHOLE_TO = 25

export interface DrylandsHandle {
  site?: DrylandPlan
  animals: readonly { role: Role; frame: Frame; root: T.Group; nose: T.Object3D }[]
  update(seconds: number): void
  dispose(): void
  stays(ctx: WorldFaunaContext): true | undefined
  round(): unknown
  /** The town of Mars keeps off the tumblers' ground. When they move, it is made again (cast.ts). */
  reseat?(): false
}

function model(role: Role, coat: Coat, root: T.Group): DrylandModel<Frame['look']> {
  switch (role) {
    case 'fox': return fennecFox(coat,root)
    case 'jerboa': return jerboa(coat,root)
    case 'owl': return burrowingOwl(coat,root)
    default: return prairieDog(coat,root)
  }
}

function* build(made: { drop: () => void }, ctx: WorldFaunaContext): Generator<SliceStep, DrylandsHandle> {
  const living = yield* homeSteps(ctx,DRYLAND_HOME), { plan } = living, stays = (now: WorldFaunaContext) => staysHome(now,DRYLAND_HOME,living)
  const round = () => plan
  if (!plan) return { animals: [], update() {}, dispose() {}, stays, round }
  const site = plan
  yield

  /** On Mars nobody sees them from the start. They are made in short pieces once the landing is over (#1512). */
  const late = !!site.barren
  const { game, sampler } = ctx, firstSight = ctx.arrival?.firstSight('drylands') ?? 0
  const { scene, camera } = game
  const mobile = resolvedQualityProfile() === 'mobile'
  const top = joint(scene,'Drylands wildlife')
  const batch = new FaunaBatch()
  const palette = keepsake('coat',() => materials(mobile, true))
  const moment: Moment = {
    ground: (x,z) => sampler.heightAt(x,z), size: ctx.data.size, reach: .24, watch: watch.value,
    seconds: 0, hour: 0, visitors: [],
  }
  const roles: readonly Role[] = site.town ? TOWN : SAND
  // Until `dispose` can take it all back.
  let banks: ReturnType<typeof buildMounds> | undefined
  // On Mars the banks are seen from much further off than anybody who lives there, and so they stand by themselves.
  const earth = late ? joint(scene,'Drylands earth') : top
  const visuals: CreatureShieldVisual[] = []
  made.drop = () => {
    for (const visual of visuals) visual.dispose()
    batch.dispose()
    banks?.dispose()
    palette.dispose()
    for (const group of new Set([top,earth])) { group.removeFromParent(); retire(group); group.clear() }
  }
  const shapeOf = (role: Role, i: number) => `${role} ${site.seed ^ (863+i*137)}`
  const rigOf = (role: Role, i: number) => {
    const root = joint(top,names[role])
    const seed = site.seed ^ (863+i*137)
    const figure = batch.alike(shapeOf(role,i),() => model(role,{ palette, mobile, batch, random: randomStream(seed) },root))
    const frame = newFrame()
    // Calibrate contact against the actual muzzle, before moving the root.
    if (role === 'west') {
      figure.pose({ ...frame.look, greet: 1 })
      moment.reach = figure.nose.getWorldPosition(new T.Vector3()).x
    }
    // Built standing, for the shade under it.
    if (role !== 'owl') { figure.pose(frame.look); root.userData.onLegs = true }
    const head = role === 'owl' ? root.getObjectByName('crown') : undefined
    return { role, root, model: figure, frame, head, nose: figure.nose }
  }
  banks = site.town ? buildMounds(earth,site,ctx.data,moment.ground,ctx.look) : undefined
  const walked = site.town ? moundGround(site,moment.ground) : moment.ground
  if (late) batch.standIn(top,palette.fur,palette.polished,!mobile,TOWN_BONES,walked)
  // Made again after a brush stroke, they wear the shapes they had, and nobody sees them go and come (#542).
  const worn = late && batch.expect(roles.map(shapeOf))
  markStaticCurveTree(top)
  if (late) markStaticCurveTree(earth)
  // The covered draw needs one before anybody is there to wear it.
  const firstVisual = new CreatureShieldVisual(scene)
  visuals.push(firstVisual)
  yield

  // Fit the shared shield to each rig over its range of motion. Its pulse is
  // independent of the animal, including for a visitor passing out of view.
  const fitted = (rig: ReturnType<typeof rigOf>, visual: CreatureShieldVisual) => {
    const { root, role, frame, model } = rig
    type Look = Frame['look']
    const extended: Partial<Look>[] = role === 'owl' ? [{ bob: 1 }, { stretchLeft: 1 }, { stretchRight: 1 }]
      // Its brush lies furthest out half curled, as it wakes or settles in the middle of whatever its round has it do.
      : role === 'fox' ? [{ curl: 1 }, ...[.3, .45, .6].flatMap(asleep => [1.5, 5, 10, 12.2, 16, 23.5].map(t => {
        const dawn = newFrame()
        drylandPose(site,role,{ ...moment, seconds: t-CYCLE*site.phase, hour: 16.7+1.6*asleep },dawn)
        return dawn.look
      }))]
        : role === 'jerboa' ? [{ hop: 1, phase: Math.PI }] : [{ yip: 1 }]
    const fit = (looks: Partial<Look>[]) => batch.fitEllipsoid(root,looks.map(look => () => model.pose({ ...frame.look, ...look })),.025)!
    const folded = fit([{}, ...extended]), bounds = { ...folded }
    // A perched owl keeps a narrow shield. It widens as the wings open, and not before.
    const spread = role === 'owl' ? fit([{ open: 1 }, ...[-1, 0, 1].map(flap => ({ flight: 1, flap }))]) : undefined
    root.userData.shieldBounds = bounds
    const actor = { x: 0, y: 0, z: 0, radius: bounds.radius, naturalEscape: false }
    const open = spread && (() => { shieldBetween(folded,spread,frame.look.open,bounds); actor.radius = bounds.radius })
    return { ...rig, bounds, actor, open, shield: createCreatureShieldState(), visual }
  }
  const animals: ReturnType<typeof fitted>[] = []
  let ready = false
  const bodies = new LateJob((function* (): Generator<SliceStep, void> {
    const rigs: ReturnType<typeof rigOf>[] = []
    for (const [i, role] of roles.entries()) { rigs.push(rigOf(role,i)); yield }
    yield* batch.buildSteps(top,palette.fur,palette.polished,!mobile,walked)
    markStaticCurveTree(top)
    for (const rig of rigs) {
      const visual = rig === rigs[0] ? firstVisual : new CreatureShieldVisual(scene)
      if (visual !== firstVisual) visuals.push(visual)
      animals.push(fitted(rig,visual))
      yield
    }
    ready = true
  })())
  if (!late) yield* bodies.steps()
  let disposed = false, warming = false
  function* warmMeshes() {
    if (disposed) return
    yield* batch.warmMeshes(camera)
    if (banks && !late) yield banks.meshes[0]
    firstVisual.prepareForWarm(camera)
    warming = true
    yield firstVisual.mesh
  }
  const reach = () => Math.max((mobile ? 60 : 105)*faunaRange.value,firstSight)
  const sight = () => reach()+CLEARING
  const away = (p: { x: number; z: number }) => Math.hypot(wrapDelta(p.x,site.x,ctx.data.size),wrapDelta(p.z,site.z,ctx.data.size))
  const nearTown = () => nearArrival(game,away,sight())
  const far = late ? new FarGroup('Mars town',warmMeshes,away,eye => away(eye) < sight(),'there',undefined,{ inSight: nearTown, sight }) : undefined
  function* warmBanks() { if (!disposed && banks) yield banks.meshes[0] }
  const seenFrom = SEEN_FROM+CLEARING
  const farBanks = late ? new FarGroup('Mars burrow banks',warmBanks,away,eye => away(eye) < seenFrom,'hidden',seenFrom,
    { inSight: () => nearArrival(game,away,seenFrom), sight: () => seenFrom }) : undefined
  function* warmAll() { yield* warmMeshes(); if (late) yield* warmBanks() }
  const cover = {
    precompileMeshes: warmAll, precompileQualityMeshes: warmAll, dispose() {},
    ...(far && farBanks && {
      farGroups: () => [far,farBanks],
      async warmCpuDuringBatch(yieldFrame: (label: string) => Promise<void>) {
        if (!ready && nearTown()) await bodies.covered(yieldFrame,'Building Mars animals',2)
      },
      prepareWorldCapture() { if (!ready && nearTown()) bodies.now() },
    }),
  }
  game.add?.(cover,'Drylands wildlife warm-up')

  const bounce = createShieldBounce()
  const cooldowns = new Map<number,number>()
  let last = 0, shown = NaN, dt = 0, active = false
  const unhear = onDisturbance((x,y,z,radius,_,kind) => {
    if (!active || !top.visible || kind !== DISTURBANCE_LASER || game.isPaused || !faunaShield.value) return
    for (const a of animals) absorbCreatureShieldLaser(a.shield,a.actor,x,y,z,radius,last,moment.size)
  })
  function scan(x: number,y: number,z: number,vx: number,vy: number,vz: number) {
    for (const a of animals) absorbCreatureShieldShot(a.shield,a.actor,x,y,z,vx,vy,vz,dt,last,moment.size)
  }
  function readRoom(now: number) {
    moment.seconds = now
    moment.hour = hourWhere(site.x, moment.size, now)
    moment.watch = watch.value
    const vehicles = worldVehicles()
    moment.visitors = vehicles.length ? vehicles : worldPeople()
    active = site.floor > worldLavaAltitude.value + .5
    return vehicles
  }
  function advance(seconds: number) {
    dt = Number.isFinite(shown) ? seconds-last : 0
    last = seconds
    shown = dayNow()
    const vehicles = readRoom(shown)
    for (const { frame, role, root, model, head, bounds, actor, open } of animals) {
      drylandPose(site,role,moment,frame)
      root.position.set(frame.x,frame.y,frame.z)
      root.rotation.y = frame.yaw
      model.pose(frame.look)
      if (head) head.rotateX(frame.tilt)
      open?.()
      actor.x = frame.x + bounds.offsetX*Math.cos(frame.yaw)
      actor.z = frame.z - bounds.offsetX*Math.sin(frame.yaw)
      actor.y = frame.y + bounds.offsetY
    }
    if (active && faunaShield.value && dt>0) {
      forEachActiveShot(scan)
      for (const a of animals) {
        if (stepCreatureShield(a.shield,a.actor,vehicles,last,faunaShieldBounce.value,bounce,undefined,cooldowns,moment.size)) {
          deflectVehicle(bounce.vehicleId,bounce.vx,bounce.vy,bounce.vz,bounce.wx,bounce.wy,bounce.wz)
        }
      }
      if (cooldowns.size > 16) for (const [id,at] of cooldowns) if (last-at > 10) cooldowns.delete(id)
    }
  }

  // The town keeps its whole shape as far as the gate asks. The Desert's pair has its own, older steps.
  const nearTo = (range: number) => Math.max((faunaDetail.value ? 5 : 3)*range,late ? WHOLE_TO : 0)
  const midTo = (range: number) => Math.max((mobile ? 12 : 19)*range,late ? WHOLE_TO+15 : 0)
  function showBanks({ root, meshes }: NonNullable<typeof banks>, eye: T.Vector3, tx: number, tz: number, drawn: number, near: number, mid: number) {
    const d2 = (site.x+tx-eye.x)**2+(site.floor-eye.y)**2+(site.z+tz-eye.z)**2
    root.visible = d2 < drawn*drawn && site.floor > worldLavaAltitude.value+.5 && !overHorizon(site.x+tx,site.z+tz,HORIZON_ROOM,site.floor+HORIZON_ROOM)
    root.userData.level = d2 < near*near ? 0 : d2 < mid*mid ? 1 : 2
    for (let i=0;i<meshes.length;i++) meshes[i].visible = root.visible && i === root.userData.level
  }

  // Camera and quality enter only here, after every animal has its world pose.
  function update(seconds: number) {
    if (disposed || !Number.isFinite(seconds)) return
    if (warming && (far?.ready ?? true)) {
      firstVisual.activateFromPool()
      warming = false
    }
    const eye = camera.position, range = faunaRange.value
    const tx = nearestImage(site.x,eye.x,moment.size)-site.x
    const tz = nearestImage(site.z,eye.z,moment.size)-site.z
    if (banks && farBanks) {
      earth.position.set(tx,0,tz)
      showBanks(banks,eye,tx,tz,range > 0 && farBanks.mayDraw(eye) ? SEEN_FROM : 0,nearTo(range),midTo(range))
    }
    if (far) {
      const canDraw = range > 0 && (ready || game.worldInView) && far.mayDraw(eye)
      if (!ready && game.worldInView) buildResident(bodies,game,away,eye,sight(),{ canDraw })
      // Nobody is there to see them. Where they are is worked out for whoever asks.
      if (!ready || !canDraw || away(eye) >= sight()) {
        if (top.visible) for (const a of animals) a.visual.mesh.visible = false
        top.visible = false
        if (!game.isPaused) shown = NaN
        return
      }
      top.visible = true
    }
    const frozen = Number.isFinite(shown) && (game.isPaused || seconds<=last)
    if (!frozen) advance(seconds)
    top.position.set(tx,0,tz)
    const drawn = range > 0 ? reach() : 0, near = nearTo(range), mid = midTo(range)
    function detail(root: T.Group) {
      const p = root.position
      const d2 = (p.x+tx-eye.x)**2+(p.y-eye.y)**2+(p.z+tz-eye.z)**2
      root.visible = active && d2 < drawn*drawn
      root.userData.level = d2 < near*near ? 0 : d2 < mid*mid ? 1 : 2
    }
    for (const a of animals) {
      detail(a.root)
      if (frozen) continue
      const { actor, bounds } = a
      if (!active || !faunaShield.value) a.visual.mesh.visible = false
      else a.visual.update(dt,last,a.shield,actor.x+tx,actor.y,actor.z+tz,
        bounds.rx,bounds.ry,bounds.rz,a.frame.yaw,mobile)
    }
    if (banks && !late) showBanks(banks,eye,tx,tz,drawn,near,mid)
    batch.sync()
  }
  // The map and Search know where everybody is while nobody is drawn, or made yet.
  const unseen = late ? roles.map(newFrame) : []
  const unregister = registerWildlifeSource(visit => {
    if (late && !(ready && top.visible)) {
      if (!(faunaRange.value > 0)) return
      readRoom(dayNow())
      if (active) for (const [i,role] of roles.entries()) {
        const frame = unseen[i]
        drylandPose(site,role,moment,frame)
        visit(frame.x,frame.y+.15,frame.z,.3,3.4,speciesIds[role],names[role],true,watch.value)
      }
      return
    }
    if (active) for (const {actor,role} of animals) {
      visit(actor.x,actor.y,actor.z,actor.radius,3.4,speciesIds[role],names[role],true,watch.value)
    }
  })
  function dispose() {
    if (disposed) return
    disposed = true
    bodies.drop()
    unregister()
    unhear()
    far?.dispose()
    farBanks?.dispose()
    game.remove?.(cover)
    for (const visual of visuals) visual.dispose()
    cooldowns.clear()
    batch.dispose()
    banks?.dispose()
    palette.dispose()
    top.userData.fauna = undefined
    for (const group of new Set([top,earth])) { group.removeFromParent(); retire(group); group.clear() }
    animals.length = 0
  }
  if (worn || !game.add) bodies.now()
  update(0)
  const handle: DrylandsHandle = { site, animals, update, dispose, stays, round, ...(late && { reseat: () => false as const }) }
  top.userData.fauna = handle
  return handle
}

/** A piece at a time (#866). */
const create = (ctx: WorldFaunaContext) => orTakenBack(made => build(made,ctx))

export const DRYLANDS_CAST = { id: 'drylands-cast', matches: matchesDrylands, create, ahead: homeAhead(DRYLAND_HOME), arrival: DRYLAND_SIZE } as const
