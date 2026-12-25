import * as THREE from 'three/webgpu'
import { schoolEye } from './schoolEye'

// A colony shares one bending tube per distance. Height is the bend weight
// from the burrow to the crown, including the points that form the eyes.
export function gardenEelGeometry(level: 0 | 1 | 2) {
  // Height, forward offset, fore and aft radius, width and drop at the chin.
  // The tucked neck opens into a sloping cheek and a short upturned snout.
  const stations = [
    [.002, 0, .017, .017, 0],
    [.066,-.002, .019, .018, 0],
    [.144,-.007, .018, .017, 0],
    [.225,-.009, .017, .016, 0],
    [.290,-.005, .016, .015, .002],
    [.332, .004, .019, .017, .005],
    [.355, .015, .025, .021, .009],
    [.376, .030, .027, .024, .012],
    [.391, .044, .018, .016, .006],
  ]
  const rows = [[0,1,2,3,4,5,6,7,8], [0,3,5,7,8], [0,5,7]][level]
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
    const [height,offset,radius,width,drop] = stations[row]
    const start = positions.length / 3
    for (let i = 0; i < count; i++) {
      // Keep a vertex on each cheek at the middle distance too.
      const turn = count === 5 ? [0,.25,.4,.6,.75][i] : i/count
      const angle = 2*Math.PI*turn
      const front = Math.cos(angle), side = Math.sin(angle)
      const flank = Math.abs(side) > .95
      const mark = flank && (row === 1 || row === 3 || row === 5)
      const speckle = row < 7 && (row*7 + Math.min(i,count-i)*3) % 4 === 0
      const base = front > .5 ? 0xfffae0 : front < -.5 ? 0xcab67c : 0xeee8c3
      if (row === 7 && flank && level < 2) eyes.push(start+i)
      const shade = mark ? 0x20212b : speckle ? 0x716341 : base
      vertex(offset+front*radius, height-front*drop, -side*width, turn, shade)
      const a = start + i, b = start + (i+1)%count
      if (start === 1) indices.push(0,b,a)
      else indices.push(a-count,b-count,b, a-count,b,a)
    }
  }
  const last = positions.length/3-count
  for (const eye of eyes) schoolEye(positions,colors,uv,indices,eye,.012,level===0)
  const tip = positions.length/3
  // The crown stays at the full height: `v` is 0 at the sand and exactly 1 here, which is what the bend reads.
  vertex(.057,.4,0,.5,0xffdf91)
  for (let i = 0; i < count; i++) indices.push(tip,last+i,last+(i+1)%count)
  const mesh = new THREE.BufferGeometry()
  mesh.setAttribute('position',new THREE.Float32BufferAttribute(positions,3))
  mesh.setAttribute('color',new THREE.Float32BufferAttribute(colors,3))
  mesh.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2))
  mesh.setIndex(indices)
  mesh.computeVertexNormals()
  return mesh
}
