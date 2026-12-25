import * as T from 'three/webgpu'
import { faunaDetail, faunaRange, faunaShield, faunaShieldBounce } from '../../../../shared/faunaParams'
import { defineParam, worldLavaAltitude } from '../../../../shared/params'
import { nearestImage } from '../../../../shared/wrap'
import { resolvedQualityProfile } from '../../../core/quality'
import { retire } from '../../../core/retire'
import { orTakenBack, type SliceStep } from '../../../core/sliced'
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
import type { Whereabouts } from '../meet'
import type { WorldFaunaContext } from '../worldFauna'
import { FaunaBatch, HORIZON_ROOM, shieldBetween } from '../worldFauna/batch'
import { joint, materials, randomStream, type Coat } from '../worldFauna/sculpt'
import { burrowingOwl } from './models/burrowingOwl'
import { fennecFox } from './models/fennecFox'
import { jerboa } from './models/jerboa'
import { prairieDog } from './models/prairieDog'
import type { DrylandModel } from './models/types'
import { buildMounds, moundGround } from './mounds'
import { DRYLAND_SIZE, locate, matchesDrylands, mounds, planDrylands, type DrylandPlan } from './plan'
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

/** How tall the sentinel stands on her mound, metres, and the nearest a vehicle is put to her by a link. */
const SENTINEL_TALL = .33, SENTINEL_KEEP = 5

export interface DrylandsHandle {
  site?: DrylandPlan
  animals: readonly { role: Role; frame: Frame; root: T.Group; nose: T.Object3D }[]
  update(seconds: number): void
  dispose(): void
  whereabouts?(animal: string, t: number): Whereabouts | undefined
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
  const plan = planDrylands(ctx,worldLavaAltitude.value)
  if (!plan) return { animals: [], update() {}, dispose() {} }
  const site = plan
  yield

  const { game, sampler } = ctx, firstSight = ctx.arrival?.firstSight('drylands') ?? 0
  const { scene, camera } = game
  const mobile = resolvedQualityProfile() === 'mobile'
  const top = joint(scene,'Drylands wildlife')
  const batch = new FaunaBatch()
  const palette = materials(mobile, true)
  const moment: Moment = {
    ground: (x,z) => sampler.heightAt(x,z), size: ctx.data.size, reach: 0, watch: watch.value,
    seconds: 0, hour: 0, visitors: [],
  }
  const roles: readonly Role[] = site.town ? TOWN : SAND
  // Until `dispose` can take it all back.
  let banks: ReturnType<typeof buildMounds> | undefined
  const visuals: CreatureShieldVisual[] = []
  made.drop = () => {
    for (const visual of visuals) visual.dispose()
    batch.dispose()
    banks?.dispose()
    palette.dispose()
    top.removeFromParent()
    retire(top)
    top.clear()
  }
  const rigOf = (role: Role, i: number) => {
    const root = joint(top,names[role])
    const figure = model(role,{ palette, mobile, batch, random: randomStream(site.seed ^ (863+i*137)) },root)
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
  const rigs: ReturnType<typeof rigOf>[] = []
  for (const [i, role] of roles.entries()) { rigs.push(rigOf(role,i)); yield }
  banks = site.town ? buildMounds(top,site,ctx.data,moment.ground,ctx.look) : undefined
  yield
  yield* batch.buildSteps(top,palette.fur,palette.polished,!mobile,site.town ? moundGround(site,moment.ground) : moment.ground)
  markStaticCurveTree(top)

  // Fit the shared shield to each rig over its range of motion. Its pulse is
  // independent of the animal, including for a visitor passing out of view.
  const fitted = (rig: typeof rigs[number]) => {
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
    const visual = new CreatureShieldVisual(scene)
    visuals.push(visual)
    return { ...rig, bounds, actor, open, shield: createCreatureShieldState(), visual }
  }
  const animals: ReturnType<typeof fitted>[] = []
  for (const rig of rigs) { animals.push(fitted(rig)); yield }
  let disposed = false, warming = false
  function* warmMeshes() {
    if (disposed) return
    yield* batch.warmMeshes(camera)
    if (banks) yield banks.meshes[0]
    const visual = animals[0].visual
    visual.prepareForWarm(camera)
    warming = true
    yield visual.mesh
  }
  const cover = { precompileMeshes: warmMeshes, precompileQualityMeshes: warmMeshes, dispose() {} }
  game.add?.(cover,'Drylands wildlife warm-up')

  const bounce = createShieldBounce()
  const cooldowns = new Map<number,number>()
  let last = 0, shown = NaN, dt = 0, active = false
  const unhear = onDisturbance((x,y,z,radius,_,kind) => {
    if (!active || kind !== DISTURBANCE_LASER || game.isPaused || !faunaShield.value) return
    for (const a of animals) absorbCreatureShieldLaser(a.shield,a.actor,x,y,z,radius,last,moment.size)
  })
  function scan(x: number,y: number,z: number,vx: number,vy: number,vz: number) {
    for (const a of animals) absorbCreatureShieldShot(a.shield,a.actor,x,y,z,vx,vy,vz,dt,last,moment.size)
  }
  function advance(seconds: number) {
    dt = Number.isFinite(shown) ? seconds-last : 0
    last = seconds
    shown = dayNow()
    moment.seconds = shown
    moment.hour = hourWhere(site.x, moment.size, shown)
    moment.watch = watch.value
    const vehicles = worldVehicles()
    moment.visitors = vehicles.length ? vehicles : worldPeople()
    active = site.floor > worldLavaAltitude.value + .5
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

  // Camera and quality enter only here, after every animal has its world pose.
  function update(seconds: number) {
    if (disposed || !Number.isFinite(seconds)) return
    if (warming) {
      animals[0].visual.activateFromPool()
      warming = false
    }
    const frozen = Number.isFinite(shown) && (game.isPaused || seconds<=last)
    if (!frozen) advance(seconds)
    const eye = camera.position, range = faunaRange.value
    const tx = nearestImage(site.x,eye.x,moment.size)-site.x
    const tz = nearestImage(site.z,eye.z,moment.size)-site.z
    top.position.set(tx,0,tz)
    const far = range > 0 ? Math.max((mobile ? 60 : 105)*range,firstSight) : 0
    const mid = (mobile ? 12 : 19)*range
    const near = (faunaDetail.value ? 5 : 3)*range
    function detail(root: T.Group) {
      const p = root.position
      const d2 = (p.x+tx-eye.x)**2+(p.y-eye.y)**2+(p.z+tz-eye.z)**2
      root.visible = active && d2 < far*far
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
    if (banks) {
      const { root, meshes } = banks
      detail(root)
      if (overHorizon(site.x+tx,site.z+tz,HORIZON_ROOM,site.floor+HORIZON_ROOM)) root.visible = false
      for (let i=0;i<meshes.length;i++) meshes[i].visible = root.visible && i === root.userData.level
    }
    batch.sync()
  }
  const unregister = registerWildlifeSource(visit => {
    if (active) for (const {actor,role} of animals) {
      visit(actor.x,actor.y,actor.z,actor.radius,3.4,speciesIds[role],names[role],true,watch.value)
    }
  })
  function dispose() {
    if (disposed) return
    disposed = true
    unregister()
    unhear()
    game.remove?.(cover)
    for (const a of animals) a.visual.dispose()
    cooldowns.clear()
    batch.dispose()
    banks?.dispose()
    palette.dispose()
    top.removeFromParent()
    top.userData.fauna = undefined
    retire(top)
    top.clear()
    animals.length = 0
  }
  update(0)
  /** For `?meet=prairie-dog`: the sentinel, the one who always stands up and never leaves her mound. */
  function whereabouts(animal: string, t: number): Whereabouts | undefined {
    if (disposed || animal !== 'prairie-dog' || !site.town) return undefined
    const frame = newFrame(), at = (role: Role, seconds: number) => {
      drylandPose(site,role,{ ...moment, seconds, hour: 12, visitors: [] },frame)
      return { x: frame.x, y: frame.y, z: frame.z, hx: Math.cos(frame.yaw), hz: -Math.sin(frame.yaw) }
    }
    const here = at('sentinel',t)
    if (!Number.isFinite(here.x+here.y+here.z)) return undefined
    // The whole town is kept clear of a visitor's wheels: its mounds, and wherever the others go in their round.
    const about = () => ({ home: here.x, way: [
      ...mounds.map(([u,v]) => { const p = { x: 0, z: 0 }; locate(site,u,v,p); return p }),
      ...TOWN.flatMap(role => Array.from({ length: CYCLE/2 }, (_,i) => at(role,t+2*i))),
    ] })
    return { ...here, tall: SENTINEL_TALL, keep: SENTINEL_KEEP, about }
  }
  const handle = { site, animals, update, dispose, whereabouts }
  top.userData.fauna = handle
  return handle
}

/** A piece at a time (#866). */
const create = (ctx: WorldFaunaContext) => orTakenBack(made => build(made,ctx))

export const DRYLANDS_CAST = { id: 'drylands-cast', matches: matchesDrylands, create, arrival: DRYLAND_SIZE } as const
