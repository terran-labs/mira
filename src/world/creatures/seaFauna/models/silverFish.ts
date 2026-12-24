import * as THREE from 'three/webgpu'

export const SILVER_FISH_LENGTH = .14

// Fraction from nose, dorsal and ventral radii, beam. The trailing ring
// forks around the centreline without breaking the school shader's bend UV.
const stations = [
  [.06,.046,.035,.031],[.107,.07,.062,.041],[.143,.083,.075,.052],[.19,.092,.087,.057],
  [.28,.102,.097,.06],[.39,.134,.102,.058],[.52,.096,.087,.047],[.64,.108,.091,.036],
  [.746,.035,.026,.024],[.806,.027,.024,.013],[1,.139,.131,.004],
]
const rows = [[0,1,2,3,4,5,6,7,8,9,10],[0,2,4,5,7,9,10],[2,4,6,9,10]]
const ink = new THREE.Color(0x1b3549), silver = new THREE.Color(0xeafcff), sky = new THREE.Color(0x91cde4)

export function silverFishGeometry(level: 0|1|2) {
  const positions: number[] = [], colors: number[] = [], uv: number[] = [], indices: number[] = []
  const count = [12,8,4][level]
  const tint = new THREE.Color()
  function vertex(u: number,y: number,z: number,shade: THREE.Color) {
    positions.push((.5-u)*SILVER_FISH_LENGTH,y*SILVER_FISH_LENGTH,z*SILVER_FISH_LENGTH)
    shade.toArray(colors,colors.length)
    uv.push(u,(y+.131)/.27)
  }
  vertex(0,0,0,silver)
  for (const row of rows[level]) {
    const [u,up,down,width] = stations[row]
    const start = positions.length/3
    for (let k=0;k<count;k++) {
      const h = Math.cos(2*Math.PI*k/count), side = Math.sin(2*Math.PI*k/count)
      const fork = row === 10 ? .137*(1-Math.abs(h)) : 0
      const eye = row === 2 && Math.abs(h) < .1
      tint.lerpColors(silver,sky,Math.abs(h)).lerp(ink,THREE.MathUtils.smoothstep(h,.09,.78))
      vertex(u-fork,h*(h>0 ? up : down),side*width,eye ? ink : tint)
      const a = start+k, b = start+(k+1)%count
      if (start === 1) indices.push(0,a,b)
      else indices.push(a-count,a,b,a-count,b,b-count)
    }
  }
  const tip = positions.length/3
  vertex(.88,0,0,sky)
  for (let i=0;i<count;i++) indices.push(tip,tip-count+(i+1)%count,tip-count+i)
  const mesh = new THREE.BufferGeometry()
  mesh.setAttribute('position',new THREE.Float32BufferAttribute(positions,3))
  mesh.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2))
  mesh.setAttribute('color',new THREE.Float32BufferAttribute(colors,3))
  mesh.setIndex(indices)
  mesh.computeVertexNormals()
  return mesh
}
