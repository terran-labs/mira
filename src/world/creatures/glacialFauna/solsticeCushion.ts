import * as T from 'three/webgpu'
import { CUSHION_TOP } from '../../npcContact'

/** Closed rings with one vertex at each pole. The lower and upper halves
 * share their seam at the gold welt. All the dye lives in vertex colours. */
export function solsticeCushion() {
  const positions: number[] = [], colours: number[] = [], triangles: number[] = []
  const dye = new T.Color()
  const red = 0xbd3734, wine = 0x832635, cream = 0xffe5b0, gold = 0xf3ae48, pine = 0x226966
  function vertex(x: number, y: number, z: number, colour: number, light = 1) {
    positions.push(x, y, z)
    dye.setHex(colour).multiplyScalar(light).toArray(colours, colours.length)
  }
  function shell(n: number, rows: number, stitch: (i: number, j: number, a: number) => void) {
    let prev = 0
    for (let j = 0; j <= rows; j++) {
      const start = positions.length / 3
      for (let i = 0; i < (j && j !== rows ? n : 1); i++) stitch(i, j, 2 * Math.PI * i / n)
      if (j) for (let i = 0; i < n; i++) {
        const next = (i + 1) % n
        if (j === 1) triangles.push(prev, start + i, start + next)
        else if (j === rows) triangles.push(prev + i, start, prev + next)
        else triangles.push(prev + i, start + i, start + next, prev + i, start + next, prev + next)
      }
      prev = start
    }
  }
  const profile = [
    [0, 0], [.45, .006], [.6, .032], [.67, .084], [.694, .134],
    [.685, .176], [.704, .19], [.707, .207], [.685, .218],
    [.68, .245], [.658, .286], [.624, .32], [.59, .345], [.555, .36],
    [.512, .373], [.47, .38], [.42, .382], [.37, .38], [.32, .374],
    [.267, .37], [.21, .365], [.15, .36], [.09, .356], [0, CUSHION_TOP],
  ]
  shell(72, profile.length - 1, (i, j, a) => {
    const [r, h] = profile[j]
    const tuft = Math.exp(-90 * (r - .37) ** 2) * (.5 + .5 * Math.cos(8 * a)) ** 5
    const loft = j > 10 ? .061 * tuft : 0
    const radius = r * (1 + .014 * Math.cos(8 * a) + .004 * Math.sin(23 * a + h * 20))
    const pattern = Math.abs(i % 6 - 3) + Math.abs(j - 11)
    const colour = j === 6 || j === 7 || j === 14 ? gold : j < 5 ? wine :
      j === 15 || pattern === 2 ? cream : pattern < 2 ? pine : red
    vertex(radius * Math.cos(a), h - loft, radius * Math.sin(a), colour,
      (1 - 5 * loft) * (.96 + .04 * Math.cos(Math.PI * (i + j))))
  })
  for (let k = 0; k < 8; k++) {
    const theta = (k + .5) * Math.PI / 4
    const x = Math.cos(theta), z = Math.sin(theta)
    shell(8, 6, (i, j, a) => {
      const width = [0, .048, .04, .021, .034, .03, 0][j]
      const r = .75 - .062 * (j / 6) ** 3
      vertex(r * x + width * Math.cos(a), .034 + .031 * j, r * z + width * Math.sin(a),
        j >= 3 ? gold : i % 2 ? cream : red)
    })
  }
  const geometry = new T.BufferGeometry()
  geometry.setIndex(triangles)
  geometry.setAttribute('position', new T.Float32BufferAttribute(positions, 3))
  geometry.setAttribute('color', new T.Float32BufferAttribute(colours, 3))
  geometry.computeVertexNormals()
  const material = new T.MeshStandardMaterial({ vertexColors: true, roughness: 1 })
  const mesh = new T.Mesh(geometry, material)
  mesh.name = 'Solstice cushion'
  mesh.castShadow = mesh.receiveShadow = true
  return { mesh, dispose() { geometry.dispose(); material.dispose() } }
}
