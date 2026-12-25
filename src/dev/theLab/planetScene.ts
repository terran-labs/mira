import * as T from 'three/webgpu'
import { deferTextureDispose } from '../../core/textureLifecycle'
import { waitForLabRelease } from './lifetime'
import { manifestSpecimen } from './manifestation'
import { attribute, normalWorld, positionWorld, mix, color } from 'three/tsl'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { createTerrainMaterial } from '../../world/terrain/material'
import { paletteFor } from '../../world/terrain/palettes'
import { HeightSampler } from '../../world/terrain/sampler'
import { createLavaMaterial } from '../../fx/material'
import { createWaterSurface } from '../../world/water/surface'
import { AlienSkyMesh } from '../../world/sky/AlienSkyMesh'
import {
  sunDirection,
  sunE,
  nightAmount,
  betaM,
  betaR,
  twilightAmount,
  twilightTint,
  TWILIGHT_LEVEL,
} from '../../world/sky/skyMath'
import { currentSkyParams } from '../../world/sky/skyParams'
import type { PlanetRecipe } from '../../world/planets'
import type { Study, studyTerrain } from './planetTerrain'

export const cameras = {
  hero: 'Hero ¾',
  overview: 'Orbit overview',
  rim: 'Crater rim',
  ground: 'Human scale',
  horizon: 'Low horizon',
  map: 'Top down',
}
export const diagnostics = {
  surface: 'Surface',
  wire: 'Wireframe',
  slope: 'Slope angle',
  contour: 'Contours',
}

export async function createScene(
  landscape: HTMLElement,
  webgl: boolean,
  onOrbit: (pose: string) => void,
  signal: AbortSignal,
) {
  // Three releases its own WebGL context after disposing its vertex arrays and textures.
  const renderer = new T.WebGPURenderer({ antialias: true, forceWebGL: webgl })
  const canvas = renderer.domElement
  canvas.tabIndex = 0
  canvas.setAttribute('aria-label', 'Interactive 3D planet terrain. Drag to orbit, scroll to zoom, or use W A S D to fly.')
  landscape.prepend(canvas)
  const disposeRenderer = () => waitForLabRelease(signal, renderer.dispose())
  signal.addEventListener('abort', disposeRenderer, { once: true })
  await renderer.init()
  if (signal.aborted) return
  signal.removeEventListener('abort', disposeRenderer)
  canvas.dataset.backend = renderer.backend.constructor.name
  renderer.toneMapping = T.ACESFilmicToneMapping
  renderer.shadowMap.enabled = true

  const scene = new T.Scene(),
    camera = new T.PerspectiveCamera(39, 1, 0.25, 15000)
  const orbit = new OrbitControls(camera, canvas)
  orbit.maxPolarAngle = Math.PI * 0.51
  orbit.minDistance = 3
  orbit.maxDistance = 4300
  orbit.addEventListener('end', () =>
    onOrbit([...camera.position.toArray(), ...orbit.target.toArray()].map((x) => x.toFixed(2)).join(',')),
  )
  const ground = createTerrainMaterial()
  ground.setDetail(0.6)
  const lava = createLavaMaterial({ far: true })
  const water = createWaterSurface('still')
  const magma = createLavaMaterial()
  const mask = attribute<'float'>('molten', 'float').greaterThan(0.27)
  magma.material.maskNode = mask
  const wire = new T.MeshBasicMaterial({ color: 0xb3cbaf, wireframe: true })
  const slope = new T.MeshStandardNodeMaterial()
  slope.colorNode = mix(color(0x376e58), color(0xdba179), normalWorld.y.oneMinus().mul(2).clamp())
  const contour = new T.MeshStandardNodeMaterial()
  contour.colorNode = mix(
    color(0x374e51),
    color(0xd1e2cf),
    positionWorld.y.div(20).fract().smoothstep(0.86, 0.98),
  )
  const terrain = new T.Mesh(new T.BufferGeometry(), ground.material as T.Material)
  const flow = new T.Mesh(new T.BufferGeometry(), magma.material as T.Material)
  const ocean = new T.Mesh(new T.CircleGeometry(9000, 128).rotateX(-Math.PI / 2), lava.material as T.Material)
  const sky = new AlienSkyMesh()
  sky.scale.setScalar(19000)
  const haze = new T.FogExp2(0xa28a7e, 0.00038)
  scene.fog = haze
  const key = new T.DirectionalLight(),
    fill = new T.HemisphereLight()
  const sunAxis = new T.Vector3()
  terrain.castShadow = terrain.receiveShadow = true
  key.castShadow = true
  key.shadow.autoUpdate = false
  key.shadow.mapSize.set(1536, 1536)
  Object.assign(key.shadow.camera, { left: -740, right: 740, top: 740, bottom: -740, near: 10, far: 4200 })
  key.shadow.normalBias = 1.6
  key.shadow.camera.updateProjectionMatrix()
  scene.add(terrain, flow, ocean, sky, key, key.target, fill)
  let sampler: HeightSampler | undefined
  let preset: keyof typeof cameras = 'hero',
    hour = 14,
    day = 1
  const target = new T.Vector3(),
    eye = new T.Vector3()
  let moving = false
  const flight = new Set<string>()
  const forward = new T.Vector3(),
    right = new T.Vector3()
  canvas.addEventListener('keydown', (event) => {
    if (!['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE'].includes(event.code)) return
    event.preventDefault()
    flight.add(event.code)
    moving = false
  }, { signal })
  canvas.addEventListener('keyup', (event) => {
    if (flight.delete(event.code))
      onOrbit([...camera.position.toArray(), ...orbit.target.toArray()].map((x) => x.toFixed(2)).join(','))
  }, { signal })
  canvas.addEventListener('blur', () => flight.clear(), { signal })
  orbit.addEventListener('start', () => {
    moving = false
  })
  function light(h: number) {
    hour = h
    const dir = new T.Vector3(...sunDirection(h, 32, 20))
    const night = nightAmount(dir.y)
    day = T.MathUtils.smoothstep(dir.y, -0.13, 0.48)
    sky.sunDirection.value.copy(dir)
    sky.sunE.value = sunE(dir.y)
    const atmosphere = currentSkyParams()
    sky.betaM.value.fromArray(betaM(atmosphere))
    sky.betaR.value.fromArray(betaR(atmosphere))
    sky.mieDirectionalG.value = atmosphere.mieDirectionalG
    sky.twilightColor.value
      .fromArray(twilightTint(atmosphere))
      .multiplyScalar(twilightAmount(dir.y) * TWILIGHT_LEVEL)
    haze.color.set(night > 0.55 ? 0x202434 : dir.y < 0.2 ? 0xb38579 : 0xb39a8a)
    haze.density = atmosphere.atmosphere === 0 ? 0 : 0.00018
    renderer.toneMappingExposure = 0.68 + 0.15 * night
    sky.nightColor.value.set(0.013, 0.023, 0.053).multiplyScalar(night)
    sky.starBrightness.value = night
    sky.starFieldGain.value = night
    sunAxis.copy(dir)
    if (dir.y < 0.14) sunAxis.set(-0.65, 0.42, 0.3).normalize()
    key.position.copy(key.target.position).addScaledVector(sunAxis, 2100)
    key.shadow.needsUpdate = true
    key.color.set(dir.y > 0.18 ? 0xffe6c6 : night > 0.6 ? 0xa2c0ff : 0xffac83)
    key.intensity = 0.75 + 2.35 * day
    fill.color.set(0xbacfe7)
    fill.groundColor.set(0x977962)
    fill.intensity = 0.48 + 0.68 * day
    ground.setSun(sunAxis, day)
    water.setSun(sunAxis, key.color)
  }
  function view(id: keyof typeof cameras, snap = false, pose?: number[]) {
    preset = id
    if (!sampler) return
    const { volcano: v } = sampler.data.layout
    const r = v.radius,
      h = v.height,
      aspect = Math.max(0.3, Math.max(1, canvas.clientWidth) / Math.max(1, canvas.clientHeight))
    const wide = Math.max(1, 1.42 / aspect)
    target.set(v.x, h * 0.37, v.z)
    eye.copy(target).add(new T.Vector3(-1.18, 1.32, 2.32).multiplyScalar(r * wide * 1.42))
    if (id === 'overview' || id === 'map') {
      target.y = h * 0.18
      eye
        .copy(target)
        .add(
          new T.Vector3(-0.55, id === 'map' ? 3.8 : 2.7, id === 'map' ? 0.03 : 1.45).multiplyScalar(r * wide),
        )
    } else if (id === 'rim' || id === 'ground' || id === 'horizon') {
      const range = id === 'rim' ? 0.5 : id === 'ground' ? 1.58 : 2.5
      eye.set(v.x - r * range * 0.45, 0, v.z + r * range)
      eye.y = Math.max(2, sampler.heightAt(eye.x, eye.z)) + (id === 'ground' ? 1.75 : id === 'rim' ? 19 : 44)
      target.y = id === 'rim' ? h * 0.44 : h * 0.4
    }
    if (pose?.length === 6 && pose.every(Number.isFinite)) {
      eye.fromArray(pose)
      target.fromArray(pose, 3)
    }
    moving = !snap && !matchMedia('(prefers-reduced-motion: reduce)').matches
    if (!moving) {
      camera.position.copy(eye)
      orbit.target.copy(target)
      orbit.update()
    }
  }
  function display(
    result: ReturnType<typeof studyTerrain>,
    planet: PlanetRecipe,
    kind: Study['kind'],
    reset: boolean,
    pose?: number[],
  ) {
    const stock = kind === 'stock'
    const { data, liquid, molten } = result
    const { resolution: n, size, settings } = data
    const geom = new T.PlaneGeometry(size, size, n - 1, n - 1).rotateX(-Math.PI / 2)
    const pos = geom.getAttribute('position')
    const vent = data.layout.volcano
    key.target.position.set(vent.x, vent.height * 0.3, vent.z)
    for (let i = 0; i < pos.count; i++) {
      const y = data.heights[i]
      pos.setY(i, y)
      if (kind !== 'spire-crown' || data.roadDist[i] < 14) continue
      // Bend just the exposed plug tips outward. The steep leeward face folds back
      // under its lip, something a single-valued elevation grid alone cannot show.
      const x = pos.getX(i) - vent.x,
        z = pos.getZ(i) - vent.z,
        r = Math.hypot(x, z)
      if (r < vent.radius * 0.25 || r > vent.radius * 0.92) continue
      const tip = Math.max(0, y / vent.height - 0.45)
      const lean = Math.min(1, tip * tip * 3) * vent.radius * 0.14
      pos.setX(i, vent.x + x + ((x + 0.38 * z) * lean) / r)
      pos.setZ(i, vent.z + z + ((z - 0.38 * x) * lean) / r)
    }
    geom.setAttribute('volcanic', new T.BufferAttribute(data.volcanic, 1))
    geom.setAttribute('road', new T.BufferAttribute(data.roadDist, 1))
    geom.computeVertexNormals()
    const wetGeom = new T.BufferGeometry()
    const vertices = pos.clone()
    for (let i = 0; i < vertices.count; i++) vertices.setY(i, liquid[i])
    wetGeom.setAttribute('position', vertices)
    wetGeom.setAttribute('molten', new T.BufferAttribute(molten, 1))
    const indices = geom.index!.array,
      wet: number[] = []
    for (let i = 0; i < indices.length; i += 3) {
      const a = indices[i],
        b = indices[i + 1],
        c = indices[i + 2]
      if (Math.max(molten[a], molten[b], molten[c]) > 0.27) wet.push(a, b, c)
    }
    wetGeom.setIndex(wet)
    wetGeom.computeVertexNormals()
    const previousTerrain = terrain.geometry
    terrain.geometry = geom
    deferTextureDispose(previousTerrain)
    const previousFlow = flow.geometry
    flow.geometry = wetGeom
    deferTextureDispose(previousFlow)
    sampler = new HeightSampler(data)
    const isLava = planet.values['world.seaKind'] === 0
    const pal = paletteFor(settings.look)
    water.setColours(pal.seaShallow, pal.seaDeep)
    flow.material = stock && !isLava ? water.material : magma.material
    ocean.material = isLava ? lava.material : water.material
    ocean.position.y = Number(planet.values['world.lavaAltitude'] ?? 0)
    ground.setSea(ocean.position.y)
    ground.setLook(settings.look, isLava, !stock || isLava, settings.snowLine * data.layout.volcano.height)
    ground.setSummit(data.layout.volcano.height)
    ground.setRoads(data.roads, size, data.layout.spawns, data.roadTurnouts)
    if (reset) view(preset, true, pose)
    light(hour)
    canvas.dataset.generation = String(Number(canvas.dataset.generation ?? 0) + 1)
  }
  function diagnostic(mode: keyof typeof diagnostics) {
    terrain.material = { surface: ground.material, wire, slope, contour }[mode]
  }
  let prior = performance.now()
  renderer.setPixelRatio(Math.min(devicePixelRatio, 1.6))
  signal.addEventListener('abort', () => {
    void renderer.setAnimationLoop(null)
    orbit.dispose()
    ground.dispose()
    lava.material.dispose()
    magma.material.dispose()
    water.material.dispose()
    wire.dispose(); slope.dispose(); contour.dispose()
    for (const mesh of [terrain, flow, ocean, sky]) mesh.geometry.dispose()
    ;(sky.material as T.Material).dispose()
    key.dispose()
    scene.clear()
    disposeRenderer()
  }, { once: true })
  await renderer.setAnimationLoop(() => {
    if (!sampler || !(canvas.clientWidth > 0 && canvas.clientHeight > 0)) return
    const now = performance.now(),
      rawDt = (now - prior) / 1000,
      dt = Number.isFinite(rawDt) ? Math.max(0, Math.min(0.1, rawDt)) : 0
    prior = now
    const w = Math.max(1, Math.round(canvas.clientWidth)),
      h = Math.max(1, Math.round(canvas.clientHeight))
    if (
      Math.abs(canvas.width - w * renderer.getPixelRatio()) >= 1 ||
      Math.abs(canvas.height - h * renderer.getPixelRatio()) >= 1
    )
      renderer.setSize(w, h, false)
    camera.aspect = w / h
    camera.updateProjectionMatrix()
    if (flight.size) {
      const speed = Math.max(12, camera.position.distanceTo(orbit.target) * 0.7) * dt
      camera.getWorldDirection(forward)
      right.crossVectors(forward, camera.up).normalize()
      forward.multiplyScalar(speed * (Number(flight.has('KeyW')) - Number(flight.has('KeyS'))))
      forward.addScaledVector(right, speed * (Number(flight.has('KeyD')) - Number(flight.has('KeyA'))))
      forward.y += speed * (Number(flight.has('KeyE')) - Number(flight.has('KeyQ')))
      camera.position.add(forward)
      orbit.target.add(forward)
    }
    if (moving) {
      const a = 1 - Math.exp(-dt * 10)
      camera.position.lerp(eye, a)
      orbit.target.lerp(target, a)
      if (camera.position.distanceTo(eye) < 0.05) moving = false
    }
    orbit.update()
    ground.updateRoadCamera(camera.position.x, camera.position.z)
    lava.update(dt, ocean.position.y, 0.4 + 0.2 * day)
    magma.update(dt, 0, 0.73 + 0.27 * day)
    water.update(ocean.position.y)
    sky.position.copy(camera.position)
    renderer.render(scene, camera)
    if (canvas.dataset.drawn !== canvas.dataset.generation) {
      canvas.dataset.drawn = canvas.dataset.generation
      manifestSpecimen(canvas.parentElement!)
    }
  })
  return {
    display,
    view,
    light,
    diagnostic,
    setFlows(on: boolean) {
      flow.visible = on
    },
  }
}
