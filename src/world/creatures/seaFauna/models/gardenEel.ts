import * as THREE from 'three/webgpu'
import { schoolEye } from './schoolEye'

// A single closed tube. v is the fraction exposed above the burrow, independent
// of how many rings survive. The school can bow from the base without a skeleton.
export function gardenEelGeometry(level: 0 | 1 | 2) {
  const stations = [
    [.002,.01,0], [.053,.012,0], [.11,.012,0], [.16,.012,0], [.21,.012,.001],
    [.26,.012,.003], [.304,.012,.005], [.343,.013,.008], [.357,.015,.014],
    [.371,.019,.022], [.385,.021,.032], [.396,.014,.043],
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
  for (const eye of eyes) schoolEye(positions,colors,uv,indices,eye,.008,level===0)
  const tip = positions.length/3
  vertex(.054,.4,0,.5,0xffdf91)
  for (let i = 0; i < count; i++) indices.push(tip,last+i,last+(i+1)%count)
  const mesh = new THREE.BufferGeometry()
  mesh.setAttribute('position',new THREE.Float32BufferAttribute(positions,3))
  mesh.setAttribute('color',new THREE.Float32BufferAttribute(colors,3))
  mesh.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2))
  mesh.setIndex(indices)
  mesh.computeVertexNormals()
  return mesh
}
