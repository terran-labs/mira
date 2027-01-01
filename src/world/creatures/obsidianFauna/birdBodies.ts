import { buildResident, nearArrival } from '../residentBuild'
import { farStart, nearEnd } from '../nearFloor'
import * as T from 'three/webgpu'
import { attribute, cameraPosition, fract, normalView, positionViewDirection, positionWorld, smoothstep, uniform, uv, vec2, vec3 } from 'three/tsl'
import { faunaDetail, faunaRange } from '../../../../shared/faunaParams'
import { nearestImage, wrapDistance } from '../../../../shared/wrap'
import { FarGroup } from '../../../core/farGroup'
import { resolvedQualityProfile } from '../../../core/quality'
import { retire } from '../../../core/retire'
import { LateJob, type SliceStep } from '../../../core/sliced'
import { markStaticCurveTree } from '../../curve'
import type { WorldPerson } from '../../people'
import { nightVisNode } from '../../terrain/bioGlow'
import { skyAccessLight } from '../../terrain/caves/skyAccessNodes'
import { registerAcrossWater, unregisterAcrossWater } from '../../water/acrossSurface'
import { fireLight, fireLightFor } from '../fireLight'
import type { CreaturePlan } from '../plan'
import { newCreaturePose } from '../pose'
import { applyCreaturePose, trunkHeight } from '../rig'
import { guardBodies } from '../volcanicFauna/guards'
import { volcanicMaterials } from '../volcanicFauna/models/parts'
import type { WorldFaunaContext } from '../worldFauna'
import { keepsake } from '../keepsakes'
import { FaunaBatch, shieldBetween, type ShieldEllipsoid } from '../worldFauna/batch'
import { useAnimalLight } from '../worldFauna/coatLight'
import { joint, randomStream, scenery } from '../worldFauna/sculpt'
import { passing } from './birdTraffic'
import { perchOf, ROOSTS, type GlassBank } from './glassBank'
import { GLIDER_SIZE, gliderFrame } from './glassFlight'
import { emberlingSteps } from './models/emberling'
import { glasswingOrder, glasswingSteps } from './models/glasswing'
import { newEmberlingFrame } from './pack'

export function birdFrames(plan: CreaturePlan, bank: GlassBank) {
  const walkers = plan.groups[0].members.map(member => ({
    member, body:newCreaturePose(member.spec.species.legs.length), frame:newEmberlingFrame(),
  }))
  return { sampled:NaN, walkers, wings:ROOSTS.map(gliderFrame), roosts:ROOSTS.map((_,i)=>perchOf(bank,i)) }
}

/** The two surfaces of the sail share their colours. At a grazing
 * angle light travels through more glass and the panes darken. */
function glassFilm(mobile: boolean) {
  const film = scenery(new T.MeshStandardNodeMaterial({
    name:'Glasswing silk', vertexColors:true, roughness:.45, transparent:true, depthWrite:true,
  }),mobile)
  useAnimalLight(film)
  const glass = uv().y.negate()
  const pane = smoothstep(.23,.92,glass)
  const rim = smoothstep(.94,1,uv().x).mul(pane)
  const grazing = normalView.dot(positionViewDirection).abs().oneMinus().clamp()
  const view = cameraPosition.sub(positionWorld).normalize()
  const through = view.negate().dot(uniform(skyAccessLight.keyDir)).max(0).pow(4)
  const pigment = attribute('color','vec3')
  const day = nightVisNode.oneMinus()
  const window = pigment.mul(through.mul(1.65).add(.26)).mul(pane)
  const glint = vec3(1,.74,.42).mul(rim).mul(through.add(.46))
  // Stagger fine overlapping feather tips along the breast. The wear
  // follows the skin and disappears before a mark is smaller than a pixel.
  const grid = uv().mul(vec2(2.8,3))
  const tile = fract(vec2(grid.x.add(grid.y.floor().mul(.5)),grid.y)).sub(.5)
  const edge = tile.x.add(.23).sub(tile.y.mul(tile.y).mul(1.75)).abs()
  const worn = smoothstep(.02,.12,edge).oneMinus().mul(smoothstep(.27,.5,tile.y.abs()).oneMinus())
    .mul(smoothstep(.15,.68,grid.fwidth().length()).oneMinus()).mul(smoothstep(0,.09,glass).oneMinus())
  film.colorNode = vec3(1).add(vec3(.71,.78,.9).mul(worn))
  film.roughnessNode = worn.mul(.22).add(.44)
  film.opacityNode = pane.mul(grazing.mul(-.19).add(.26)).oneMinus()
  const daylight = window.add(glint).mul(day)
  const { coat, transmitted } = fireLight()
  film.emissiveNode = daylight.add(coat.mul(smoothstep(0,.09,glass).oneMinus())).add(transmitted.mul(pane))
  return film
}

/** Feathers and glass. */
function birdCoats(mobile: boolean) {
  const palette = volcanicMaterials(mobile), glass = glassFilm(mobile)
  return { palette,glass,
    /** Drawn under a cover once, so its shaders are there: also for the birds made again on a world somebody has shaped (#542). */
    drawn:false,
    dispose() { glass.dispose(); palette.dispose() } }
}

/** Metres the walk and the flight reach from the middle of the bank. */
const BANK_REACH = 25

export function fireBirdLevel(d2: number, flyer: boolean, mobile: boolean, range: number, detail: number) {
  const scaled = (mobile ? 4.6 : 7) * range * (flyer ? 1.9 : 1)
  const far = scaled * (detail ? 4 : 2.8)
  if (!flyer) return d2 < scaled ** 2 ? 0 : d2 < far ** 2 ? 1 : 2
  const near = nearEnd(scaled)
  return d2 <= near ** 2 ? 0 : d2 < farStart(near, far) ** 2 ? 1 : 2
}

/** Only three specks and a ground shade go into the covered entry, or after it where the bank is far. The full birds wait for play. */
export function birdBodies(ctx: WorldFaunaContext, bank: GlassBank, frames: ReturnType<typeof birdFrames>) {
  const { game,data,sampler } = ctx, { camera } = game
  const mobile = resolvedQualityProfile() === 'mobile'
  const ground = (x:number,z:number) => sampler.heightAt(x,z)
  const top = new T.Group(), batch = new FaunaBatch()
  top.name = 'Fire glass birds'
  top.visible = false
  const citizens: { root:T.Group; bounds:ShieldEllipsoid; flyer:boolean; light:ReturnType<typeof fireLightFor>; animate(t:number):void }[] = []
  const films: {mesh:T.SkinnedMesh; root:T.Group; order:(left:boolean)=>void}[] = []
  const lamps = new Map<T.Group,T.Object3D>()
  let guards: ReturnType<typeof guardBodies> | undefined
  const coats = keepsake('coat',() => birdCoats(mobile)), { palette,glass } = coats
  // The emberling coat and the glasswing film both read the light from the first bone.
  const reflect = (root:T.Group, height:number) => fireLightFor(root, sampler, height, game.renderer, ctx.lavaBanks, top.position)
  // The visible skins share the batch's padded skeleton length. A transparent
  // material on an ordinary mesh or a shorter skeleton would warm the wrong shader.
  batch.standIn(top,palette.fur,palette.polished,!mobile,22,ground)
  const specks = [...batch.warmMeshes(camera)]
  for (const mesh of specks) if (mesh instanceof T.SkinnedMesh) mesh.userData.articulatedFauna = true
  const pane = (specks[0] as T.SkinnedMesh).clone()
  pane.material = glass
  pane.name = 'Wildlife glass warm-up'
  top.add(pane)
  registerAcrossWater(pane,'above')
  game.scene.add(top)
  pane.onAfterRender = () => { coats.drawn = true }
  function* warm() {
    yield* batch.warmMeshes(camera)
    yield pane
  }
  const away = (eye:{x:number; z:number}) => wrapDistance(bank.x,bank.z,eye.x,eye.z,data.size)-BANK_REACH
  // Keep the full bank margin for flight and walking. On phones the
  // outermost wing disappears well inside the desktop staging radius.
  const wingRange = mobile ? 92 : 150
  const drawReach = () => (mobile ? wingRange : 160)*faunaRange.value
  const nearBank = () => nearArrival(game, away, drawReach())
  // The herd already asks for the coat and ground shade. Discover their
  // other wearers under cover too. Only silk belongs to this bank alone.
  const far = new FarGroup('Fire glass birds',() => [pane],away,eye => away(eye) < drawReach(),'there',undefined,
    { inSight: nearBank, sight: drawReach })
  const bodies = new LateJob(build())
  const cover = {
    precompileMeshes:warm,
    precompileQualityMeshes:warm,
    farGroups:() => [far],
    async warmCpuDuringBatch(yieldFrame: (label: string) => Promise<void>) {
      if (!bodies.done && nearBank()) await bodies.covered(yieldFrame,'Building Fire glass birds',4)
    },
    prepareWorldCapture() {
      if (!bodies.done && nearBank()) bodies.now()
    },
    dispose() {},
  }
  game.add(cover,'Fire glass bird warm-up')
  let requested = false
  // Shell can run just the apply callback during a transition. Only an
  // actual draw sets `drawn`. Until then another quality pass may be needed.
  const applied = () => { requested = false }
  function* build(): Generator<SliceStep,void> {
    const coat = (i:number) => ({ mobile,palette,batch,random:randomStream(data.seed ^ (0x3e61+i*0x9e3)) })
    yield
    const fits: (()=>void)[] = []
    for (const [i,{member,body,frame}] of frames.walkers.entries()) {
      const root = joint(top,'Emberling '+(i+1))
      root.scale.setScalar(member.spec.scale)
      const model = yield* emberlingSteps(coat(i),root,member.spec.species.legs,trunkHeight(member),i)
      model.rig.tread = ground
      fits.push(() => {
        const rest = newEmberlingFrame().look
        const bounds = batch.fitEllipsoid(root,[-1,0,1].map(turn => () =>
          model.pose({...rest,headYaw:turn,neck:1,crest:1,arms:1,tailYaw:.72*turn},0)),.025)!
        citizens.push({root,bounds,flyer:false,light:reflect(root,.34*member.spec.scale),animate(t) {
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
      const model = yield* glasswingSteps(coat(i+8),root,i)
      fits.push(() => {
        const rest = gliderFrame().pose
        const folded = batch.fitEllipsoid(root,[() => model.pose(rest,0)],.04)!
        const spread = batch.fitEllipsoid(root,[-1,0,1].map(flap => () =>
          model.pose({...rest,legs:0,grip:0,spread:1,flap},0)),.04)!
        const bounds = {...folded}
        citizens.push({root,bounds,flyer:true,light:reflect(root,0),animate(t) {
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
        mesh.material = glass
        films.push({mesh,root:owner.root,order:glasswingOrder(mesh.geometry)})
        // Detached skins keep a matrix at the origin. All roosts and flight paths are above the water.
        registerAcrossWater(mesh,'above')
        yield
      } else lamps.set(owner.root,mesh.skeleton.bones[0])
    }
    yield
    guards = guardBodies(game,citizens,data.size,mobile)
    markStaticCurveTree(top)
  }
  const moving: WorldPerson[] = []
  function hide() {
    if (!top.visible) return
    top.visible = false
    for (let i=0;i<citizens.length;i++) citizens[i].root.visible = false
    moving.length = 0
    guards?.update(0,0,moving,top.position)
  }
  const right = new T.Vector3(), view = new T.Vector3()
  function draw(time:number,dt:number,seconds:number,vehicles:readonly WorldPerson[]) {
    // A layout change can finish after the entry sweep. Keep the group hidden
    // until the new glass has been drawn by the quality pass as well.
    // Left for later by the entry (#1477), its shaders come on their own.
    const open = far.mayDraw(camera.position)
    if (far.built) coats.drawn = true
    if (open && !coats.drawn && game.worldInView && !game.isApplyingQuality && !game.quality.isUltraCapturing && !requested) {
      requested = true
      game.quality.preparePostChange('Preparing glass wings',applied)
    }
    if (!bodies.done && game.worldInView) {
      buildResident(bodies, game, away, camera.position, drawReach(), { canDraw: open })
    }
    if (!bodies.done) return
    if (!guards || !coats.drawn || !open) return hide()
    const eye = camera.position
    top.position.set(nearestImage(bank.x,eye.x,data.size)-bank.x,0,nearestImage(bank.z,eye.z,data.size)-bank.z)
    const range = faunaRange.value
    view.copy(eye).sub(top.position)
    const visible = range > 0 && (view.x-bank.x)**2+(view.z-bank.z)**2 < (160*range+BANK_REACH)**2
    if (!visible) return hide()
    top.visible = true
    for (let i=0;i<citizens.length;i++) {
      const bird = citizens[i]
      const walking = frames.walkers[i]
      guards.actors[i].naturalEscape = bird.flyer ? frames.wings[i-frames.walkers.length].airborne
        : !walking.body.feet[0].stance && !walking.body.feet[1].stance
      bird.animate(time)
      const {root,flyer} = bird
      const d = view.distanceToSquared(root.position)
      root.visible = visible && d < (wingRange*range*(flyer ? 1 : .55))**2
      if (root.visible) bird.light(dt)
      root.userData.level = fireBirdLevel(d, flyer, mobile, range, faunaDetail.value)
    }
    if (dt>0) {
      moving.length = 0
      for (let i=0;i<vehicles.length;i++) if (passing(vehicles[i])) moving.push(vehicles[i])
      guards.update(dt,seconds,moving,top.position)
    }
    batch.sync()
    for (let i=0;i<films.length;i++) {
      const {mesh,root,order} = films[i]
      if (!mesh.visible) continue
      right.set(0,0,1).applyQuaternion(root.quaternion)
      order(right.dot(view.copy(eye).sub(top.position).sub(root.position))<0)
    }
  }
  function dispose() {
    bodies.drop()
    far.dispose()
    game.remove(cover)
    unregisterAcrossWater(pane)
    pane.removeFromParent()
    retire(pane)
    for (const {mesh} of films) unregisterAcrossWater(mesh)
    guards?.dispose()
    films.length = 0
    top.removeFromParent()
    batch.dispose()
    coats.dispose()
    retire(top)
    top.clear()
  }
  return { bodies,top,draw,hide,dispose }
}
