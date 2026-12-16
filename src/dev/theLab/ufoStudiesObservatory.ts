import * as THREE from 'three/webgpu'
import { color, mix, positionLocal, smoothstep, vec3 } from 'three/tsl'
import type { UfoViews } from './ufoStudiesViews'

/** The display stages share a sky and floor. The motion studies keep their own lighting. */
export function observatoryScenery() {
  const skyGeometry = new THREE.SphereGeometry(1, 32, 16)
  const skyMaterial = new THREE.MeshBasicNodeMaterial({ side: THREE.BackSide, depthWrite: false, fog: false })
  const direction = positionLocal.normalize()
  const horizon = direction.y.abs().mul(13).negate().exp()
  const afterglow = smoothstep(-0.45, 1, direction.dot(vec3(-0.79, 0, 0.61)))
  const blue = smoothstep(-0.7, 0.92, direction.dot(vec3(0.58, 0.16, -0.8)))
  const sky = mix(color(0x0d1623), color(0x27455e), blue)
  skyMaterial.colorNode = mix(sky, mix(color(0x35485d), color(0x986957), afterglow), horizon.mul(0.82))

  const floorGeometry = new THREE.CircleGeometry(1, 64).rotateX(-Math.PI / 2)
  const floorMaterial = new THREE.MeshBasicNodeMaterial({ fog: false })
  const local = positionLocal.xz
  const grid = local.mul(22).fract().sub(0.5).abs()
  const line = smoothstep(0.464, 0.495, grid.x.max(grid.y))
  const gridFade = smoothstep(0.18, 0.7, local.length()).oneMinus()
  floorMaterial.colorNode = mix(color(0x243747), color(0x0f1926), smoothstep(0.015, 0.8, local.length()))
    .add(color(0x384d58).mul(line).mul(gridFade).mul(0.27))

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
      base.fit(radius)
      base.key.position.set(-2.8, 1.3, 1.15)
      dome.scale.setScalar(radius * 240)
      floor.scale.setScalar(radius * 11)
      const fog = base.scene.fog as THREE.FogExp2
      fog.color.setHex(0x31465a)
      fog.density = 0.016 / radius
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

export function hullAngle(classId: string) {
  if (classId === 'triangle') return { yaw: 0.65, pitch: -0.55 }
  if (classId === 'cigar' || classId === 'capsule') return { yaw: -0.43, pitch: 0.09 }
  return { yaw: -0.57, pitch: 0.15 }
}
