import * as T from 'three/webgpu'
import { attribute, uniform, positionGeometry, vec3 } from 'three/tsl'
import { fastNoise3 } from '../../../core/shaderF16'
import { roles, isBelly, type Pulse } from '../../../audio/geckoJam'
import { lodDitherKeep } from '../../lod/lodFadeNode'
import { applyCurve } from '../../curve'
import { hotExposureNode } from '../../../vehicles/skins/hotExposure'
import { fitPool } from './geckoLight'
import type { Circle } from './geckoSites'

const { cos, sin, PI } = Math

/** Elliptical cushions with analytic normals. Join each stalk and lantern with
 * the same rings, so neither side ever shows an unlit cut through the tip. */
function cushion(tips: number[][], mobile: boolean, far: boolean) {
  const vertices: number[] = [], normals: number[] = [], colors: number[] = [], lights: number[] = [], faces: number[] = []
  const green = new T.Color(0x17452d), mint = new T.Color(0x64a959)
  const normal = new T.Vector3(), tint = new T.Color()
  function point(x: number, y: number, z: number, glow: number) {
    vertices.push(x,y,z)
    normal.normalize().toArray(normals,normals.length)
    tint.toArray(colors,colors.length)
    lights.push(glow)
  }
  // Rings progress downwards. Each sector shares its neighbours' normals.
  function connect(n: number) {
    const start = vertices.length/3-n
    for (let i=0;i<n;i++) {
      const here=start+i, next=start+(i+1)%n
      faces.push(here-n,next,here,here-n,next-n,next)
    }
  }
  const n = far ? 8 : mobile ? 16 : 24, rings = far ? 2 : mobile ? 4 : 6
  for (let j=0;j<=rings;j++) {
    const v = j*1.8/rings, radius = Math.max(.001,sin(v)), y = .321*cos(v)
    for (let k=0;k<n;k++) {
      const a = 2*PI*k/n
      const r = radius*(1+radius*(.045*cos(3*a)+.03*sin(5*a)))
      normal.set(r*cos(a),cos(v)/.321,r*sin(a))
      tint.copy(green).lerp(mint,.14+.5*cos(v)+.12*sin(3*a)*radius)
      point(r*cos(a),y,r*sin(a),0)
    }
    if (j) connect(n)
  }
  const sides = far ? 3 : mobile ? 4 : 6
  // Keep every point of light. At a distance just the two caps survive.
  const profile = far ? [[1,.01,1,1],[0,1,0,.9],[-1,.01,-1,.42]]
    : [[1,.01,1,1],[.6,.8,.6,1],[0,1,0,.9],[-.8,.59,-.56,.42],[-1,.24,0,0],[0,.36,0,0]]
  for (const [a,r,radius,lift,glow] of tips) {
    const x = r*cos(a), z = r*sin(a), h = .321*Math.sqrt(1-r*r)
    for (const [j,[d,w,ny,power]] of profile.entries()) {
      const base = j===5
      tint.copy(green).lerp(mint,base ? .27 : .9)
      for (let k=0;k<sides;k++) {
        const b = k*PI*2/sides
        normal.set(w*cos(b),ny,w*sin(b))
        point(x+radius*w*cos(b)+(base ? 0 : .044*cos(a)),base ? h-.065 : h+lift+d*radius,
          z+radius*w*sin(b)+(base ? 0 : .044*sin(a)),power*glow)
      }
      if (j) connect(sides)
    }
  }
  const g = new T.BufferGeometry()
  g.setAttribute('position',new T.Float32BufferAttribute(vertices,3))
  g.setAttribute('normal',new T.Float32BufferAttribute(normals,3))
  g.setAttribute('color',new T.Float32BufferAttribute(colors,3))
  g.setAttribute('mossTip',new T.Float32BufferAttribute(lights,1))
  g.setIndex(faces)
  return g
}

/** The CPU sends three coefficients for the whole grove. Each tip samples the wave at its own azimuth. */
export function mossWave(beat: Pulse, out: T.Vector3) {
  return out.set(.19 + 1.3*beat.kick + .92*beat.snareClick + beat.bass*.5,
    .5*beat.bass*cos(beat.wave), .5*beat.bass*sin(beat.wave))
}

export function createMoss(scene: T.Scene, sites: Circle[], random: () => number, mobile: boolean, night: T.Node<'float'>) {
  const wave = uniform(new T.Vector3())
  const mat = new T.MeshStandardNodeMaterial({ name: 'Mire moss', vertexColors: true, roughness: 1 })
  const tip = attribute<'float'>('mossTip','float')
  const phase = attribute<'vec3'>('mossPhase','vec3')
  const hue = attribute<'vec3'>('mossHue','vec3')
  const grain = fastNoise3(positionGeometry.mul(48)).mul(.28).add(.93)
  mat.colorNode = vec3(grain)
  const pulse = phase.dot(wave)
  // Scatter a little tip light into the green velvet, strongest at the crown.
  const velvet = attribute<'vec3'>('color','vec3').mul(2).add(.24)
  const spill = velvet.mul(grain).mul(positionGeometry.y.add(.18)).mul(pulse.mul(.12).add(.21))
  mat.emissiveNode = hue.mul(tip.mul(pulse).mul(2.35)).add(hue.mul(spill).mul(night).mul(hotExposureNode()))
  applyCurve(mat, 'instance')
  mat.maskNode = lodDitherKeep(uniform(1).onObjectUpdate(({object}) => Number(object?.userData.fade ?? 1)))
  const tips = Array.from({length:12}, (_,i) => [2.39996*i, .12+.78*Math.sqrt(random()),
    .027+.021*random(), .056+.105*random(), .7+random()*.55])
  const far = cushion(tips,mobile,true)
  let geometry: T.BufferGeometry | undefined
  // Several unequal colonies grow out of the bank. Leave broad gaps and the vehicle approach open.
  const colonies = [[-2.5,-.54,10],[1.57,-2.2,6],[2.31,.8,8],[-1.38,2.38,9],[.43,.05,5]]
  // The first cushion of each colony anchors its reflected light.
  let first = 0
  const centres = colonies.map(([, ,n]) => {
    const index = first
    first += n
    return index
  })
  const patches = colonies.flatMap(([x,z,n]) => Array.from({length:n}, (_,i) => {
    const a = i*2.39996, spread = Math.sqrt(i)*.31
    const u = x+spread*cos(a), v = z+spread*sin(a)
    return { x:u,z:v, angle:Math.atan2(v,u), size:(i===0 ? .6 : .19+.31*random())*(n===5 ? .65 : 1) }
  }))
  // Keep tuft crowns beside the three expanding bellies.
  for (const [i,role] of roles.entries()) {
    if (!isBelly(role)) continue
    const a = 2*PI*i/roles.length
    const x = 1.48*sin(a), z = -1.48*cos(a)
    for (const patch of patches) {
      const dx = patch.x-x, dz = patch.z-z, r = Math.hypot(dx,dz)
      const space = .49+patch.size
      if (r >= space) continue
      patch.x = x+dx*space/r
      patch.z = z+dz*space/r
      patch.angle = Math.atan2(patch.z,patch.x)
    }
  }
  const count = patches.length
  const angles: number[] = [], hues: number[] = []
  for (let j = 0; j < count; j++) {
    const a = patches[j].angle
    angles.push(1,cos(a),sin(a))
    hues.push(...new T.Color(j%11 === 0 ? 0xae66ff : j%3 ? 0x46ffdc : 0xb6ff45).toArray())
  }
  far.setAttribute('mossHue', new T.InstancedBufferAttribute(new Float32Array(hues),3))
  far.setAttribute('mossPhase', new T.InstancedBufferAttribute(new Float32Array(angles),3))
  const pads = sites.map(() => {
    const mesh = new T.InstancedMesh(far,mat,count)
    mesh.name = 'Gecko moss'
    mesh.visible = mesh.frustumCulled = false
    scene.add(mesh)
    return mesh
  })
  const pools = sites.map((): T.Matrix4[] => [])
  function* plant() {
    geometry = cushion(tips,mobile,false)
    geometry.setAttribute('mossHue',far.getAttribute('mossHue'))
    geometry.setAttribute('mossPhase',far.getAttribute('mossPhase'))
    for (let i=0;i<sites.length;i++) {
      yield
      seat(i)
    }
  }
  function seat(i: number) {
    const site = sites[i]
    const mesh = pads[i]
    const matrix = new T.Matrix4(), up = new T.Vector3(0,1,0)
    const rot = new T.Quaternion(), scale = new T.Vector3(), normal = new T.Vector3()
    const ground = site.ground
    for (let j = 0; j < count; j++) {
      const {x,z,size:w,angle:a} = patches[j], u = x+site.x, v = z+site.z
      normal.set(ground(u-w,v)-ground(u+w,v),2*w,ground(u,v-w)-ground(u,v+w)).normalize()
      rot.setFromUnitVectors(up,normal).multiply(new T.Quaternion().setFromAxisAngle(up,a))
      matrix.compose(new T.Vector3(x,ground(u,v)-site.y-.015,z),rot,scale.set(w,w,w*.78))
      mesh.setMatrixAt(j,matrix)
    }
    mesh.instanceMatrix.needsUpdate = true
    centres.forEach((j,k) => { pools[i][k] = fitPool(site,patches[j].x,patches[j].z) })
  }
  const warm = new T.InstancedMesh(far,mat,1)
  warm.visible = warm.frustumCulled = false
  scene.add(warm)
  return {
    pads, pools, wave, plant, centres, seat,
    patches,
    cushionHeight(x: number, z: number) {
      let top = 0
      for (const p of patches) {
        const d = p.size*p.size - (x-p.x)**2 - ((z-p.z)/.78)**2
        if (d > 0) top = Math.max(top, .321*Math.sqrt(d)-.015)
      }
      return top
    },
    detail(mesh: T.InstancedMesh, distance: number) {
      if (geometry) mesh.geometry = distance > (mesh.geometry === far ? 14 : 16) ? far : geometry
    },
    warm(matrix: T.Matrix4) {
      warm.setMatrixAt(0,matrix)
      warm.instanceMatrix.needsUpdate = true
      return warm
    },
    dispose() {
      for (const mesh of [...pads,warm]) { mesh.removeFromParent(); mesh.dispose() }
      geometry?.dispose()
      far.dispose()
      mat.dispose()
    },
  }
}
