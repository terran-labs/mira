import * as T from 'three/webgpu'
import { attribute, float, mix, positionView, uniform, vec3 } from 'three/tsl'
import { resolvedQualityProfile } from '../../core/quality'
import { faunaRange } from '../../../shared/faunaParams'
import { nearestImage } from '../../../shared/wrap'
import { FarGroup } from '../../core/farGroup'
import { retire } from '../../core/retire'
import { LateJob, nextFrame, type SliceStep } from '../../core/sliced'
import { applyCurve, markStaticCurveTree } from '../curve'
import { lodDitherKeep, lodFadeValue } from '../lod/lodFadeNode'
import { LodField, lodViewFactor, registerLodKind, wantedLevel } from '../lod/lodTransitions'
import { BARK_RELIEF, coniferMaterial } from '../terrain/conifers/coniferMaterial'
import { fernSurface } from '../terrain/redwoods/largeFern'
import { usePlantIrradiance, useRoughEnvironment } from '../terrain/vegBlend'
import { CREATURE_SOUND_REDWOOD, emitCreatureSound } from '../creatureSounds'
import { prepareKnocks } from './redwoodKnocks'
import type { HomeDay } from './bigfootDay'
import { driftPollen, pollenBed, POLLEN_REACH } from './bigfootPollen'
import { movableFinds } from './bigfootHands'
import { carveHome } from './bigfootHomeShapes'
import type { BigfootHomeSite } from './bigfootHomeSite'
import { homeSolids } from './bigfootHomeSolids'
import type { WorldFaunaContext } from './worldFauna'

export const HOLLOW_RANGE = 220

const levels = registerLodKind({
  id:'alpine.redwoodHollow', levels:['near','middle','far'], transition:'dither', shadow:'none',
  reaches: () => [32*faunaRange.value,80*faunaRange.value],
})

/** Give the covered draw just one triangle with the final vertex layout.
 * The real meshes use the same attributes, index type and materials. */
function sample() {
  const g = new T.BufferGeometry()
  g.setAttribute('position',new T.Float32BufferAttribute([0,0,0, .001,0,0, 0,.001,0],3))
  g.setAttribute('color',new T.Float32BufferAttribute(new Float32Array(9),3))
  g.setAttribute('uv',new T.Float32BufferAttribute(new Float32Array(6),2))
  g.setAttribute('leaf',new T.Float32BufferAttribute(new Float32Array(3),1))
  g.setIndex([0,1,2])
  g.computeVertexNormals()
  return g
}

/** The landing can settle twice, once for the view and again when control
 * returns. Check each slice, including jobs already running at handover. */
export class HomeJob extends LateJob {
  constructor(private readonly game: WorldFaunaContext['game'], work: Generator<SliceStep,void>) {
    super(work)
  }

  // LateJob consumes each work yield as a step. Only its outer iterator
  // passes promises through to runSliced, so pause here, outside the work.
  override *steps(): Generator<SliceStep,void> {
    const work = super.steps()
    while (!this.done) {
      if (this.game.worldInView && this.game.landingSettled === false) yield nextFrame()
      else if (work.next().done) return
      else yield
    }
  }
}

export function redwoodHome({ game, data, sampler, grove, groveAtlas }: WorldFaunaContext,
  away: (eye: { x: number; z: number }) => number) {
  const { scene, camera } = game
  const root = new T.Group()
  root.name = 'Redwood hollow'
  root.visible = false
  const field = new LodField(levels,1)
  const atlas = groveAtlas?.()
  const phone = resolvedQualityProfile()==='mobile'
  const relief = phone ? 0 : BARK_RELIEF
  const standIn = sample()

  function level(name:string, far=false) {
    const fade = uniform(1)
    const mesh = (m:T.MeshStandardNodeMaterial,label:string) => {
      m.name = label
      m.maskNode = lodDitherKeep(fade)
      applyCurve(m)
      const part = new T.Mesh(standIn,m)
      part.name = label
      part.frustumCulled = false
      part.visible = false
      root.add(part)
      return part
    }
    // The stand lends its paint to every part of the tree and to the
    // fallen limb. A headless placement study has no forest renderer.
    const plain = () => new T.MeshStandardNodeMaterial({vertexColors:true,side:T.DoubleSide,roughness:.87})
    // Match the forest's diffuse sky lighting. The unfiltered grazing
    // reflection otherwise picks out each furrow in silver at night.
    const bark = atlas ? coniferMaterial(atlas,{relief,grainFromUV:true}) : plain()
    usePlantIrradiance(bark)
    const wood = mesh(bark,name)
    if (far) return { fade, wood, finds:undefined }
    // The fern blades and keepsakes share a draw. Evaluate derivatives
    // before selecting the coverage so that leaf edges stay continuous.
    const m = plain()
    useRoughEnvironment(m)
    const leaf = attribute('leaf','float')
    const { color,coverage } = fernSurface(positionView.length())
    m.colorNode = mix(vec3(1),color,leaf)
    m.opacityNode = mix(float(1),coverage,leaf)
    m.alphaTest = .5
    return { fade, wood, finds:mesh(m,name+' interior') }
  }
  const views = [level('Fire hollow'),level('Redwood base'),level('Redwood clearing',true)]
  const parts = views.flatMap(v=>v.finds ? [v.wood,v.finds] : [v.wood])
  // The far mesh contains the whole clearing. Prepare it first, so even
  // a fast driver needn't wait for the four closer meshes. Never show
  // one half of a closer level while its other shader is still pending.
  const shaders = views.map(v => (v.finds ? [v.wood,v.finds] : [v.wood]).map(mesh =>
    new FarGroup(v.finds ? mesh.name : 'Bigfoot hollow', () => [mesh], away,
      eye => away(eye) < HOLLOW_RANGE*faunaRange.value, 'hidden', HOLLOW_RANGE)))
  const groups = [...shaders].reverse().flat()
  const ready = (level:number) => shaders[level].every(group => group.ready)
  let warming: FarGroup | undefined, nextWrite = 0
  function approach() {
    if (warming) {
      if (!warming.ready) return
      // Count from completion. A queued write can wait behind other work.
      warming = undefined
      nextWrite = performance.now() + 1000
    }
    const next = groups.find(group => !group.ready)
    if (!next || performance.now() < nextWrite || !Number.isFinite(away(camera.position))) return
    warming = next
    next.mayDraw(camera.position)
  }
  markStaticCurveTree(root)
  scene.add(root)
  const ground = (x:number,z:number) => sampler.heightAt(x,z)
  const details = ['near','mid','far'] as const
  const offset = new T.Vector3(), clip = new T.Matrix4(), frustum = new T.Frustum(), box = new T.Box3()
  function at({log}:BigfootHomeSite) {
    const eye = camera.position
    return offset.set(nearestImage(log.x,eye.x,data.size),log.y,nearestImage(log.z,eye.z,data.size))
  }
  const distance = (place:BigfootHomeSite) => at(place).distanceTo(camera.position)
  const inRange = (place:BigfootHomeSite) => distance(place) < HOLLOW_RANGE * faunaRange.value
  type Shape = { body:T.BufferGeometry; finds?:T.BufferGeometry; pollen:number; move:ReturnType<typeof movableFinds> }

  // Carve off scene. The view, reservations and colliders must change
  // together, even if another stroke interrupts the carving.
  function prepare(place:BigfootHomeSite, day?:HomeDay) {
    const wanted = wantedLevel(distance(place)*lodViewFactor(camera.fov),levels.reaches(),-1,0)
    const first = ready(wanted) ? wanted : views.length-1
    const bounds = new T.Box3()
    const parts: Array<Shape | undefined> = []
    const drift: ReturnType<typeof driftPollen>[] = []
    function* carve(i:number) {
      const part = yield* carveHome(place,ground,details[i],data.settings.look,phone)
      const move = movableFinds((part.finds ?? part.body).getAttribute('position') as T.BufferAttribute,part.ranges,place)
      parts[i] = { ...part, move }
      for (const geometry of [part.body, part.finds]) {
        if (!geometry) continue
        geometry.computeBoundingBox()
        bounds.union(geometry.boundingBox!)
      }
    }
    const entry = new HomeJob(game,carve(first))
    const more = new HomeJob(game,(function* () {
      for (let i=0;i<views.length;i++) if (i!==first) {
        yield* carve(i)
        mount(i,parts[i]!)
      }
      const bed = yield* pollenBed(place, ground, grove && ((x,z)=>grove.waterAt(x,z,sampler.data)))
      if (bed) for (const [i,part] of parts.entries()) {
        if (part?.finds) drift[i]=driftPollen(part.finds.getAttribute('position') as T.BufferAttribute,part.pollen,bed)
      }
      if (!day) return
      const bank: Float32Array[] = []
      yield* prepareKnocks(day.echo,bank)
      const { log } = place
      day.onStrike = (pattern,hit) => emitCreatureSound(CREATURE_SOUND_REDWOOD,log.x,log.y+.88,log.z,bank[pattern*3+hit])
      day.waitingForKnocks = false
    })())
    function drop() {
      entry.drop()
      more.drop()
      if (day) day.onStrike = undefined
      for (const part of parts) {
        part?.body.dispose()
        part?.finds?.dispose()
      }
    }
    return { place, first, bounds, parts, drift, entry, more, drop }
  }
  type Clearing = ReturnType<typeof prepare>
  let active: Clearing | undefined, staged: Clearing | undefined
  let solids: ReturnType<typeof homeSolids> | undefined
  let releaseShore: (() => void) | undefined
  function clearBank() {
    releaseShore?.()
    const p = active?.place.shore
    releaseShore = p && grove?.clearShore?.(p.x,p.z,POLLEN_REACH)
  }
  function mount(i:number, part:Shape) {
    const v = views[i]
    v.wood.geometry = part.body
    v.wood.frustumCulled = !!part.finds
    if (part.finds) v.finds!.geometry = part.finds
  }
  function unseen(c:Clearing) {
    if (!inRange(c.place)) return true
    clip.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse)
    frustum.setFromProjectionMatrix(clip,camera.coordinateSystem)
    box.copy(c.bounds).translate(at(c.place))
    const p = c.place.shore
    if (p) {
      const {log} = c.place
      offset.x += p.x-log.x
      offset.y = p.y
      offset.z += p.z-log.z
      box.expandByPoint(offset)
    }
    return !frustum.intersectsBox(box.expandByScalar(POLLEN_REACH))
  }
  function clearSite(keep = false) {
    staged?.drop()
    staged = undefined
    if (keep && active) {
      active.more.drop()
      clearBank()
      return
    }
    active?.drop()
    active = undefined
    clearBank()
    solids?.dispose()
    solids = undefined
    root.visible = false
    field.begin()
    for (const mesh of parts) {
      mesh.visible = mesh.frustumCulled = false
      mesh.geometry = standIn
    }
  }

  return {
    clearSite, clearBank, inRange, groups, approach,
    stage(place: BigfootHomeSite, day?: HomeDay) {
      staged ??= prepare(place,day)
      return staged.entry
    },
    // A stroke can replace the same tree in sight, in a single frame.
    publish(covered:boolean) {
      if (!staged?.entry.done || !ready(staged.first)) return false
      const next = staged, place = next.place
      const old = active?.place
      const same = old && old.hollow?.tree.x === place.hollow?.tree.x && old.hollow?.tree.z === place.hollow?.tree.z
        && old.log.x === place.log.x && old.log.z === place.log.z
      if (!covered && !same && (!unseen(next) || (active && !unseen(active)))) return false
      staged = undefined
      clearSite()
      active = next
      mount(next.first,next.parts[next.first]!)
      if (game.world) solids = homeSolids(game.world,data.size,place)
      clearBank()
      return true
    },
    showFinds(points:T.Vector3[],day:HomeDay,visible:boolean) {
      if (active && root.visible) for (const [i,part] of active.parts.entries()) {
        if (views[i].wood.visible) part?.move?.(points,day.places,visible)
      }
    },
    get obstacles() { return solids?.obstacles },
    syncColliders(...args: Parameters<ReturnType<typeof homeSolids>['syncColliders']>) {
      solids?.syncColliders(...args)
    },
    *warm() {
      if (!active) camera.getWorldDirection(root.position).multiplyScalar(4).add(camera.position)
      yield* parts
    },
    update(dt: number, day?:HomeDay) {
      if (!active) return
      if (game.worldInView && game.landingSettled !== false && !active.more.done) void active.more.sliced(1)
      root.position.copy(at(active.place))
      const d = root.position.distanceTo(camera.position)
      root.visible = d < HOLLOW_RANGE*faunaRange.value
      field.begin()
      if (!root.visible) return
      // Hold the complete arrival shape until another level can replace it.
      const reaches = levels.reaches()
      const nearest = ready(0) ? 0 : ready(1) ? reaches[0] : Infinity
      const choice = field.step(0,Math.max(nearest,d*lodViewFactor(camera.fov)),dt,reaches)
      const level = active.parts[choice] ? choice : active.first
      const mix = level===choice && active.parts[field.from[0]] ? field.mix[0] : 1
      for (let i=0;i<views.length;i++) {
        const v = views[i]
        v.wood.visible = i===level || (mix<1 && i===field.from[0])
        if (v.finds) v.finds.visible = v.wood.visible
        if(day && v.wood.visible) active.drift[i]?.(day)
        v.fade.value = lodFadeValue(mix,i!==level)
      }
    },
    dispose() {
      for (const group of groups) group.dispose()
      clearSite()
      root.removeFromParent()
      for (const mesh of parts) mesh.material.dispose()
      standIn.dispose()
      retire(root)
      root.clear()
    },
  }
}
