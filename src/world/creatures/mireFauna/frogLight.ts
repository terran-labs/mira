import * as T from 'three/webgpu'
import { attribute, smoothstep, uv, vec3 } from 'three/tsl'
import { faunaShade } from '../../../../shared/faunaParams'
import { addCurvePivots, applyCurve, writeCurvePivot } from '../../curve'
import { registerAcrossWater, unregisterAcrossWater } from '../../water/acrossSurface'
import type { frog } from './motion'

// The leaf isn't terrain. One transparent draw for the pond carries five
// contact patches per frog plus the light scattered around a calling sac.
// The eye now draws with the coat, freeing the old close gloss draw.
export function frogLight(mobile: boolean) {
  const capacity = 6*6
  const geometry = new T.PlaneGeometry()
  addCurvePivots(geometry,capacity)
  const strength = new T.InstancedBufferAttribute(new Float32Array(capacity),1).setUsage(T.StreamDrawUsage)
  geometry.setAttribute('frogLight',strength)
  const material = new T.MeshBasicNodeMaterial({
    name:'Mire frog shade and glow',transparent:true,depthWrite:false,polygonOffset:true,polygonOffsetFactor:-1,
  })
  if (mobile) material.userData.leanFog = 'fx'
  applyCurve(material,'vehicle')
  const amount = attribute<'float'>('frogLight','float')
  const distance = uv().sub(.5).length().mul(2)
  const fall = smoothstep(0,1,distance).oneMinus()
  const lit = amount.greaterThan(0)
  material.colorNode = lit.select(vec3(1,.35,.06),vec3(.006,.008,.003))
  material.opacityNode = amount.abs().mul(lit.select(fall.pow(4),fall)).min(1)
  const mesh = new T.InstancedMesh(geometry,material,capacity)
  mesh.name = material.name
  mesh.frustumCulled = false
  // Both the prints and the halo lie on the dry side of the pond.
  mesh.renderOrder = 0
  registerAcrossWater(mesh,'above')
  mesh.instanceMatrix.setUsage(T.StreamDrawUsage)
  mesh.matrixAutoUpdate = mesh.matrixWorldAutoUpdate = false
  mesh.visible = false
  const local = new T.Matrix4(), matrix = new T.Matrix4()
  const face = new T.Quaternion().setFromAxisAngle(new T.Vector3(1,0,0),-Math.PI/2)
  const point = new T.Vector3(), size = new T.Vector3()
  function stamp(owner: T.Matrix4, power: number) {
    const i = mesh.count++
    mesh.setMatrixAt(i,matrix)
    writeCurvePivot(geometry,i,owner)
    strength.setX(i,power)
  }
  function update(frogs: ReturnType<typeof frog>[], camera: T.Camera) {
    mesh.count = 0
    for (const {root,pivot,throat} of frogs) {
      if (!root.visible) continue
      const shade = root.userData.contact * faunaShade.value
      const glow = throat.userData.voice
      if (!(shade>0 && root.userData.level<2) && !glow) continue
      root.updateWorldMatrix(true,false)
      pivot?.updateWorldMatrix(true,false)
      const owner = (pivot ?? root).matrixWorld
      if (shade>0 && root.userData.level<2) {
        // Lie just above the contact face in the moving frog's tangent
        // plane, including its turn on the lip. Fade as the toes peel off.
        for (const [x,z,w,d,alpha] of prints) {
          local.compose(point.set(x,-.018,z),face,size.set(w,d,1))
          matrix.multiplyMatrices(root.matrixWorld,local)
          stamp(owner,-shade*alpha)
        }
      }
      if (glow>0) {
        point.set(0,-.007,0)
        throat.localToWorld(point)
        const range = point.distanceTo(camera.position)
        // A real throat falls below a pixel across the pond. Spread its
        // halo at distance, leaving the membrane itself sharp in a portrait.
        const fade = T.MathUtils.smoothstep(range,3,30)
        size.setScalar(.115+.55*fade)
        matrix.compose(point,camera.quaternion,size)
        stamp(owner,glow*(.13+.52*fade))
      }
    }
    mesh.visible = mesh.count>0
    if (mesh.visible) {
      mesh.instanceMatrix.needsUpdate = true
      strength.needsUpdate = true
    }
  }
  return {mesh,update,dispose() { unregisterAcrossWater(mesh); geometry.dispose(); material.dispose() }}
}

// Belly, hands, feet. Each patch reaches just past the discs at the tips.
const prints = [
  [0,0,.10,.077,.56],
  [.027,-.023,.034,.039,.54],[.027,.023,.034,.039,.54],
  [-.017,-.028,.043,.044,.54],[-.017,.028,.043,.044,.54],
] as const
