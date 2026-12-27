import * as T from 'three/webgpu'
import { smoothstep, uniform, uv, vec3 } from 'three/tsl'
import { faunaDetail, faunaRange } from '../../../../shared/faunaParams'
import { nearestImage } from '../../../../shared/wrap'
import { resolvedQualityProfile } from '../../../core/quality'
import { retire } from '../../../core/retire'
import { LateJob, type SliceStep } from '../../../core/sliced'
import { markStaticCurveTree } from '../../curve'
import { worldVehicles } from '../../people'
import { sunWhere } from '../../sky/sunWhere'
import { registerAcrossWater, unregisterAcrossWater } from '../../water/acrossSurface'
import type { CreaturePlan } from '../plan'
import { newCreaturePose } from '../pose'
import { applyCreaturePose, trunkHeight } from '../rig'
import { guardBodies } from '../volcanicFauna/guards'
import { volcanicMaterials } from '../volcanicFauna/models/parts'
import type { WorldFaunaContext } from '../worldFauna'
import { FaunaBatch, shieldBetween, type ShieldEllipsoid } from '../worldFauna/batch'
import { useAnimalLight } from '../worldFauna/coatLight'
import { joint, randomStream, scenery } from '../worldFauna/sculpt'
import { ROOSTS, type GlassBank } from './glassBank'
import { GLIDER_SIZE, gliderFrame } from './glassFlight'
import { emberling } from './models/emberling'
import { glasswing, glasswingOrder } from './models/glasswing'
import { newEmberlingFrame } from './pack'

export function birdFrames(plan: CreaturePlan) {
  const walkers = plan.groups[0].members.map(member => ({
    member, body:newCreaturePose(member.spec.species.legs.length), frame:newEmberlingFrame(),
  }))
  return { walkers, wings:ROOSTS.map(gliderFrame) }
}

/** V is zero on the solid parts, slightly negative on a vein and lowest on the thin panes.
 * Backlighting belongs only to the panes, and only with the sun behind them. */
function glassFilm(mobile: boolean) {
  const film = scenery(new T.MeshStandardNodeMaterial({
    name:'Glasswing silk', vertexColors:true, roughness:.45, transparent:true, depthWrite:true,
  }),mobile)
  useAnimalLight(film)
  const sun = uniform(0)
  const thin = smoothstep(.12,.66,uv().y.negate())
  film.opacityNode = uv().y.add(1).min(1)
  film.emissiveNode = vec3(1,.54,.24).mul(thin).mul(sun)
  return { film,sun }
}

/** The survey and moving marks exist before there is a mesh. Only the late job makes skins or shields. */
export function birdBodies(ctx: WorldFaunaContext, bank: GlassBank, frames: ReturnType<typeof birdFrames>) {
  const { game,data,sampler } = ctx, { camera } = game
  const mobile = resolvedQualityProfile() === 'mobile'
  const ground = (x:number,z:number) => sampler.heightAt(x,z)
  const top = new T.Group(), batch = new FaunaBatch()
  top.name = 'Fire glass birds'
  top.visible = false
  const citizens: { root:T.Group; bounds:ShieldEllipsoid; flyer:boolean; animate(t:number):void }[] = []
  const films = new Map<T.SkinnedMesh,{root:T.Group; order:(left:boolean)=>void}>()
  const lamps = new Map<T.Group,T.Object3D>()
  let guards: ReturnType<typeof guardBodies> | undefined, palette: ReturnType<typeof volcanicMaterials> | undefined
  let glass: ReturnType<typeof glassFilm> | undefined
  const bodies = new LateJob(build())
  function* build(): Generator<SliceStep,void> {
    palette = volcanicMaterials(mobile)
    glass = glassFilm(mobile)
    const coat = (i:number) => ({ mobile,palette:palette!,batch,random:randomStream(data.seed ^ (0x3e61+i*0x9e3)) })
    yield
    const fits: (()=>void)[] = []
    for (const [i,{member,body,frame}] of frames.walkers.entries()) {
      const root = joint(top,'Emberling '+(i+1))
      root.scale.setScalar(member.spec.scale)
      const model = emberling(coat(i),root,member.spec.species.legs,trunkHeight(member),i)
      model.rig.tread = ground
      fits.push(() => {
        const rest = newEmberlingFrame().look
        const bounds = batch.fitEllipsoid(root,[-1,0,1].map(turn => () =>
          model.pose({...rest,headYaw:turn,neck:1,crest:1,arms:1,tailYaw:.72*turn},0)),.025)!
        citizens.push({root,bounds,flyer:false,animate(t) {
          applyCreaturePose(model.rig,member,body)
          model.pose(frame.look,t+i*2.4)
          const heat = .16+.17*(1+Math.sin(.84*t+i))+.38*bank.warmth*body.look
          // The first joint drives Fire's shared ember shader at every distance.
          lamps.get(root)!.userData.volcanicLight = heat*(1-.6*frame.look.sleep)
        }})
      })
      yield
    }
    for (const [i,f] of frames.wings.entries()) {
      const root = joint(top,'Glasswing '+(i+1))
      root.scale.setScalar(GLIDER_SIZE)
      const model = glasswing(coat(i+8),root,i)
      fits.push(() => {
        const rest = gliderFrame().pose
        const folded = batch.fitEllipsoid(root,[() => model.pose(rest,0)],.04)!
        const spread = batch.fitEllipsoid(root,[-1,0,1].map(flap => () =>
          model.pose({...rest,legs:0,grip:0,spread:1,flap},0)),.04)!
        const bounds = {...folded}
        citizens.push({root,bounds,flyer:true,animate(t) {
          model.pose(f.pose,t)
          root.rotation.set(f.roll,-Math.atan2(f.hz,f.hx),f.pitch,'YZX')
          const grip = -model.perch.x*GLIDER_SIZE*f.pose.grip
          root.position.set(f.x+grip*f.hx,f.y,f.z+grip*f.hz)
          shieldBetween(folded,spread,f.pose.spread,bounds)
        }})
      })
      yield
    }
    yield* batch.buildSteps(top,palette.fur,palette.polished,!mobile,ground)
    for (const fit of fits) { fit(); yield }
    for (const child of top.children) {
      const mesh = child as T.SkinnedMesh
      if (!mesh.isSkinnedMesh || mesh.material !== palette.fur) continue
      const owner = citizens.find(c => mesh.name.startsWith(c.root.name+','))
      if (!owner) continue // The batch also keeps a mesh for shader compilation.
      if (owner.flyer) {
        mesh.material = glass.film
        films.set(mesh,{root:owner.root,order:glasswingOrder(mesh.geometry)})
        // Detached skins keep a matrix at the origin. All roosts and flight paths are above the water.
        registerAcrossWater(mesh,'above')
      } else lamps.set(owner.root,mesh.skeleton.bones[0])
    }
    guards = guardBodies(game,citizens,data.size,mobile)
    markStaticCurveTree(top)
    game.scene.add(top)
  }
  const right = new T.Vector3(), view = new T.Vector3()
  function draw(time:number,dt:number,seconds:number) {
    if (!bodies.done) {
      if (game.worldInView) void bodies.sliced()
      return
    }
    if (!guards || !glass) return
    const eye = camera.position
    top.position.set(nearestImage(bank.x,eye.x,data.size)-bank.x,0,nearestImage(bank.z,eye.z,data.size)-bank.z)
    const range = faunaRange.value
    view.copy(eye).sub(top.position)
    const visible = range > 0 && (view.x-bank.x)**2+(view.z-bank.z)**2 < (160*range+25)**2
    if (!visible && !top.visible) return
    top.visible = visible
    for (const bird of citizens) {
      bird.animate(time)
      const {root,flyer} = bird
      const d = view.distanceToSquared(root.position)
      const near = (mobile ? 4.6 : 7)*range*(flyer ? 1.9 : 1)
      root.visible = visible && d < ((mobile ? 92 : 150)*range*(flyer ? 1 : .55))**2
      root.userData.level = d < near*near ? 0 : d < (near*(faunaDetail.value ? 4 : 2.8))**2 ? 1 : 2
    }
    guards.update(dt,seconds,worldVehicles(),top.position)
    batch.sync()
    if (!visible) return
    const sun = sunWhere(bank.x,bank.z,data.size,time)
    const to = view.sub(citizens[frames.walkers.length].root.position).normalize()
    glass.sun.value = sun ? .92*Math.max(0,-(sun.x*to.x+sun.z*to.z+sun.rise*to.y)/Math.hypot(1,sun.rise))**6 : 0
    for (const [mesh,{root,order}] of films) if (mesh.visible) {
      right.set(0,0,1).applyQuaternion(root.quaternion)
      order(right.dot(view.copy(eye).sub(top.position).sub(root.position))<0)
    }
  }
  function dispose() {
    bodies.drop()
    for (const mesh of films.keys()) unregisterAcrossWater(mesh)
    guards?.dispose()
    films.clear()
    top.removeFromParent()
    batch.dispose()
    glass?.film.dispose()
    palette?.dispose()
    retire(top)
    top.clear()
  }
  return { bodies,top,draw,dispose }
}
