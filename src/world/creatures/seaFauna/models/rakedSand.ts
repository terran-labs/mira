import * as THREE from 'three/webgpu'
import { modelWorldMatrix, positionLocal, uv, vec4 } from 'three/tsl'
import { applyCurve } from '../../../curve'
import type { TerrainMaterial } from '../../../terrain/material'
import { paletteFor } from '../../../terrain/palettes'
import { BED_ROUGHNESS } from '../../../terrain/vegBlend'

/** Opaque like the floor itself. It writes depth before refraction from
 * either side of the water and receives the same moving sun on mobile. */
export function circleMaterial(look?: TerrainMaterial) {
  const material = new THREE.MeshStandardNodeMaterial({ roughness: BED_ROUGHNESS, vertexColors: !look })
  material.name = 'Puffer sand'
  if (look) {
    // positionLocal includes the circle's tilt and the shift across a world seam.
    const at = modelWorldMatrix.mul(vec4(positionLocal, 1)).xyz
    const bed = look.groundBedColour(at).toVarying('vRakedBed')
    material.colorNode = bed.mul(uv().x)
  }
  applyCurve(material)
  return material
}

/** One continuous skin of sand. The line the fish swims is a furrow, with
 * the sand its fins pushed out rising either side. The undisturbed ground
 * cuts through the last row to soften the edge. */
export function rakedSand(spokes: number, hub: number, rim: number, phase: number, level: number, look: number) {
  const positions: number[] = [], colours: number[] = [], indices: number[] = [], relief: number[] = []
  const shade = new THREE.Color(0xb4a27d), high = new THREE.Color(0xefe5c8)
  // The lab has no terrain material. Only there use the submerged strand's mean.
  const pal = paletteFor(look)
  const bed = new THREE.Color(pal.groundDark).lerp(new THREE.Color(pal.groundLight),.5)
    .lerp(new THREE.Color(pal.shore),.9)
  const paint = new THREE.Color()
  const tau = Math.PI * 2
  const step = [8,6,4][level], rings = [9,6,3][level]
  function grain(x: number, z: number, h: number, light: number, fade = 0) {
    positions.push(x,h,z)
    paint.lerpColors(shade,high,light).lerp(bed,fade)
    colours.push(paint.r,paint.g,paint.b)
    relief.push(1 + (light-.76)*.46*(1-fade), fade)
  }
  // Join rings with different sample counts, including a single point
  // at the centre. Only the last rows need a full pair of crests per ray.
  let prev = 0, count = 1
  function join(start: number, n: number) {
    let a = 0, b = 0
    while (b < n || a < count) {
      const inner = prev+a%count, outer = start+b%n
      if ((a+1)*n < (b+1)*count) {
        indices.push(inner,prev+(++a)%count,outer)
      } else {
        indices.push(inner,start+(++b)%n,outer)
        if (count === 1 && b === n) break
      }
    }
    prev = start
    count = n
  }
  function ripple(x: number, z: number) {
    const twist = Math.sin(34*z+phase)+.75*Math.sin(53*x+28*z)
    return .6*Math.cos(127*x+twist*2)+.4*Math.sin(105*z+twist*.9-4*x)
  }
  grain(0,0,.008,.6)
  for (let i = 1; i <= rings; i++) {
    const n = Math.min(i*8,spokes*2), start = positions.length/3
    const r = hub*1.18*i/rings
    for (let k = 0; k < n; k++) {
      const a = tau*k/n, x = r*Math.cos(a), z = r*Math.sin(a), fold = ripple(x,z)
      grain(x,z,.008+.0045*fold,.59+.16*fold)
    }
    join(start,n)
  }
  const radii = [[.28,.36,.49,.62,.78,.85,.91,.96,1],[.31,.53,.78,.91,1],[.38,.77,.905,1]][level]
  const profile = [[0,.54,1,.17,.025,.17,1,.54],[0,.85,.58,.03,.58,.85],[0,.86,.04,.86]][level]
  const n = spokes*step
  for (const t of radii) {
    const start = positions.length/3
    const fade = THREE.MathUtils.smoothstep(t,.8,1)
    for (let j = 0; j < n; j++) {
      // Draw both crests closer to their own furrow than to the next.
      const k = j%step, ray = j/step - .062*Math.sin(tau*k/step)
      const a = tau*ray/spokes
      const uneven = Math.sin(7*a+phase)+.55*Math.cos(13*a+phase*3)
      const turn = a + .008*Math.sin(t*9+3*a+phase)+.003*Math.cos(17*a-5*t)
      const r = rim*t*(1+.02*uneven*t*t)
      const x = r*Math.cos(turn), z = r*Math.sin(turn)
      const grit = ripple(x,z)
      const bank = profile[k]*Math.min(1,(t-.24)*5)
      const lift = bank*(.027+.004*uneven+.002*Math.cos(22*a+3*t))
      const h = (.005 + lift + .0016*grit)*(1-fade) - .0035*fade*fade
      grain(x,z,h,.39+.49*bank+.06*grit,fade)
    }
    join(start,n)
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position',new THREE.Float32BufferAttribute(positions,3))
  g.setAttribute('color',new THREE.Float32BufferAttribute(colours,3))
  g.setAttribute('uv',new THREE.Float32BufferAttribute(relief,2))
  g.setIndex(indices)
  g.computeVertexNormals()
  const normal = new THREE.Vector3(), up = new THREE.Vector3(0,1,0)
  const normals = g.attributes.normal
  for (let i = 0; i < normals.count; i++) {
    // Ease out the slope as well as the shadow in each furrow.
    normal.fromBufferAttribute(normals, i).lerp(up, relief[2*i+1]).normalize()
    normals.setXYZ(i, normal.x, normal.y, normal.z)
  }
  return g
}
