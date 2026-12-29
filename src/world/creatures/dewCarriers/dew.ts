import * as T from 'three/webgpu'
import { attribute, cameraPosition, cameraWorldMatrix, modelWorldMatrix, positionGeometry, smoothstep, uv, vec3, vec4 } from 'three/tsl'
import { animalOutput } from '../../../fx/post/animalHistory'
import { showroomLights } from '../../../vehicles/skins/showroomLights'
import { keepsake } from '../keepsakes'
import { randomStream, scenery, smooth } from '../worldFauna/sculpt'
import type { Fan } from './body'
import { ARRIVE, LEAVE } from './day'
import { rib } from './shell'

// A spherical cap in a depth tested disc. Near the eye the reflection
// crosses the bead. Further away the same highlight covers a few samples
// so it survives the phone's downsampling without blinking between pixels.
function water(mobile: boolean) {
  const mat = scenery(new T.MeshBasicNodeMaterial({name:'Dew on stone'}),mobile)
  const anchor = attribute('bead','vec4')
  const world = modelWorldMatrix.mul(vec4(anchor.xyz,1)).xyz
  const sight = cameraPosition.sub(world)
  const far = smoothstep(4,18,sight.length())
  const radius = anchor.w.mul(far.mul(1.8).add(1))
  mat.positionNode = anchor.xyz.add(cameraWorldMatrix.mul(vec4(positionGeometry.xy.mul(radius),0,0)).xyz)
  const xy = uv().mul(2).sub(1)
  const r2 = xy.dot(xy)
  mat.maskNode = r2.lessThan(1)
  const normal = cameraWorldMatrix.mul(vec4(xy,r2.oneMinus().max(0).sqrt(),0)).xyz
  const eye = sight.normalize()
  const reflected = normal.mul(normal.dot(eye).mul(2)).sub(eye)
  const { sunDir,sunColor,skyRimColor } = showroomLights
  const alignment = reflected.dot(sunDir).clamp()
  const rim = smoothstep(-.45,.8,reflected.y)
  const sky = skyRimColor.mul(rim.mul(2.8).add(.18)).mul(vec3(.84,.96,1))
  const sparkle = alignment.pow(22).mul(5).add(alignment.pow(3).mul(.48))
  // A bead narrower than the reflection still returns a fraction of
  // the incident light. A dark sky and dark sun always give black.
  const fleck = sunColor.mul(.83).add(skyRimColor.mul(2.6)).mul(r2.oneMinus().clamp())
  mat.colorNode = sky.add(sunColor.mul(sparkle)).add(fleck.mul(far))
  mat.outputNode = animalOutput
  return mat
}

// Larger beads in the channels, smaller ones on the ribs. Choose the
// points once in the shell's own coordinates so they move with its hinge.
function onStone(seed: number) {
  const random = randomStream(seed)
  return Array.from({length:22},(_,i)=>{
    const side = i%2 ? -1 : 1
    const groove = i<10
    const q = Math.floor(i/2) - (groove ? 2 : 7.5)
    const angle = side*(.22 + random()*(groove ? 1.25 : .91))
    const at = new T.Vector3()
    rib(q)(angle,at)
    const size = (.75+.5*random())*(groove ? .032 : .024)
    at.z += side*size*.54
    at.y += Math.cos(angle)*size*.5
    return { at,size,start:random()*.39 }
  })
}

export function dewOnFans(top: T.Group, fans: Fan[], seed: number, mobile: boolean) {
  const drops = fans.map((_,i)=>onStone(seed^((i+1)*7919)))
  const quad = new T.PlaneGeometry(2,2)
  const geometry = new T.InstancedBufferGeometry()
  geometry.setIndex(quad.index)
  geometry.setAttribute('position',quad.attributes.position)
  geometry.setAttribute('uv',quad.attributes.uv)
  const bead = new T.InstancedBufferAttribute(new Float32Array(4*drops.length*drops[0].length),4)
  bead.setUsage(T.DynamicDrawUsage)
  geometry.setAttribute('bead',bead)
  geometry.instanceCount = 1
  const mat = keepsake('Fan dew',()=>water(mobile),mobile)
  const mesh = new T.Mesh(geometry,mat)
  mesh.name = 'Dew beads'
  mesh.frustumCulled = mesh.visible = false
  top.add(mesh)
  const point = new T.Vector3()
  function update(since: number) {
    const wet = smooth(since,-ARRIVE+5,0)*(1-smooth(since,LEAVE+8,LEAVE+65))
    mesh.visible = false
    if (!wet) return
    let n = 0
    for (let i=0; i<fans.length; i++) {
      const {root,shell,frame} = fans[i]
      if (!root.visible) continue
      shell.updateWorldMatrix(true,false)
      for (const drop of drops[i]) {
        const growth = smooth(wet,drop.start,1)
        if (!growth) continue
        point.copy(drop.at).applyMatrix4(shell.matrixWorld).sub(top.position)
        bead.setXYZW(n++,point.x,point.y,point.z,drop.size*growth*frame.scale.x)
      }
    }
    if (!n) return
    geometry.instanceCount = n
    bead.needsUpdate = mesh.visible = true
  }
  return {mesh,update,dispose() { mesh.removeFromParent(); geometry.dispose(); mat.dispose() }}
}
