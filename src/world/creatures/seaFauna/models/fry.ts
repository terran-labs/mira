import * as THREE from 'three/webgpu'

// The school material supplies the light. The far body is a closed octahedron.
export function fryGeometry(level: 0|1) {
  const points = [.015,0,0], indices: number[] = []
  const uv = [0,.5], colors = [.92,1,.81]
  const rings = level ? [[.42,.003,.0015]] : [[.29,.0034,.0017],[.73,.001,.0009],[.94,.0027,.0004]]
  for (const [u,h,w] of rings) {
    const start = points.length/3
    for (const i of [0,1,2,3]) {
      const y = Math.cos(i*Math.PI/2)
      points.push(.015-.03*u,h*y,w*Math.sin(i*Math.PI/2))
      colors.push(.84-.13*y,1,.85+.12*y)
      uv.push(u,.5+.5*y)
      const a = start+i, b = start+(i+1)%4
      if (start === 1) indices.push(0,a,b)
      else indices.push(a-4,a,b,a-4,b,b-4)
    }
  }
  const end = points.length/3
  points.push(-.015,0,0)
  colors.push(.78,1,.94)
  uv.push(1,.5)
  for (let i=0;i<4;i++) indices.push(end,end-4+(i+1)%4,end-4+i)
  const mesh = new THREE.BufferGeometry()
  mesh.setAttribute('position',new THREE.Float32BufferAttribute(points,3))
  mesh.setAttribute('color',new THREE.Float32BufferAttribute(colors,3))
  mesh.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2))
  mesh.setIndex(indices)
  mesh.computeVertexNormals()
  return mesh
}
