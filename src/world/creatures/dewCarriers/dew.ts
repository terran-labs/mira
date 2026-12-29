import * as T from 'three/webgpu'
import { attribute, cameraPosition, cameraWorldMatrix, modelWorldMatrix, positionGeometry, smoothstep, uv, vec3, vec4 } from 'three/tsl'
import { animalOutput } from '../../../fx/post/animalHistory'
import { showroomLights } from '../../../vehicles/skins/showroomLights'
import { keepsake } from '../keepsakes'
import { randomStream, scenery, smooth } from '../worldFauna/sculpt'
import type { Fan } from './body'
import { ARRIVE, LEAVE } from './day'
import { jewel, rib } from './shell'

// A spherical cap in a depth tested disc. Near the eye the reflection
// crosses the bead. Further away the same highlight covers a few samples
// so it survives the phone's downsampling without blinking between pixels.
function water(mobile: boolean) {
  const mat = scenery(new T.MeshBasicNodeMaterial({name:'Dew on stone'}),mobile)
  const anchor = attribute('bead','vec4')
  const world = modelWorldMatrix.mul(vec4(anchor.xyz,1)).xyz
  const sight = cameraPosition.sub(world)
  const far = smoothstep(4,18,sight.length())
  const tint = attribute('mineral','vec4')
  const radius = anchor.w.mul(far.mul(tint.w.mul(2.1).sub(.25)).add(1))
  mat.positionNode = anchor.xyz.add(cameraWorldMatrix.mul(vec4(positionGeometry.xy.mul(radius),0,0)).xyz)
  const xy = uv().mul(2).sub(1)
  const r2 = xy.dot(xy)
  mat.maskNode = r2.lessThan(1)
  const normal = cameraWorldMatrix.mul(vec4(xy,r2.oneMinus().max(0).sqrt(),0)).xyz
  const eye = sight.normalize()
  const reflected = normal.mul(normal.dot(eye).mul(2)).sub(eye)
  const { sunDir,sunColor,skyRimColor } = showroomLights
  const alignment = reflected.dot(sunDir).clamp()
  // Water returns very little of the sky face on. The steep rim
  // reflects it, and the curved lens concentrates light on the stone.
  const rim = smoothstep(.52,1,r2)
  const arc = smoothstep(.48,1,reflected.y)
  const sky = skyRimColor.mul(arc.mul(.32).add(rim.mul(.54)).add(.018)).mul(vec3(.65,.86,1))
  const lens = xy.sub(vec3(.05,-.51,0).xy)
  const focus = smoothstep(.01,.28,lens.dot(lens)).oneMinus()
  const through = skyRimColor.add(sunColor).mul(tint.rgb).mul(focus.mul(.52).add(.085))
  const glint = xy.sub(vec3(-.32,.42,0).xy)
  const spark = smoothstep(.006,.07,glint.dot(glint)).oneMinus()
  const sparkle = alignment.pow(22).mul(4).add(spark.mul(.66))
  // A bead narrower than the reflection still returns a fraction of
  // the incident light. A dark sky and dark sun always give black.
  const fleck = sunColor.mul(.6).add(skyRimColor.mul(2.9)).mul(r2.oneMinus().clamp())
  mat.colorNode = through.add(sky).add(skyRimColor.mul(spark.mul(2.3)))
    .add(sunColor.mul(sparkle)).add(fleck.mul(far).mul(tint.w))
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
    const angle = side*((groove ? .83 : .28) + random()*.84)
    const at = new T.Vector3()
    rib(q)(angle,at)
    const size = (.75+.5*random())*(groove ? .032 : .024)
    at.z += side*size*.54
    at.y += Math.cos(angle)*size*.5
    return { at,size,start:random()*.39, catchLight:groove && Math.abs(q)!==1 ? .94 : .24+random()*.14 }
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
  const mineral = new T.InstancedBufferAttribute(new Float32Array(4*bead.count),4)
  for (let i=0; i<fans.length; i++) {
    const c = jewel((seed+i*65521)>>>0)
    for (let j=0; j<drops[i].length; j++) mineral.setXYZW(i*drops[i].length+j,c.r,c.g,c.b,drops[i][j].catchLight)
  }
  geometry.setAttribute('mineral',mineral)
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
      if (root.visible) shell.updateWorldMatrix(true,false)
      for (const drop of drops[i]) {
        const growth = smooth(wet,drop.start,1)
        if (!growth || !root.visible) { bead.setXYZW(n++,0,0,0,0); continue }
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
