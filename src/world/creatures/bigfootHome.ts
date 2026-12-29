import * as T from 'three/webgpu'
import { attribute, float, mix, positionView, uniform, vec3 } from 'three/tsl'
import { resolvedQualityProfile } from '../../core/quality'
import { faunaRange } from '../../../shared/faunaParams'
import { nearestImage } from '../../../shared/wrap'
import { retire } from '../../core/retire'
import { LateJob } from '../../core/sliced'
import { applyCurve, markStaticCurveTree } from '../curve'
import { lodDitherKeep, lodFadeValue } from '../lod/lodFadeNode'
import { LodField, lodViewFactor, registerLodKind } from '../lod/lodTransitions'
import { BARK_RELIEF, coniferMaterial } from '../terrain/conifers/coniferMaterial'
import { fernSurface } from '../terrain/redwoods/largeFern'
import { usePlantIrradiance, useRoughEnvironment } from '../terrain/vegBlend'
import { CREATURE_SOUND_REDWOOD, emitCreatureSound } from '../creatureSounds'
import { prepareKnocks } from './redwoodKnocks'
import type { HomeDay } from './bigfootDay'
import { driftPollen, pollenBed } from './bigfootPollen'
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
 * The furniture is carved after play begins and never changes the material. */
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

export function redwoodHome({ game, data, sampler, grove, groveAtlas }: WorldFaunaContext) {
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
  markStaticCurveTree(root)
  scene.add(root)
  let site: BigfootHomeSite | undefined
  let job: LateJob | undefined, solids: ReturnType<typeof homeSolids> | undefined
  const moves: ReturnType<typeof movableFinds>[] = []
  const drift: ReturnType<typeof driftPollen>[] = []
  let built = false
  let releaseShore: (() => void) | undefined
  let shore: [number, number, number] | undefined
  function clearBank() {
    releaseShore?.()
    releaseShore = shore && grove?.clearShore?.(...shore)
  }
  const ground = (x:number,z:number) => sampler.heightAt(x,z)
  function* make(place: BigfootHomeSite,day?:HomeDay) {
    const bed = yield* pollenBed(place, ground, grove && ((x, z) => grove.waterAt(x, z, sampler.data)))
    if (bed) {
      shore = [place.log.x + bed.x, place.log.z + bed.z, Math.max(...bed.radii)]
      clearBank()
    }
    for (const [i,detail] of (['near','mid','far'] as const).entries()) {
      const { body,finds,ranges,pollen } = yield* carveHome(place,ground,detail,data.settings.look,phone)
      views[i].wood.geometry = body
      if (finds) views[i].finds!.geometry = finds
      const detailMesh = views[i].finds ?? views[i].wood
      if(bed && finds) drift[i]=driftPollen(finds.getAttribute('position') as T.BufferAttribute,pollen,bed)
      moves.push(movableFinds((finds??body).getAttribute('position') as T.BufferAttribute,ranges,place))
      // A carried find can leave the tree's static bounding sphere.
      detailMesh.frustumCulled = false
      yield
    }
    for (const v of views) if (v.finds) v.wood.frustumCulled = true
    if (game.world) solids = homeSolids(game.world,data.size,place)
    built = true
    if(day) {
      const bank:Float32Array[]=[]
      const log=place.log
      day.onStrike=(pattern,hit)=>{
        const sample=bank[pattern*3+hit]
        if(sample) emitCreatureSound(CREATURE_SOUND_REDWOOD,log.x,log.y+.88,log.z,sample)
      }
      yield* prepareKnocks(day.echo,bank)
    }
  }

  /** A stroke on the trail can move the hollow. Only its ground, finds and obstacles belong to the old site. */
  function clearSite() {
    job?.drop()
    job = undefined
    shore = undefined
    clearBank()
    solids?.dispose()
    solids = undefined
    moves.length = drift.length = 0
    root.visible = built = false
    site = undefined
    for (const mesh of parts) {
      mesh.visible = false
      mesh.frustumCulled = false
      if (mesh.geometry !== standIn) mesh.geometry.dispose()
      mesh.geometry = standIn
    }
  }

  return {
    clearSite, clearBank,
    showFinds(points:T.Vector3[],day:HomeDay,visible:boolean) {
      if (root.visible) for (const [i,move] of moves.entries()) if(views[i].wood.visible) move?.(points,day.places,visible)
    },
    get obstacles() { return solids?.obstacles },
    syncColliders(...args: Parameters<ReturnType<typeof homeSolids>['syncColliders']>) {
      solids?.syncColliders(...args)
    },
    *warm() {
      if (!built) camera.getWorldDirection(root.position).multiplyScalar(4).add(camera.position)
      yield* parts
    },
    update(place: BigfootHomeSite, dt: number, day?:HomeDay) {
      if (!game.worldInView) return
      if (!site) {
        site = place
        job = new LateJob(make(place,day))
        void job.sliced(1)
      }
      if (!built) return
      const eye = camera.position, log = place.log
      root.position.set(nearestImage(log.x,eye.x,data.size),log.y,nearestImage(log.z,eye.z,data.size))
      const distance = root.position.distanceTo(eye)
      root.visible = distance < HOLLOW_RANGE*faunaRange.value
      field.begin()
      if (!root.visible) return
      const level = field.step(0,distance*lodViewFactor(camera.fov),dt)
      const mix = field.mix[0]
      for (let i=0;i<views.length;i++) {
        const v = views[i]
        v.wood.visible = i===level || (mix<1 && i===field.from[0])
        if (v.finds) v.finds.visible = v.wood.visible
        if(day && v.wood.visible) drift[i]?.(day)
        v.fade.value = lodFadeValue(mix,i!==level)
      }
    },
    dispose() {
      clearSite()
      root.removeFromParent()
      for (const mesh of parts) mesh.material.dispose()
      standIn.dispose()
      retire(root)
      root.clear()
    },
  }
}
