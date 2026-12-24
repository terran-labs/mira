import * as THREE from 'three/webgpu'
import type { Node } from 'three/webgpu'
import { Fn, cameraPosition, color, hash, mix, positionLocal, positionWorld, smoothstep, vec2, vec3 } from 'three/tsl'
import type { UfoViews } from './ufoStudiesViews'

// Sharing this color by viewing ray lets the opaque grid plane disappear into the sky.
const twilight = Fn(([ray]: [Node<'vec3'>]) => {
  const sunward = ray.dot(vec3(-0.48, 0, -0.88)).mul(0.5).add(0.5).toVar()
  const elevation = ray.y.abs().toVar()
  const air = smoothstep(0.015, 0.28, elevation).oneMinus()
  const limb = smoothstep(0, 0.042, elevation).oneMinus()
  const sideLight = mix(color(0x162743), color(0x293c60), sunward)
  const horizon = mix(color(0x446689), color(0xb28577), sunward.mul(sunward))
  return mix(color(0x090f20), sideLight, air).add(horizon.mul(limb).mul(0.57))
})

const starlight = Fn(([ray]: [Node<'vec3'>]) => {
  // Project onto an octahedron's upper half to avoid a longitude seam or polar bunching.
  const p = ray.xz.div(ray.x.abs().add(ray.y.abs()).add(ray.z.abs())).mul(112).toVar()
  const cell = p.floor().add(113)
  const seed = cell.x.add(cell.y.mul(227)).toVar()
  const strength = hash(seed).toVar()
  const center = vec2(hash(seed.add(51971)), hash(seed.add(103967))).mul(0.52).add(0.24)
  const delta = p.fract().sub(center)
  const aa = p.fwidth().length().mul(0.58).clamp(0.025, 0.18).toVar()
  const radius = mix(0.026, 0.09, strength).toVar()
  const point = smoothstep(radius.sub(aa).max(0), radius.add(aa), delta.length()).oneMinus()
  const coverage = radius.div(radius.add(aa)).pow(2)
  const visible = smoothstep(0.88, 1, strength).mul(smoothstep(0.035, 0.22, ray.y))
  return color(0xa9c6e6).mul(point).mul(coverage).mul(visible).mul(0.75)
})

/** The display stages share a sky and floor. The motion studies keep their own lighting. */
export function observatoryScenery() {
  const skyGeometry = new THREE.SphereGeometry(1, 32, 16)
  const skyMaterial = new THREE.MeshBasicNodeMaterial({ side: THREE.BackSide, depthWrite: false, fog: false })
  const skyRay = positionWorld.sub(cameraPosition).normalize()
  skyMaterial.colorNode = twilight(skyRay).add(starlight(skyRay))

  const floorGeometry = new THREE.CircleGeometry(1, 64).rotateX(-Math.PI / 2)
  const floorMaterial = new THREE.MeshBasicNodeMaterial({ fog: false })
  floorMaterial.colorNode = Fn(() => {
    const ray = positionWorld.sub(cameraPosition).normalize().toVar()
    const local = positionLocal.xz
    const p = local.mul(22).toVar()
    const grid = p.fract().sub(0.5).abs()
    const line = smoothstep(0.475, 0.497, grid.x.max(grid.y))
    const stable = smoothstep(0.08, 0.28, p.fwidth().length()).oneMinus()
    const near = smoothstep(0.12, 0.78, local.length()).oneMinus()
    const floor = mix(twilight(ray), color(0x131f30), near.mul(0.72))
    return floor.add(color(0x49647b).mul(line).mul(stable).mul(near).mul(0.38))
  })()

  function makeScene(views: UfoViews) {
    const base = views.makeScene()
    const originalSky = base.scene.children.find(child => child instanceof THREE.Mesh && child.geometry === views.sky.geometry)
    if (originalSky) base.scene.remove(originalSky)
    base.scene.remove(base.ground)
    base.ground.geometry.dispose()
    const dome = new THREE.Mesh(skyGeometry, skyMaterial)
    dome.frustumCulled = false
    dome.renderOrder = -10
    const floor = new THREE.Mesh(floorGeometry, floorMaterial)
    const rim = new THREE.DirectionalLight(0x92cbff, 2.5)
    rim.position.set(1.5, 0.75, -2)
    const bounce = new THREE.DirectionalLight(0xc2d7ff, 0.95)
    bounce.position.set(0.4, -1.1, 1.5)
    base.key.intensity = 2.7
    base.key.color.setHex(0xffdac2)
    base.scene.environmentIntensity = 1.05
    base.scene.add(dome, floor, rim, bounce)
    const fit = (radius: number) => {
      const safe = Number.isFinite(radius) && radius > 0 ? radius : 10
      base.fit(safe)
      base.key.position.set(-2.8, 1.3, 1.15)
      dome.scale.setScalar(safe * 240)
      floor.scale.setScalar(safe * 11)
      const fog = base.scene.fog as THREE.FogExp2
      fog.color.setHex(0x31465a)
      fog.density = 0.016 / safe
    }
    fit(10)
    return { scene: base.scene, floor, key: base.key, fit }
  }

  function dispose() {
    skyGeometry.dispose()
    skyMaterial.dispose()
    floorGeometry.dispose()
    floorMaterial.dispose()
  }

  return { makeScene, dispose }
}

export function hullAngle(classId: string, form?: string) {
  if (classId === 'triangle' && form === 'black-triangle') return { yaw: 1.4, pitch: -1.02 }
  if (classId === 'triangle') return { yaw: 0.65, pitch: -0.55 }
  if (classId === 'cigar' || classId === 'capsule') return { yaw: -0.43, pitch: 0.09 }
  return { yaw: -0.57, pitch: 0.15 }
}
