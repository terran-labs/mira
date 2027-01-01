import * as THREE from 'three/webgpu'
import { normalView } from 'three/tsl'
import { outdoorMinimum } from '../../terrain/alpineCliffs/surface'
import { SEA_ICE } from '../../terrain/palettes'
import { GROUND_SHADE_ORDER } from '../groundShade'
import { scenery, smooth } from '../worldFauna/sculpt'

/** A seal polishes the snow from its inland stop to the lip of the lead.
 * Keep the snow visible through the edges, even where the lighting changes. */
export function sealTrailGeometry(tint: THREE.ColorRepresentation) {
  const points: number[] = [], colors: number[] = [], indices: number[] = []
  const ice = new THREE.Color(tint)
  const start = -5.4, end = 4
  const drift = (x: number) => .12 * Math.sin(1.15*x) + .045 * Math.sin(2.7*x + .4)
  const width = (x: number) => .46 * (1 + .12 * Math.cos(2.5*x) + .05 * Math.sin(4.6*x))
  function strip(steps: number, spans: number, sample: (t: number, side: number) => number[]) {
    for (let i = 0; i <= steps; i++) for (let j = 0; j <= spans; j++) {
      const [x, z, wear] = sample(i / steps, 2*j / spans - 1)
      const fade = smooth(Math.min(x - start, end - x), 0, 1)
      const n = points.length / 3, prev = n - spans - 1
      points.push(x, .006, z)
      colors.push(ice.r, ice.g, ice.b, wear * fade)
      if (i && j) indices.push(prev - 1, prev, n, prev - 1, n, n - 1)
    }
  }

  strip(36, 6, (t, side) => {
    const x = start + t * (end - start)
    const wear = .54 + .065*Math.cos(x*4 + side) + .05*Math.sin(x*7 - side*3)
    return [x, drift(x) + side * width(x), wear * (1 - side*side)**2]
  })
  // The fore flippers sweep back and out as the body hitches forward.
  for (const at of [-4.12, -1.86, .56, 2.91]) for (const sign of [-1, 1]) {
    strip(6, 2, (t, side) => {
      const x = at + sign*.08 + (t - .5) * (.56 + .05*Math.sin(at + sign))
      const reach = .36 + .33*(1 - t) + .11*Math.sin(t*Math.PI)
      const z = drift(x) + sign * (reach + .14 * width(x)) + side*.098
      return [x, z, .47 * (1 - side*side) * Math.sin(t*Math.PI)**2]
    })
  }
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(points, 3))
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 4))
  geometry.setIndex(indices)
  geometry.computeVertexNormals()
  return geometry
}

export function sealTrail(mobile: boolean) {
  const geometry = sealTrailGeometry(SEA_ICE.scour)
  const material = scenery(new THREE.MeshStandardNodeMaterial({
    name: 'Scoured ice', vertexColors: true, transparent: true, depthWrite: false,
    roughness: .83, polygonOffset: true, polygonOffsetFactor: -1,
  }), mobile)
  // Transparent snow skips the automatic night floor. Match the ice under it.
  material.emissiveNode = outdoorMinimum(normalView).floor
  const mesh = new THREE.Mesh(geometry, material)
  mesh.receiveShadow = !mobile
  mesh.name = 'Seal trail'
  mesh.visible = false
  // Below the animal's contact shade, and before water from either side.
  mesh.renderOrder = GROUND_SHADE_ORDER - 1
  return mesh
}
