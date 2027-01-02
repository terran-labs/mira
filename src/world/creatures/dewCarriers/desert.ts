import { GreetingReply } from '../greeting'
import { faunaRange } from '../../../../shared/faunaParams'
import { DEW_SEND_INTERVAL_S, encodeDewShifts } from '../../../../shared/dewCarriers'
import { nearestImage, wrapDistance } from '../../../../shared/wrap'
import { dropStage } from '../../../audio/song/sevenDrops'
import { FarGroup } from '../../../core/farGroup'
import { resolvedQualityProfile } from '../../../core/quality'
import { orTakenBack, type SliceStep } from '../../../core/sliced'
import { isFeaturePermitted, resolveBiomeContext } from '../../biomeCanon'
import { markStaticCurveTree } from '../../curve'
import { LodField, lodViewFactor } from '../../lod/lodTransitions'
import { worldVehicles } from '../../people'
import { dayNow } from '../../sky/dayCycle'
import type { CastFamily, CastMember } from '../cast'
import { laidHomes } from '../home'
import { rankedHome } from '../returnHome'
import { guardBodies } from '../volcanicFauna/guards'
import type { WorldFaunaContext } from '../worldFauna'
import { FAN_SCALE } from './body'
import { circleStart, morningAt } from './day'
import { dewDue, dewOnFans } from './dew'
import { COUNT, DUNE_HOME, duneGrounds } from './dune'
import { guideToCarriers } from './guide'
import { fanLevels, fanSteps } from './index'
import { poseFan } from './motion'
import { currentDewShifts, dewRoom } from './sync'
import { walkingLine } from './walk'

type Eye = { x:number; z:number }

function* gather(made: { drop:()=>void }, ctx: WorldFaunaContext): Generator<SliceStep,CastMember> {
  const choices = yield* laidHomes(ctx,DUNE_HOME)
  if (!choices?.length) return { update(){},dispose(){},stays:()=>true,reseat(){},round:()=>undefined }
  const home = rankedHome(ctx,choices,duneGrounds)
  const { game,data:{ size,seed } } = ctx
  const { camera } = game
  const ground = (x: number,z: number) => ctx.sampler.heightAt(x,z)
  const drawn = (x: number,z: number) => ctx.drawnGround?.heightAt(x,z) ?? ground(x,z)
  const mobile = resolvedQualityProfile()==='mobile'
  const { top,batch,fans,dispose } = yield* fanSteps(game.scene,drawn,mobile,seed,COUNT)
  const dew = dewOnFans(top,fans,seed,mobile)
  const drop = [dispose,dew.dispose]
  made.drop = () => { while (drop.length) drop.pop()!() }

  const first = fans[0]
  const fit = (raised: number) => () => poseFan(first,()=>0,(_t,p)=>{
    p.angle = p.x = p.z = 0
  },0,0,raised,0)
  const bounds = batch.fitEllipsoid(first.root,[fit(0),fit(1)],.015)!
  const gatherLine = () => walkingLine(home.here??choices[0],seed,size,ground)
  let group = gatherLine()
  const guards = guardBodies(game,fans.map((fan,i)=>{
    const s = group.line[i].scale
    fan.frame.scale.setScalar(s*FAN_SCALE)
    const b = { ...bounds }
    for (const axis of Object.keys(b) as (keyof typeof b)[]) b[axis] *= s
    fan.root.userData.shieldBounds = b
    return { root:fan.root,bounds:b }
  }),size,mobile)
  drop.push(guards.dispose)
  markStaticCurveTree(top)
  // Measure to the edge of their whole route, including the resting circle.
  // Entry asks about both the vehicle and the lens before the first update.
  const morning = { since:0,rate:0,hour:0 }
  const reach = () => (mobile ? 64 : 96)*faunaRange.value
  const away = (eye: Eye) => {
    const site = home.here
    return site ? wrapDistance(site.x,site.z,eye.x,eye.z,size)-24 : Infinity
  }
  const skins = () => batch.warmMeshes(camera)
  const inSight = (distance: (eye: Eye)=>number) => (eye: Eye) => distance(eye)<reach()/lodViewFactor(camera.fov)
  const near = inSight(away)
  const far = new FarGroup('Dew carriers',skins,away,near,'there')
  // A finite distance asks for the shader last even beside a dry shell.
  // Infinity would put it to sleep until the first drop was already due.
  const dewAway = (eye: Eye) => {
    if (!home.here) return Infinity
    morningAt(home.here,size,dayNow(),morning)
    return dewDue(morning) ? away(eye) : Number.MAX_SAFE_INTEGER
  }
  const beads = new FarGroup('Fan dew',()=>[dew.mesh],dewAway,inSight(dewAway),'there')
  function* warm() {
    if (!drop.length) return
    yield* skins()
    yield dew.mesh
    yield* guards.warm()
  }
  const cover = { precompileMeshes:warm, precompileQualityMeshes:warm, farGroups:()=>[far,beads], dispose(){} }
  game.add?.(cover,'Dew carriers')
  drop.push(()=>{ far.dispose(); beads.dispose(); game.remove?.(cover) })
  drop.push(guideToCarriers(()=>home.here && faunaRange.value ? group.line : undefined,()=>group.activity()))
  const detail = new LodField(fanLevels,COUNT)
  const shiftBuf = new Array<number>(COUNT * 2).fill(0)
  const replies = fans.map((_, i) => new GreetingReply('dewCarrier', i))
  const circle = { x:0, y:0, z:0, start:-Infinity }
  const quiet = () => { if (dropStage.circle===circle) dropStage.circle = undefined }
  drop.push(quiet)
  let last = -Infinity, shown = 0, visible = true
  let reporting = false, lastSent = -Infinity
  function hide() {
    if (!visible) return
    for (const fan of fans) fan.root.visible = false
    dew.mesh.visible = false
    batch.sync()
    guards.update(0,shown,[],top.position)
    visible = false
  }
  function update(seconds: number) {
    if (!drop.length || !Number.isFinite(seconds)) return
    guards.finishWarm()
    if (home.arrive()) {
      group = gatherLine()
      // An edit can bring the dune back while the shells are still dry.
      beads.mayDraw(camera.position)
      last = -Infinity
    }
    const site = home.here
    if (!site) { quiet(); return hide() }
    const fresh = !Number.isFinite(last)
    const dt = fresh ? -1 : game.isPaused ? 0 : Math.max(0,Math.min(.1,seconds-last))
    if (fresh || dt>0) shown = dayNow()
    last = seconds
    // Keep Search current even on the other side of the world. Only
    // reconstruct the feet and solve the skeletons within sight.
    morningAt(site,size,shown,morning)
    const cars = worldVehicles()
    detail.begin()
    const eye = camera.position, range = reach(), zoom = lodViewFactor(camera.fov)
    // A phone can hear the circle beyond the last visible shell.
    // Keep the sound independent of the camera's zoom and mesh range.
    circle.start = range ? circleStart(site,size,shown,morning) : -Infinity
    // Before the carriers have been drawn on screen, start from the room's current sidesteps
    // so late joiners match an active driver from frame 1 without ever snapping a visible carrier (#1968).
    let stepDt = dt
    if (fresh || !visible) {
      const agreed = currentDewShifts(shown)
      if (agreed) {
        group.adopt(agreed.shifts, Math.max(0, shown - agreed.t))
        stepDt = -1
      }
    }
    group.update(shown,morning,stepDt,cars,circle.start)
    const room = dewRoom()
    if (room) {
      const { active } = group.sidesteps(shiftBuf)
      const ownsNear = group.hasMovingVehicle(cars, id => room.speaksFor(id))
      if (active && (ownsNear || reporting)) {
        reporting = true
        if (shown - lastSent >= DEW_SEND_INTERVAL_S || shown < lastSent) {
          lastSent = shown
          room.send(encodeDewShifts(shown, shiftBuf))
        }
      } else if (reporting && !active) {
        reporting = false
        lastSent = shown
        room.send(null)
      }
    } else {
      reporting = false
    }
    if (Number.isFinite(circle.start)) {
      circle.x = circle.y = circle.z = 0
      for (const m of group.line) {
        circle.x += m.x/COUNT
        circle.y += m.y/COUNT
        circle.z += m.z/COUNT
      }
      dropStage.circle = circle
    } else quiet()
    if (!far.mayDraw(eye) || !range || away(eye)>=range/zoom) return hide()
    const { x,z } = site
    top.position.set(nearestImage(x,eye.x,size)-x,0,nearestImage(z,eye.z,size)-z)
    const ex = eye.x-top.position.x, ez = eye.z-top.position.z
    let any = false
    const reaches = fanLevels.reaches()
    for (let i=0; i<COUNT; i++) {
      const fan = fans[i], m = group.line[i]
      const metric = Math.hypot(ex-m.x,ez-m.z,eye.y-m.y)*zoom
      fan.root.visible = metric<range
      if (!fan.root.visible) continue
      any = true
      fan.root.userData.level = detail.step(i,metric/m.scale,Math.max(0,dt),reaches)
      poseFan(fan,drawn,m.path,shown,m.phase,m.raised,m.look,m.rest,m.lift,m.hands)
      const perk = replies[i].sample(shown, m, size, m.raised > 0 && m.raised < 1)
      fan.ears[0].rotation.z += .34 * perk
      fan.ears[1].rotation.z += .24 * perk
      fan.head.rotation.z -= .23 * perk
    }
    if (!any) return hide()
    visible = true
    guards.update(Math.max(0,dt),seconds,cars,top.position)
    batch.sync(detail)
    // Shortening the day brings the deadline forward. Only a real drop
    // can be too early for the shader, never the countdown to it.
    dew.update(morning.since,eye)
    if (dew.mesh.visible && !beads.mayDraw(eye)) dew.mesh.visible = false
  }

  function settle(now: WorldFaunaContext, untouched?: Parameters<typeof home.check>[1]) {
    ctx = now
    if (home.check(now,untouched)) { quiet(); hide() }
    return true
  }
  update(0)
  return { update,dispose:made.drop, grounds:home.grounds,
    round:()=>home.reserved && duneGrounds(home.reserved),
    stays(now,_spared,untouched){ return settle(now,untouched) },
    reseat(now){ settle(now) },
  }
}

export const DEW_CARRIERS = {
  id:'dew-carriers',
  matches:data=>isFeaturePermitted(resolveBiomeContext({settings:data.settings}),'fauna:dew-carriers'),
  create:(ctx: WorldFaunaContext)=>orTakenBack(made=>gather(made,ctx)),
} satisfies CastFamily
