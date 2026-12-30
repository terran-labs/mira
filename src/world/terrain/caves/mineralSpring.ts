import * as THREE from 'three/webgpu'
import { abs, attribute, cameraPosition, float, mix, normalView, positionViewDirection, positionWorld, pow, refract, sin, smoothstep, time, uniform, vec3 } from 'three/tsl'
import { caveSurfaceMinimumAt } from '../../sky/terminatorNodes'
import { lampsAsPainted } from '../../../vehicles/effects/lampDarkGround'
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
    const tea = springFlow[2] === -1.5
    if (tea) surface.depth = poolDepthSampler(springPositions, springFlow)
    if (volume.rock.springFloor) surface.floor = volume.rock.springFloor
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.BufferAttribute(springPositions, 3))
    geo.setAttribute('springFlow', new THREE.BufferAttribute(springFlow, 4))
    geo.setAttribute('normal', new THREE.BufferAttribute(springNormals, 3))
    geo.setIndex(new THREE.BufferAttribute(springIndices, 1))
    const mesh = new THREE.Mesh(geo, springMaterial())
    mesh.name = 'cavern-spring'
    // Average only the wet face above the water. The worker already picked
    // these vertices, so there is no search through the chamber each frame.
    const { springWet, positions, fill, glow } = volume.rock
    let count = 0, bounce = 0, emission = 0
    if (springWet) for (let i = 0; i < springWet.length; i += 3) {
      const k = springWet[i]
      if (positions[3*k + 1] < c.mineralPool!.surface + 0.5) continue
      bounce += fill[k] * springWet[i+1]
      emission += Math.max(0, -glow[k])
      count++
    }
    mesh.userData.reflection = {
      wall: new THREE.Vector3(), bank: new THREE.Vector3(), tea,
      fill: bounce / Math.max(1, count), glow: emission / Math.max(1, count),
    }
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

/** Both ends of the reflection blend must reach the rock's minimum (#1555).
 * A luminance fade let dim light pull the water below it, especially in the shallows. */
export function springPoolLight(lit: THREE.Node<'vec3'>, minimum: THREE.Node<'vec3'>,
  scene: THREE.Node<'vec3'>, reflection: THREE.Node<'float'>) {
  return mix(lit.max(minimum), scene.add(minimum), reflection)
}

function createSpringMaterial(): THREE.MeshStandardNodeMaterial {
  const mat = new THREE.MeshStandardNodeMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide })
  mat.name = 'cavern-spring'
  mat.forceSinglePass = true
  const f = attribute('springFlow', 'vec4').toConst('flow')
  const radius = f.xy.length().toConst('dist')
  // The wall spring shares this pipeline. Negative modes mark its pool
  // (-1, or -1.5 for the Mire's tea water) and film (-2 minus height).
  // A pool carries signed depth in metres instead of opacity.
  const wall = f.z.negate().clamp(0, 1).toConst('wall')
  const height = abs(f.z.add(0.5)).sub(0.5).toConst('lift')
  const fall = height.sub(wall.mul(0.5)).mul(wall.add(1)).clamp(0, 1).toConst('fall')
  const pool = wall.mul(fall.oneMinus()).toConst('pool')
  const tea = f.z.negate().sub(1).mul(2).clamp(0, 1).mul(pool).toConst('tea')
  const depth = f.w.max(0).toConst('metres')
  const deep = depth.div(depth.add(0.18)).mul(pool).toConst('deep')
  const film = wall.mul(fall).toConst('film')
  const swell = sin(f.x.mul(7).add(time).add(sin(f.y.mul(5).sub(time)))).toConst('swell')
  const cross = sin(f.y.mul(13).add(f.x.mul(4)).sub(time.mul(1.7)).add(swell)).toConst('chop')
  const rings = sin(radius.mul(12).sub(time.mul(4)).add(swell.mul(0.13))).mul(smoothstep(0.25, 4.8, radius).oneMinus()).toConst('rings')
  const ripples = mix(sin(radius.mul(18).sub(time.mul(5)).add(sin(f.x.mul(3).add(f.y.mul(2))))), rings, wall).toConst('waves')
  const spray = float(1).sub(smoothstep(0.1, 2.1, radius.add(swell.mul(0.25)))).mul(ripples.mul(0.13).add(0.5)).toConst('spray')
  const streak = sin(f.x.mul(47).add(f.y.mul(31)).add(height.mul(3)).add(time.mul(17))).toConst('streak')
  const threads = sin(height.mul(7).add(f.y.mul(19)).add(time.mul(26))).toConst('lines')
  const foam = mix(spray, streak.mul(0.23).add(threads.mul(0.16)).add(0.61), fall).mul(wall.oneMinus()).toConst('foam')
  const facing = abs(normalView.dot(positionViewDirection)).clamp(0, 1).toConst('face')
  const fresnel = pow(float(1).sub(facing), 4).toConst('glaze')
  const slope = vec3(swell.add(ripples), cross.add(ripples), 0).mul(float(0.028).add(spray.mul(0.11))).mul(tea.mul(-0.74).add(1)).toConst('slope')
  mat.normalNode = normalView.add(slope).normalize()
  // Refract into a shallow bed of mineral silt. Project onto a plane at
  // the basin's maximum depth so this needs no screen copy on a phone.
  const sight = positionWorld.sub(cameraPosition).normalize()
  const ray = refract(sight, vec3(slope.x, 1, slope.y).normalize(), float(1 / 1.333)).toConst('ray')
  const bed = f.xy.add(ray.xz.mul(float(0.85).div(ray.y.negate().max(0.45)))).toConst('bed')
  const lattice = sin(bed.x.mul(5).add(swell)).add(sin(bed.y.mul(8).add(cross))).mul(0.5)
  const caustic = pow(abs(lattice), 7).mul(float(1).sub(fall)).toConst('fleck')
  const mineral = vec3(0.01, 0.035, 0.036).mul(caustic.mul(0.8).add(0.78)).toConst('silt')
  const silt = mix(mix(mineral, vec3(0.54, 0.68, 0.7), foam), mineral.mul(0.38), deep)
  // Pale rock reflected in the steep ripples under the falling water.
  const glint = pow(fresnel.add(slope.x).clamp(0, 1), 3)
  const reflected = vec3(0.12, 0.18, 0.22).mul(glint.mul(0.48).add(caustic.mul(0.09)).add(spray.mul(0.32)).add(foam.mul(0.24)))
  const edge = smoothstep(0, 0.05, f.w).toConst('edge')
  const shore = edge.mul(pool).toConst('shore')
  // A broken warm reflection below the lip, visible at grazing angles.
  const across = abs(f.y.add(cross.mul(0.27)).add(rings.mul(0.32)))
  const mirror = smoothstep(0.1, 2.3, across).oneMinus()
    .mul(smoothstep(-9, -1, f.x)).mul(fresnel).mul(rings.mul(0.26).add(swell.mul(0.08)).add(0.43))
  const shine = mirror.mul(shore)
  const seep = smoothstep(0.2, 4.2, radius).oneMinus()
  const pigment = mix(silt, vec3(0.014, 0.005, 0.0018), tea)
    .add(springLight.mul(deep).mul(rings.mul(0.085).add(0.41)).mul(mix(float(1), seep.mul(0.31), tea)))
  const calcite = vec3(0.79, 0.63, 0.41)
  // A lamp on water has a sharp specular glint but little diffuse return.
  // The dark-ground boost would undo the absorption on spotlight tiers.
  lampsAsPainted(mat)
  const tint = smoothstep(0.022, 0.07, depth).toConst('tint')
  const immersed = pool.sub(tea).mul(tint).toConst('immersed')
  const scatter = immersed.mul(0.38).oneMinus()
  mat.colorNode = pigment.mul(scatter)
  const highlights = reflected.mul(wall.oneMinus())
    .add(mix(calcite, vec3(0.045, 0.19, 0.1), tea).mul(shine)).toConst('highlights')
  mat.emissiveNode = highlights
  const black = new THREE.Vector3()
  const hall = uniform(black).onObjectUpdate(({ object }) => object?.userData.reflection?.wall ?? black)
  const bank = uniform(black.clone()).onObjectUpdate(({ object }) => object?.userData.reflection?.bank ?? black)
  // Low rays meet sand, higher rays meet the wall. Average both ripple
  // directions across the broad reflection so the chop cannot draw bars.
  const rise = facing.add(mix(slope.x, slope.y, 0.35))
  const scene = mix(bank, hall, smoothstep(0.12, 0.36, rise))
  const lighting = mat.setupLighting
  mat.setupLighting = function (builder) {
    // Three adds emission to the lit surface. Keep the pool highlights
    // separate until after the reflected hall and minimum light are mixed.
    const lit = (lighting.call(this, builder) as THREE.Node<'vec3'>).sub(highlights)
    const minimum = caveSurfaceMinimumAt(positionWorld).mul(fall.oneMinus()).toConst('dim')
    return springPoolLight(lit, minimum, scene, fresnel.mul(shore)).add(highlights)
  }
  mat.roughnessNode = foam.mul(0.28).add(ripples.mul(0.035)).add(0.11).sub(tea.mul(0.04))
  const opacity = mix(fresnel.mul(0.48).add(0.33).add(spray), foam.mul(0.52), fall).mul(f.w)
  // Only the viewing angle changes the wall film opacity (#1561).
  const sheet = fresnel.mul(0.18).add(0.10).mul(f.w)
  // The lamp travels through the water twice on its way back from
  // the bed. Tea water closes over the bed beyond the clear shallows.
  const through = float(0.58).sub(deep.mul(0.62)).mul(immersed.mul(2 / 3).oneMinus())
  const absorption = mix(through.oneMinus(), tint.mul(0.58).add(0.42), tea)
  mat.opacityNode = mix(mix(opacity, sheet, film), edge.mul(absorption), pool)
  applyCurve(mat)
  return mat
}
