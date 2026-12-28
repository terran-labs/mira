import * as THREE from 'three/webgpu'
import { abs, attribute, cameraPosition, float, mix, normalView, positionViewDirection, positionWorld, pow, refract, sin, smoothstep, time, vec3 } from 'three/tsl'
import { applyCurve } from '../../curve'
import { rng } from '../noise'
import type { CavernPlacement } from './cavernShape'
import type { CavernVolume } from './cavernVolume'
import { poolDepthSampler, springSurface } from './springBed'
import { springLight } from './rockMaterial'

let shared: THREE.MeshStandardNodeMaterial | null = null
/** One material for every spring, so its shader is built once and can be prepared before a pool is near (#1130). */
export const springMaterial = () => shared ??= createSpringMaterial()

/** One unseen triangle with a spring's material and attributes: what is drawn to prepare its shader. */
export function springStandIn(): THREE.Mesh {
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 0, 1], 3))
  geo.setAttribute('springFlow', new THREE.Float32BufferAttribute(new Float32Array(12), 4))
  geo.setAttribute('normal', new THREE.Float32BufferAttribute([0, 1, 0, 0, 1, 0, 0, 1, 0], 3))
  geo.setIndex([0, 1, 2])
  const mesh = new THREE.Mesh(geo, springMaterial())
  mesh.name = 'cavern-spring-warm'
  mesh.visible = false
  mesh.frustumCulled = false
  return mesh
}

/** Wet and dry patches each include contact darkening. Keep the stronger
 * gain once, including when the worker replaces the provisional hall. */
export function wetSpring(geometry: THREE.BufferGeometry, wet: Float32Array) {
  const data = geometry.getAttribute('cavernData'), fill = geometry.getAttribute('caveFill')
  if (!data || !fill) return (sand: Float32Array) => sand
  for (let k = 0; k < wet.length; k += 3) {
    const i = wet[k], gain = wet[k+1]
    data.setXY(i, -wet[k+2], data.getY(i) * gain)
    fill.setX(i, fill.getX(i) * gain)
  }
  data.needsUpdate = fill.needsUpdate = true
  return (sand: Float32Array) => {
    const dry = sand.slice()
    let k = 0
    for (let j = 0; j < dry.length; j += 2) {
      while (k < wet.length && wet[k] < dry[j]) k += 3
      if (wet[k] === dry[j]) dry[j+1] = Math.min(1, dry[j+1] / wet[k+1])
    }
    return dry
  }
}

// One transparent surface for the basin, falling ribbons and fine spray.
// Coordinates stay local to the cave so ripples survive world wrapping.
export function mineralSpring(c: CavernPlacement, volume: CavernVolume) {
  const { springPositions, springFlow, springNormals, springIndices } = volume.rock
  if (springPositions && springFlow && springNormals && springIndices) {
    const surface = springSurface(c)
    if (springFlow[2] === -1.5) surface.depth = poolDepthSampler(springPositions, springFlow)
    if (volume.rock.springFloor) surface.floor = volume.rock.springFloor
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.BufferAttribute(springPositions, 3))
    geo.setAttribute('springFlow', new THREE.BufferAttribute(springFlow, 4))
    geo.setAttribute('normal', new THREE.BufferAttribute(springNormals, 3))
    geo.setIndex(new THREE.BufferAttribute(springIndices, 1))
    const mesh = new THREE.Mesh(geo, springMaterial())
    mesh.name = 'cavern-spring'
    mesh.visible = false
    return mesh
  }
  const p = c.mineralPool!
  const x = p.x - c.centreX, z = p.z - c.centreZ
  const fx = p.fallX - c.centreX, fz = p.fallZ - c.centreZ
  const rand = rng(c.seed ^ 1383)
  const xyz: number[] = [], flow: number[] = [], index: number[] = []
  function vertex(px: number, y: number, pz: number, mode: number, alpha: number) {
    xyz.push(px, y, pz)
    flow.push(px - fx, pz - fz, mode, alpha)
    return xyz.length / 3 - 1
  }
  vertex(x, p.surface, z, 0, 1)
  const sides = 56
  for (let i = 0; i < sides; ++i) {
    const a = i * 2 * Math.PI / sides
    vertex(x + p.radius * Math.cos(a), p.surface, z + p.radius * Math.sin(a), 0, 1)
    index.push(0, 1 + (i + 1) % sides, 1 + i)
  }

  // Anchor in the actual underside. Never start the curtain in thin air.
  const rock = volume.rock
  let top = Infinity
  for (let i = 0; i < rock.positions.length; i += 3) {
    const y = rock.positions[i + 1]
    if (rock.normals[i + 1] > -0.35 || y < p.surface + 3) continue
    if ((rock.positions[i] - fx) ** 2 + (rock.positions[i + 2] - fz) ** 2 < 4) top = Math.min(top, y)
  }
  if (Number.isFinite(top)) {
    for (let i = 0; i < 42; i++) {
      const lateral = (rand() - 0.5) * 3.3
      const depth = (rand() - 0.5) * 0.65
      const width = i < 13 ? 0.06 + rand() * 0.17 : 0.008 + rand() * 0.017
      const a = rand() * Math.PI
      for (let row = 0; row <= 9; row++) {
        const f = row / 9
        const y = p.surface + (1 - f) * (top + 3 - p.surface)
        const cx = fx + c.dirX * lateral - c.dirZ * depth + 0.09 * Math.sin(f * 4 + a)
        const cz = fz + c.dirZ * lateral + c.dirX * depth + 0.1 * Math.cos(f * 5 + a)
        for (const sign of [-1, 1]) {
          const w = width * sign * (0.56 + f * f * 0.92)
          vertex(cx + w * Math.cos(a), y, cz + w * Math.sin(a), 1 + y - p.surface, 0.6)
        }
        const k = xyz.length / 3 - 2
        if (row) index.push(k - 2, k - 1, k, k, k - 1, k + 1)
      }
    }
    for (let i = 0; i < 90; ++i) {
      const a = rand() * Math.PI * 2, r = rand() * 1.9
      const cx = fx + Math.sin(a) * r, cz = fz + Math.cos(a) * r
      const w = 0.07 + rand() * 0.35
      const k = vertex(cx - w, p.surface, cz, 1, 0.35)
      vertex(cx + w, p.surface, cz, 1, 0.26)
      vertex(cx, p.surface + rand() * 0.9, cz + w, 1, 0)
      index.push(k, k + 1, k + 2)
    }
  }
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.Float32BufferAttribute(xyz, 3))
  geo.setAttribute('springFlow', new THREE.Float32BufferAttribute(flow, 4))
  geo.setIndex(index)
  geo.computeVertexNormals()
  const mesh = new THREE.Mesh(geo, springMaterial())
  mesh.name = 'cavern-spring'
  mesh.visible = false
  return mesh
}

function createSpringMaterial(): THREE.MeshStandardNodeMaterial {
  const mat = new THREE.MeshStandardNodeMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide })
  mat.name = 'cavern-spring'
  mat.forceSinglePass = true
  const f = attribute('springFlow', 'vec4')
  const radius = f.xy.length()
  // The wall spring shares this pipeline. Negative modes mark its pool
  // (-1, or -1.5 for the Mire's tea water) and film (-2 minus height).
  // A pool carries signed depth in metres instead of opacity.
  const wall = f.z.negate().clamp(0, 1)
  const height = mix(f.z, f.z.negate().sub(1), wall)
  const fall = height.sub(wall.mul(0.5)).mul(wall.add(1)).clamp(0, 1)
  const pool = wall.mul(fall.oneMinus())
  const tea = f.z.lessThan(-1.25).select(pool, float(0))
  const depth = f.w.max(0)
  // The water closes over the sand before there is enough depth to tint it.
  const tint = smoothstep(0.022, 0.07, depth)
  const deep = depth.div(depth.add(0.18)).mul(pool).mul(tint)
  const film = wall.mul(fall)
  const swell = sin(f.x.mul(7).add(time).add(sin(f.y.mul(5).sub(time))))
  const cross = sin(f.y.mul(13).add(f.x.mul(4)).sub(time.mul(1.7)).add(swell))
  const rings = sin(radius.mul(12).sub(time.mul(4)).add(swell.mul(0.13))).mul(smoothstep(0.25, 4.8, radius).oneMinus())
  const ripples = mix(sin(radius.mul(18).sub(time.mul(5)).add(sin(f.x.mul(3).add(f.y.mul(2))))), rings, pool)
  const spray = float(1).sub(smoothstep(0.1, 2.1, radius.add(swell.mul(0.25)))).mul(ripples.mul(0.13).add(0.5))
  const streak = sin(f.x.mul(47).add(f.y.mul(31)).add(height.mul(3)).add(time.mul(17)))
  const threads = sin(height.mul(7).add(f.y.mul(19)).add(time.mul(26)))
  const foam = mix(spray, streak.mul(0.23).add(threads.mul(0.16)).add(0.61), fall).mul(wall.oneMinus())
  const facing = abs(normalView.dot(positionViewDirection)).clamp(0, 1)
  const fresnel = pow(float(1).sub(facing), 4)
  const slope = vec3(swell.add(ripples), cross.add(ripples), 0).mul(float(0.028).add(spray.mul(0.11))).mul(tea.mul(-0.74).add(1))
  mat.normalNode = normalView.add(slope).normalize()
  // Refract into a shallow bed of mineral silt. Project onto a plane at
  // the basin's maximum depth so this needs no screen copy on a phone.
  const sight = positionWorld.sub(cameraPosition).normalize()
  const ray = refract(sight, vec3(slope.x, 1, slope.y).normalize(), float(1 / 1.333))
  const bed = f.xy.add(ray.xz.mul(float(0.85).div(ray.y.negate().max(0.45))))
  const lattice = sin(bed.x.mul(5).add(swell)).add(sin(bed.y.mul(8).add(cross))).mul(0.5)
  const caustic = pow(abs(lattice), 7).mul(float(1).sub(fall))
  const mineral = vec3(0.01, 0.035, 0.036).mul(caustic.mul(0.8).add(0.78))
  const silt = mix(mix(mineral, vec3(0.54, 0.68, 0.7), foam), mineral.mul(0.38), deep)
  // Pale rock reflected in the steep ripples under the falling water.
  const glint = pow(fresnel.add(slope.x).clamp(0, 1), 3)
  const reflected = vec3(0.12, 0.18, 0.22).mul(glint.mul(0.48).add(caustic.mul(0.09)).add(spray.mul(0.32)).add(foam.mul(0.24)))
  const edge = smoothstep(0.004, 0.03, f.w)
  const shore = edge.mul(pool)
  // A broken warm reflection below the lip, visible at grazing angles.
  // Only the flutes get travelling glints. No pale foam on the stone.
  const across = abs(f.y.add(cross.mul(0.27)).add(rings.mul(0.32)))
  const mirror = smoothstep(0.1, 2.3, across).oneMinus()
    .mul(smoothstep(-9, -1, f.x)).mul(fresnel).mul(rings.mul(0.26).add(swell.mul(0.08)).add(0.43))
  const glints = smoothstep(0.58, 1, threads.mul(0.77).add(streak.mul(0.23)))
  const shine = mirror.mul(shore).add(film.mul(glints).mul(0.22))
  const seep = smoothstep(0.2, 4.2, radius).oneMinus()
  // Echo the fluted wall on the far half. The daylight reflection receives
  // the scene light, leaving the narrow lamp reflection below it at night.
  const fan = smoothstep(0.3, 3.8, across.add(swell.mul(0.32))).oneMinus()
    .mul(smoothstep(-7, -1, f.x)).mul(fresnel).mul(shore)
  const bank = mix(vec3(0.48, 0.23, 0.09), vec3(0.16, 0.33, 0.18), tea)
  const bedColour = mix(silt, vec3(0.014, 0.005, 0.0018), tea)
  mat.colorNode = mix(bedColour, vec3(0.028), pool.mul(tint.oneMinus()))
    .add(bank.mul(fan).mul(rings.mul(0.32).add(cross.mul(0.14)).add(0.62)))
    .add(springLight.mul(deep).mul(rings.mul(0.085).add(0.41)).mul(mix(float(1), seep.mul(0.31), tea)))
  mat.emissiveNode = reflected.mul(wall.oneMinus())
    .add(mix(vec3(0.79, 0.63, 0.41), vec3(0.045, 0.19, 0.1), tea).mul(shine))
  mat.roughnessNode = foam.mul(0.28).add(ripples.mul(0.035)).add(0.11).sub(tea.mul(0.04))
  const opacity = mix(fresnel.mul(0.48).add(0.33).add(spray), foam.mul(0.52), fall).mul(f.w)
  const sheet = glints.mul(0.26).add(0.13).mul(f.w)
  // The Mire reflects dark water past the clear shallows.
  const absorption = mix(float(0.42).add(deep.mul(0.62)), tint.mul(0.58).add(0.42), tea)
  mat.opacityNode = mix(mix(opacity, sheet, film), edge.mul(absorption), pool)
  applyCurve(mat)
  return mat
}
