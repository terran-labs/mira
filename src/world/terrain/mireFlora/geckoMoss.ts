import * as T from 'three/webgpu'
import { attribute, uniform } from 'three/tsl'
import type { Pulse } from '../../../audio/geckoJam'
import { applyCurve } from '../../curve'
import type { Circle } from './geckoSites'

const { cos, sin, PI } = Math
const count = 68

/** One low mound, with its outer skirt buried and a fringe of fine upright shoots. */
function cushion(random: () => number) {
  const vertices: number[] = [], colors: number[] = [], lights: number[] = [], faces: number[] = []
  const green = new T.Color(0x215632), mint = new T.Color(0x77bb53)
  function point(a: number, r: number, y: number, glow = 0) {
    const i = vertices.length / 3
    vertices.push(r*cos(a), y, r*sin(a))
    colors.push(...green.clone().lerp(mint, Math.max(0,y)*random()*2.7).toArray())
    lights.push(glow)
    return i
  }
  const n = 14
  point(0,0,.35)
  for (let j = 0; j < 3; j++) for (let k = 0; k < n; k++) {
    const a = k*2*PI/n
    const i = point(a, [.46,.86,1.06][j]*(1+.092*cos(5*a)), [.32,.18,-.14][j]+random()*.055,
      j === 0 && k % 5 === 1 ? .62 : 0)
    const next = k === n-1 ? i-n+1 : i+1
    if (j === 0) faces.push(0,next,i)
    else faces.push(i-n,next,i, i-n,next-n,next)
  }
  for (let i = 0; i < 64; i++) {
    const a = i*2.4, r = .45+.54*Math.sqrt(random())
    const h = .35 - .28*r*r
    const start = point(a-.067,r-.04,h-.12)
    point(a+.067,r-.04,h-.12)
    point(a+.024,r+.069,h+.09+random()*.11,i%3 ? 0 : 1.25+random())
    faces.push(start,start+1,start+2)
  }
  const g = new T.BufferGeometry()
  g.setAttribute('position',new T.Float32BufferAttribute(vertices,3))
  g.setAttribute('color',new T.Float32BufferAttribute(colors,3))
  g.setAttribute('mossTip',new T.Float32BufferAttribute(lights,1))
  g.setIndex(faces)
  g.computeVertexNormals()
  return g
}

/** The CPU sends three coefficients for the whole grove. Each tip samples the wave at its own azimuth. */
export function mossWave(beat: Pulse, out: T.Vector3) {
  return out.set(.19 + 1.3*beat.kick + .92*beat.snareClick + beat.bass*.5,
    .5*beat.bass*cos(beat.wave), .5*beat.bass*sin(beat.wave))
}

export function createMoss(scene: T.Scene, sites: Circle[], random: () => number) {
  const wave = uniform(new T.Vector3())
  const mat = new T.MeshStandardNodeMaterial({ name: 'Mire moss', vertexColors: true, roughness: .98, side: T.DoubleSide })
  const tip = attribute<'float'>('mossTip','float')
  const phase = attribute<'vec3'>('mossPhase','vec3')
  const hue = attribute<'vec3'>('mossHue','vec3')
  mat.emissiveNode = hue.mul(tip.pow(2).mul(phase.dot(wave)).mul(4.8))
  applyCurve(mat, 'instance')
  const geometry = cushion(random)
  const angles: number[] = [], hues: number[] = []
  for (let j = 0; j < count; j++) {
    const a = j*2.39996
    angles.push(1,cos(a),sin(a))
    hues.push(...new T.Color(j%11 === 0 ? 0xae66ff : j%3 ? 0x46ffdc : 0xb6ff45).toArray())
  }
  geometry.setAttribute('mossHue', new T.InstancedBufferAttribute(new Float32Array(hues),3))
  geometry.setAttribute('mossPhase', new T.InstancedBufferAttribute(new Float32Array(angles),3))
  const pads = sites.map(site => {
    const mesh = new T.InstancedMesh(geometry,mat,count)
    mesh.name = 'Gecko moss'
    mesh.visible = mesh.frustumCulled = false
    const matrix = new T.Matrix4(), up = new T.Vector3(0,1,0)
    const rot = new T.Quaternion(), scale = new T.Vector3(), normal = new T.Vector3()
    const ground = site.ground
    for (let j = 0; j < count; j++) {
      const a = j*2.39996, r = j < 12 ? .71*random() : 2.08+.72*random()
      const x = r*cos(a), z = r*sin(a), w = .23+.32*random(), u = x+site.x, v = z+site.z
      normal.set(ground(u-w,v)-ground(u+w,v),2*w,ground(u,v-w)-ground(u,v+w)).normalize()
      rot.setFromUnitVectors(up,normal).multiply(new T.Quaternion().setFromAxisAngle(up,a))
      matrix.compose(new T.Vector3(x,ground(u,v)-site.y,z),rot,scale.set(w,w,w*.78))
      mesh.setMatrixAt(j,matrix)
    }
    scene.add(mesh)
    return mesh
  })
  const warm = new T.InstancedMesh(geometry,mat,1)
  warm.visible = warm.frustumCulled = false
  scene.add(warm)
  return {
    pads, wave,
    warm(matrix: T.Matrix4) {
      warm.setMatrixAt(0,matrix)
      warm.instanceMatrix.needsUpdate = true
      return warm
    },
    dispose() {
      for (const mesh of [...pads,warm]) { mesh.removeFromParent(); mesh.dispose() }
      geometry.dispose()
      mat.dispose()
    },
  }
}
