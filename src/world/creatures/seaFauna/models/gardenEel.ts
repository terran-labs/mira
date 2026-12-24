import * as THREE from 'three/webgpu'
import { schoolEye } from './schoolEye'

// A body as thick as a thumb and a head half as wide again with a large eye each side: at the
// first size the colony read as grass stems, not animals (frames 07j and 07k, e2fe67d50).
// A single closed tube. v is the fraction exposed above the burrow, independent
// of how many rings survive. The school can bow from the base without a skeleton.
export function gardenEelGeometry(level: 0 | 1 | 2) {
  const stations = [
    [.002,.016,0], [.053,.02,0], [.11,.02,0], [.16,.02,0], [.21,.02,.001],
    [.26,.02,.003], [.3,.02,.005], [.335,.022,.009], [.352,.027,.017],
    [.37,.033,.028], [.386,.031,.041], [.398,.019,.053],
  ]
  const rows = [[0,1,3,5,6,8,9,10,11], [0,5,8,10,11], [0,7,10]][level]
  const count = [8,5,4][level]
  const eyes: number[] = []
  const positions: number[] = [], colors: number[] = [], uv: number[] = [], indices: number[] = []
  const tint = new THREE.Color()
  function vertex(x: number, y: number, z: number, u: number, hex: number) {
    positions.push(x,y,z)
    uv.push(u,y/.4)
    tint.setHex(hex).toArray(colors, colors.length)
  }
  vertex(0,0,0,.5,0xd6c295)
  for (const row of rows) {
    const [height,radius,offset] = stations[row]
    const start = positions.length / 3
    for (let i = 0; i < count; i++) {
      const angle = 2 * Math.PI * i / count
      const front = Math.cos(angle), side = Math.sin(angle)
      const eye = row === 10 && Math.abs(side) > .8 && front > -.1
      const mark = (row === 1 || row === 6 || row === 8) && Math.abs(side) > .8
      const speckle = row < 9 && (row * 7 + Math.min(i, count-i) * 3) % 5 === 0
      const base = front > .5 ? 0xfffff3 : front < -.5 ? 0xf9de9b : 0xfff5ce
      if (eye && level<2) eyes.push(start+i)
      vertex(offset + front*radius, height, -side*radius, i/count,
        mark ? 0x282531 : speckle ? 0x977447 : base)
      const a = start + i, b = start + (i+1)%count
      if (start === 1) indices.push(0,b,a)
      else indices.push(a-count,b-count,b, a-count,b,a)
    }
  }
  const last = positions.length/3-count
  for (const eye of eyes) schoolEye(positions,colors,uv,indices,eye,.014,level===0)
  const tip = positions.length/3
  // The crown stays at the full height: `v` is 0 at the sand and exactly 1 here, which is what the bend reads.
  vertex(.066,.4,0,.5,0xffdf91)
  for (let i = 0; i < count; i++) indices.push(tip,last+i,last+(i+1)%count)
  const mesh = new THREE.BufferGeometry()
  mesh.setAttribute('position',new THREE.Float32BufferAttribute(positions,3))
  mesh.setAttribute('color',new THREE.Float32BufferAttribute(colors,3))
  mesh.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2))
  mesh.setIndex(indices)
  mesh.computeVertexNormals()
  return mesh
}
