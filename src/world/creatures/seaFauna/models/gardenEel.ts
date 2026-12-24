import * as THREE from 'three/webgpu'

// A single closed tube. v is the fraction exposed above the burrow, independent
// of how many rings survive. The school can bow from the base without a skeleton.
export function gardenEelGeometry(level: 0 | 1 | 2) {
  const stations = [
    [.002, .006, 0], [.053, .008, 0], [.11, .008, 0], [.16, .008, 0], [.21, .008, .001],
    [.26, .008, .002], [.304, .008, .003], [.343, .008, .005], [.368, .009, .009],
    [.382, .011, .014], [.39, .011, .021], [.397, .006, .028],
  ]
  const rows = [[0,1,2,3,4,5,6,7,8,9,10,11], [0,3,6,8,10,11], [0,4,10]][level]
  const count = [8,6,4][level]
  const positions: number[] = [], colors: number[] = [], uv: number[] = [], indices: number[] = []
  const tint = new THREE.Color()
  function vertex(x: number, y: number, z: number, u: number, hex: number) {
    positions.push(x,y,z)
    uv.push(u,y/.4)
    tint.setHex(hex).toArray(colors, colors.length)
  }
  vertex(0,0,0,.5,0xa69369)
  for (const row of rows) {
    const [height,radius,offset] = stations[row]
    const start = positions.length / 3
    for (let i = 0; i < count; i++) {
      const angle = 2 * Math.PI * i / count
      const front = Math.cos(angle), side = Math.sin(angle)
      const eye = row === 10 && Math.abs(side) > .8 && front > -.1
      const mark = (row === 1 || row === 6 || row === 8) && Math.abs(side) > .8
      const speckle = row < 9 && (row * 7 + Math.min(i, count-i) * 3) % 5 === 0
      const base = front > .5 ? 0xfff3cf : front < -.5 ? 0xc8ac6a : 0xefd69a
      vertex(offset + front*radius, height, -side*radius, i/count,
        eye ? 0x101e2c : mark ? 0x332e37 : speckle ? 0x66564b : base)
      const a = start + i, b = start + (i+1)%count
      if (start === 1) indices.push(0,b,a)
      else indices.push(a-count,b-count,b, a-count,b,a)
    }
  }
  const tip = positions.length/3
  vertex(.034,.4,0,.5,0xc89655)
  for (let i = 0; i < count; i++) indices.push(tip,tip-count+i,tip-count+(i+1)%count)
  const mesh = new THREE.BufferGeometry()
  mesh.setAttribute('position',new THREE.Float32BufferAttribute(positions,3))
  mesh.setAttribute('color',new THREE.Float32BufferAttribute(colors,3))
  mesh.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2))
  mesh.setIndex(indices)
  mesh.computeVertexNormals()
  return mesh
}
