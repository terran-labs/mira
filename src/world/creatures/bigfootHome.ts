import * as T from 'three/webgpu'
import { uniform } from 'three/tsl'
import { faunaRange } from '../../../shared/faunaParams'
import { nearestImage } from '../../../shared/wrap'
import { retire } from '../../core/retire'
import { LateJob } from '../../core/sliced'
import { applyCurve, markStaticCurveTree } from '../curve'
import { lodDitherKeep, lodFadeValue } from '../lod/lodFadeNode'
import { LodField, lodViewFactor, registerLodKind } from '../lod/lodTransitions'
import { WATER_RENDER_ORDER } from '../terrain/volcanics'
import { carveHome } from './bigfootHomeShapes'
import type { BigfootHomeSite } from './bigfootHomeSite'
import { homeSolids } from './bigfootHomeSolids'
import type { WorldFaunaContext } from './worldFauna'

const levels = registerLodKind({
  id:'alpine.redwoodHollow', levels:['near','far'], transition:'dither', shadow:'none',
  reaches: () => [48*faunaRange.value],
})

/** Give the covered draw just one triangle with the final vertex layout.
 * The furniture is carved after play begins and never changes the material. */
function sample() {
  const g = new T.BufferGeometry()
  g.setAttribute('position',new T.Float32BufferAttribute([0,0,0, .001,0,0, 0,.001,0],3))
  g.setAttribute('color',new T.Float32BufferAttribute(new Float32Array(9),3))
  g.setIndex([0,1,2])
  g.computeVertexNormals()
  return g
}

export function redwoodHome({ game, data, sampler }: WorldFaunaContext) {
  const { scene, camera } = game
  const root = new T.Group()
  root.name = 'Redwood hollow'
  root.visible = false
  const field = new LodField(levels,1)
  const weights = [uniform(1),uniform(1)]
  const standIn = sample()

  function part(name: string, level: number, water = false) {
    const m = new T.MeshStandardNodeMaterial({
      vertexColors:true, transparent:water, opacity:water ? .86 : 1, depthWrite:!water,
      roughness:water ? .19 : .94, side:water ? T.FrontSide : T.DoubleSide,
    })
    m.name = name
    m.maskNode = lodDitherKeep(weights[level])
    applyCurve(m)
    const mesh = new T.Mesh(standIn,m)
    mesh.name = name
    mesh.frustumCulled = false
    mesh.visible = false
    if (water) mesh.renderOrder = WATER_RENDER_ORDER
    root.add(mesh)
    return mesh
  }

  const close = part('Redwood bed and drum',0)
  const far = part('Redwood clearing',1)
  const pool = part('Still water at the log',0,true)
  const parts = [close,far,pool]
  markStaticCurveTree(root)
  scene.add(root)
  let site: BigfootHomeSite | undefined
  let job: LateJob | undefined, solids: ReturnType<typeof homeSolids> | undefined
  let built = false
  const ground = (x:number,z:number) => sampler.heightAt(x,z)
  function* make(place: BigfootHomeSite) {
    const near = yield* carveHome(place,ground,false)
    close.geometry = near.body
    if (near.water) pool.geometry = near.water
    yield
    far.geometry = (yield* carveHome(place,ground,true)).body
    yield
    for (const mesh of parts) mesh.frustumCulled = true
    if (game.world) solids = homeSolids(game.world,data.size,place)
    built = true
  }

  return {
    get obstacles() { return solids?.obstacles },
    syncColliders(...args: Parameters<ReturnType<typeof homeSolids>['syncColliders']>) {
      solids?.syncColliders(...args)
    },
    *warm() {
      if (!built) camera.getWorldDirection(root.position).multiplyScalar(4).add(camera.position)
      yield* parts
    },
    update(place: BigfootHomeSite, dt: number) {
      if (!game.worldInView) return
      if (!site) {
        site = place
        job = new LateJob(make(place))
        void job.sliced(1)
      }
      if (!built) return
      const eye = camera.position, log = place.log
      root.position.set(nearestImage(log.x,eye.x,data.size),log.y,nearestImage(log.z,eye.z,data.size))
      const distance = root.position.distanceTo(eye)
      root.visible = distance < 220*faunaRange.value
      field.begin()
      if (!root.visible) return
      const level = field.step(0,distance*lodViewFactor(camera.fov),dt)
      const mix = field.mix[0]
      weights[level].value = mix
      if (mix<1) weights[field.from[0]].value = lodFadeValue(mix,true)
      close.visible = level===0 || mix<1
      pool.visible = !!place.pond && close.visible
      far.visible = level===1 || mix<1
    },
    dispose() {
      job?.drop()
      solids?.dispose()
      root.removeFromParent()
      for (const mesh of parts) {
        if (mesh.geometry!==standIn) mesh.geometry.dispose()
        mesh.material.dispose()
      }
      standIn.dispose()
      retire(root)
      root.clear()
    },
  }
}
