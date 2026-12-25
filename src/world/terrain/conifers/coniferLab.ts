/**
 * Conifer lab (issue 762): one grown tree at each level on neutral ground under sun, to
 * judge shape in seconds before going into the game.
 *
 *   /conifer-lab.html?form=fir&seed=1&view=near|whole|far|levels&light=front|back
 *
 * window.__conifer reports triangles per level and build times once the frame is drawn.
 */
import * as THREE from 'three/webgpu'
import { float } from 'three/tsl'
import { LEAF_TINT, useSubsurfaceLighting } from '../surfaceLook'
import { coniferAtlas } from './coniferAtlas'
import { coniferGeometry, coniferSpec, growConifer, type ConiferForm } from './coniferTree'
import { coniferMaterial } from './coniferMaterial'
import { bakeImpostors, impostorGeometry, impostorMaterial } from './coniferImpostor'
import { alderShrub, alderTree, willowShrub } from './broadleafTree'
import { krummholzMat } from './krummholz'
import { riparianTree } from './riparianTree'
import { redwoodTree } from '../redwoods/redwoodTree'
import { redwoodStump } from '../redwoods/redwoodStump'
import { redwoodLog } from '../redwoods/redwoodLog'
import { largeFern } from '../redwoods/largeFern'
import { DEFAULT_REDWOOD_LOOK } from '../redwoods/redwoodLook'
import './rawGeometry'

const q = new URLSearchParams(location.search)
const form = (q.get('form') ?? 'fir') as ConiferForm
const seed = Number(q.get('seed') ?? 1)
const view = q.get('view') ?? 'whole'
const light = q.get('light') ?? 'front'
const atlasView = q.has('atlas')
const impostorView = q.has('impostors')

const STEM = {
  fir: { radius: 0.52, tip: 0.37, height: 4.2, lean: 0.08 },
  old: { radius: 0.52, tip: 0.37, height: 4.2, lean: 0.08 },
  sierraPine: { radius: 0.52, tip: 0.37, height: 4.2, lean: 0.08 },
  young: { radius: 0.3, tip: 0.2, height: 4.2, lean: 0.05 },
  pine: { radius: 0.58, tip: 0.4, height: 3.5, lean: 0.18 },
  krum: { radius: 0.35, tip: 0.2, height: 2.4, lean: 0.65 },
  hemlock: { radius: 0.58, tip: 0.4, height: 3.5, lean: 0.18 },
}

async function main() {
  const renderer = new THREE.WebGPURenderer({ antialias: true, forceWebGL: q.has('webgl') })
  renderer.setPixelRatio(1)
  renderer.setSize(innerWidth, innerHeight)
  renderer.toneMapping = THREE.ACESFilmicToneMapping
  renderer.toneMappingExposure = 1.0
  renderer.shadowMap.enabled = true
  renderer.shadowMap.type = THREE.PCFShadowMap
  document.body.appendChild(renderer.domElement)
  await renderer.init()

  const scene = new THREE.Scene()
  scene.background = new THREE.Color(0x9fc3e6)
  scene.fog = new THREE.Fog(0xb6cfe4, 300, 2600)
  const t0 = performance.now()
  const atlas = coniferAtlas(Number(q.get('res') ?? 1))
  const atlasMs = performance.now() - t0

  // ?pipelines=before|after|phone: what the conifer materials cost to compile. 'before' is the
  // earlier arrangement (hero and mid on separate materials, bark bump on shrubs too);
  // 'after' one faded material; 'phone' the same without the bark bump.
  const mode = q.get('pipelines')
  if (mode) {
    const { CONIFER_VARIANTS: defs, coniferVariants } = await import('./coniferForest')
    const variant = coniferVariants()[0]
    const willow = willowShrub(1, 1.65, 1.9)
    const hero = mode === 'before' ? coniferMaterial(atlas, { relief: 4 }) : coniferMaterial(atlas, { relief: mode === 'phone' ? 0 : 4, fade: true })
    const mid = mode === 'before' ? coniferMaterial(atlas, { relief: 4, fade: true }) : hero
    const shrub = coniferMaterial(atlas, { relief: mode === 'before' ? 4 : 0 })
    const meshes = [new THREE.Mesh(variant.detail ?? variant.base, hero), new THREE.Mesh(variant.base, mid), new THREE.Mesh(willow, shrub)]
    meshes.forEach((m, i) => { m.position.x = i * 12 - 12; m.castShadow = m.receiveShadow = true; scene.add(m) })
    const sun = new THREE.DirectionalLight(0xffffff, 3)
    sun.castShadow = true
    sun.position.set(30, 60, 20)
    scene.add(sun, new THREE.HemisphereLight(0xbcd6f2, 0x4a4a36, 0.9))
    const cam = new THREE.PerspectiveCamera(55, innerWidth / innerHeight, 0.1, 500)
    cam.position.set(0, 8, 40)
    cam.lookAt(0, 8, 0)
    renderer.render(scene, cam)
    const pipelines = (renderer as unknown as { _pipelines: { caches: Map<unknown, unknown>; programs: { vertex: Map<string, unknown>; fragment: Map<string, unknown> } } })._pipelines
    const wgsl: Record<string, { vertex: number; fragment: number }> = {}
    for (const [name, m] of [['hero', meshes[0]], ['mid', meshes[1]], ['shrub', meshes[2]]] as const) {
      const shader = await renderer.debug.getShaderAsync(scene, cam, m)
      wgsl[name] = { vertex: shader.vertexShader?.length ?? 0, fragment: shader.fragmentShader?.length ?? 0 }
    }
    ;(window as unknown as { __conifer: unknown }).__conifer = {
      mode, variants: defs.length, materials: new Set([hero, mid, shrub]).size, pipelines: pipelines.caches.size,
      vertexPrograms: pipelines.programs.vertex.size, fragmentPrograms: pipelines.programs.fragment.size, wgsl,
    }
    return
  }

  if (atlasView) {
    const plane = new THREE.Mesh(new THREE.PlaneGeometry(2, 1), new THREE.MeshBasicNodeMaterial({ map: atlas, transparent: true }))
    scene.background = new THREE.Color(0xd8d8d8)
    scene.add(plane)
    const cam = new THREE.OrthographicCamera(-1, 1, 0.5, -0.5, 0.1, 10)
    cam.position.z = 2
    renderer.toneMapping = THREE.NoToneMapping
    renderer.render(scene, cam)
    ;(window as unknown as { __conifer: unknown }).__conifer = { atlasMs }
    return
  }

  const material = coniferMaterial(atlas, q.has('relief') ? Number(q.get('relief')) : undefined)
  // Bank plants share the lab: ?form=willow (1.65 m shrub) or ?form=alder (8 m tree).
  const shrub = (q.get('form') ?? '') as string
  const stems = Number(q.get('stems') ?? 1)
  // Riparian trees (Track 1): ?form=aspen|cottonwood|willowTree.
  const riparian = shrub === 'aspen' || shrub === 'cottonwood' || shrub === 'willowTree' ? (shrub === 'willowTree' ? 'willow' : shrub) : null
  // ?form=redwood&age=giant&seed=18&look=cinnamon&view=whole|bark|up|far
  // ?form=log, ?form=stump&view=near|far|family or ?form=fern&view=near|mid|far
  const age = q.get('age'), style = q.get('look')
  const look = style === 'ancient' || style === 'coastal' || style === 'cinnamon' ? style : DEFAULT_REDWOOD_LOOK
  const tree = shrub === 'redwood'
  const log = shrub === 'log'
  const stump = shrub === 'stump'
  const fern = shrub === 'fern'
  const woody = tree || log || stump
  const redwoodAge = age === 'old' || age === 'young' ? age : 'giant'
  const model = (level: 'hero' | 'mid' | 'detail' | 'far') => stump ? redwoodStump(seed, level === 'hero' ? 'near' : 'far', look)
    : log ? redwoodLog(seed, level === 'far' ? 'mid' : level, look)
    : redwoodTree(redwoodAge, seed, level, look)
  const spec = woody || fern ? { height: tree ? 62 : log || stump ? 4 : 1.5 } : riparian ? { height: riparian === 'willow' ? 10 : 16 } : shrub === 'willow' ? { height: 1.65 } : shrub === 'alder' || shrub === 'alderShrub' ? { height: 8.2 } : shrub === 'krumMat' ? { height: 2.7 } : coniferSpec(form, STEM[form], 6 / 1.15)
  const t1 = performance.now()
  const skeleton = woody || fern || riparian || shrub === 'willow' || shrub === 'alder' || shrub === 'alderShrub' || shrub === 'krumMat' ? { boughs: [] } : growConifer(spec as ReturnType<typeof coniferSpec>, seed)
  const hero = fern ? largeFern(seed, 'near', look) : woody ? model('hero') : riparian ? riparianTree(riparian, seed, 6 / 1.15) : shrub === 'willow' ? willowShrub(seed, 1.65, 2.2 / 1.15)
    : shrub === 'alder' ? alderTree(seed, 'hero', { height: 3.4, radius: 0.45, tip: 0.3 }, 6 / 1.15, stems)
      : shrub === 'alderShrub' ? alderShrub(seed, 7.4, 6 / 1.15)
        : shrub === 'krumMat' ? krummholzMat(seed, 'hero', { height: 2.4, lean: 0.65 }, 6 / 1.15)
          : coniferGeometry(skeleton as ReturnType<typeof growConifer>, 'hero')
  const t2 = performance.now()
  const mid = fern ? largeFern(seed, 'mid', look) : woody ? model('mid') : riparian || shrub === 'willow' ? hero
    : shrub === 'alder' ? alderTree(seed, 'mid', { height: 3.4, radius: 0.45, tip: 0.3 }, 6 / 1.15, stems)
      : shrub === 'alderShrub' ? hero
        : shrub === 'krumMat' ? krummholzMat(seed, 'base', { height: 2.4, lean: 0.65 }, 6 / 1.15)
          : coniferGeometry(skeleton as ReturnType<typeof growConifer>, 'mid')
  const t3 = performance.now()
  const tris = (g: THREE.BufferGeometry) => (g.index?.count ?? g.getAttribute('position').count) / 3
  const t4 = performance.now()
  const frame = Number(q.get('frame') ?? (tree ? q.get('views') === '2' ? 64 : 80 : 96))
  const picture = tree ? redwoodTree(redwoodAge, seed, 'bake', look) : log ? mid : hero
  const atlasI = fern || stump ? null : bakeImpostors(renderer, [picture], atlas, frame)
  if (tree) picture.dispose()
  const bakeMs = performance.now() - t4
  // The game's full set: every variant into one atlas, as covered entry does it.
  let allBakeMs = -1
  if (q.has('bakeAll')) {
    const { coniferVariants, bakeForestPictures } = await import('./coniferForest')
    const heroes = coniferVariants()
    const t5 = performance.now()
    bakeForestPictures(renderer, heroes, atlas, Number(q.get('frame') ?? 96)).dispose()
    allBakeMs = performance.now() - t5
  }
  const impostors = impostorGeometry(256)
  const impostorMesh = atlasI && new THREE.Mesh(impostors, impostorMaterial(atlasI, { near: { value: 0 }, band: { value: 1 }, worldSize: { value: 0 }, far: { value: 1e9 } }, q.get('views') === '2' ? 2 : 3))
  if (impostorMesh) impostorMesh.frustumCulled = false
  const impostorAt = (x: number, z: number, yaw = 0, s = 1) => {
    const k = impostors.instanceCount++
    ;(impostors.getAttribute('tree') as THREE.InstancedBufferAttribute).setXYZW(k, x, (woody ? 0 : -0.4) * s, z, yaw)
    ;(impostors.getAttribute('form') as THREE.InstancedBufferAttribute).setXYZW(k, s, s, 0, 1)
  }
  const useImpostors = q.get('far') !== 'mid'

  const groundMat = new THREE.MeshStandardNodeMaterial({ color: 0x6f7552, roughness: 1 })
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(8000, 8000), groundMat)
  ground.rotation.x = -Math.PI / 2
  ground.receiveShadow = true
  scene.add(ground)

  const sun = new THREE.DirectionalLight(0xfff1dc, 3.2)
  const hemi = new THREE.HemisphereLight(0xbcd6f2, 0x4a4a36, 0.9)
  scene.add(sun, sun.target, hemi)
  sun.castShadow = true
  sun.shadow.mapSize.set(4096, 4096)
  sun.shadow.bias = -0.0004
  sun.shadow.normalBias = 0.05

  const camera = new THREE.PerspectiveCamera(55, innerWidth / innerHeight, 0.1, 5000)
  // ?split=1: near trees as the base crown plus the detail layer, as the game now draws them.
  const split = q.has('split') && 'boughs' in skeleton && (skeleton as { boughs: unknown[] }).boughs.length > 0
  const detail = (tree || log) && q.has('split') ? model('detail') : split ? coniferGeometry(skeleton as ReturnType<typeof growConifer>, 'detail') : null
  const place = (geometry: THREE.BufferGeometry, x: number, z: number, yaw = 0, s = 1) => {
    if (detail && geometry === hero) {
      const extra = new THREE.Mesh(detail, material)
      extra.position.set(x, (woody ? 0 : -0.4) * s, z)
      extra.rotation.y = yaw
      extra.scale.setScalar(s)
      extra.castShadow = extra.receiveShadow = true
      scene.add(extra)
      geometry = mid
    }
    const mesh = new THREE.Mesh(geometry, material)
    mesh.position.set(x, (woody ? 0 : -0.4) * s, z)
    mesh.rotation.y = yaw
    mesh.scale.setScalar(s)
    mesh.castShadow = mesh.receiveShadow = true
    scene.add(mesh)
    return mesh
  }
  const H = spec.height
  // Front light: sun behind the camera and to the side. Back light: sun behind the tree.
  const sunFrom = (dx: number, dz: number, alt: number) => {
    const d = new THREE.Vector3(dx, 0, dz).normalize().multiplyScalar(Math.cos(alt))
    d.y = Math.sin(alt)
    return d
  }
  let sunDir = light === 'back' ? sunFrom(0.35, -1, 0.42) : sunFrom(0.6, 1, 0.75)
  let shadowSpan = 30

  if (tree && (view === 'scale' || view === 'family')) {
    // Four metres long, the same reference box in each scale study.
    const box = new THREE.Mesh(new THREE.BoxGeometry(4, 1.6, 1.9),
      new THREE.MeshStandardNodeMaterial({ color: 0xcb772e, roughness: 0.82 }))
    box.position.set(view === 'family' ? -25 : 6, 0.8, 0)
    box.castShadow = box.receiveShadow = true
    scene.add(box)
  }
  if (fern) {
    const source = view === 'far' ? largeFern(seed, 'far', look) : view === 'mid' ? mid : hero
    // Cover packs the track foot in alpha. The neutral lab uses just the RGB channels.
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', source.getAttribute('position'))
    const colors = source.getAttribute('color')
    const rgb = new THREE.BufferAttribute(new Float32Array(colors.count * 3), 3)
    for (let i = 0; i < colors.count; i++) rgb.setXYZ(i, colors.getX(i), colors.getY(i), colors.getZ(i))
    geometry.setAttribute('color', rgb)
    geometry.computeVertexNormals()
    const fernMaterial = new THREE.MeshStandardNodeMaterial({ vertexColors: true, side: THREE.DoubleSide, roughness: 1 })
    useSubsurfaceLighting(fernMaterial, float(1), LEAF_TINT, false)
    const specimen = new THREE.Mesh(geometry, fernMaterial)
    specimen.castShadow = specimen.receiveShadow = true
    const bed = view === 'bed'
    for (let k = 0; k < (bed ? 20 : 1); k++) {
      const plant = specimen.clone()
      plant.rotation.y = k * 2.4
      if (bed) plant.position.set((k % 5 - 2) * 1.98 + Math.sin(k) * 0.34, 0, (Math.floor(k / 5) - 1.5) * 1.69)
      scene.add(plant)
    }
    camera.position.set(0.1, bed ? 1.66 : 0.88, bed ? 8 : 2)
    camera.lookAt(0, bed ? 0.46 : 0.52, 0)
    shadowSpan = bed ? 10 : 3
    sun.shadow.normalBias = 0.003
  } else if (stump) {
    if (view === 'family') {
      for (let i = -1; i <= 1; i++) place(redwoodStump(seed + i, 'near', look), i * 6.3, 0)
      camera.position.set(0, 6.5, Math.max(13, 20 / camera.aspect))
    } else {
      place(view === 'far' ? mid : hero, 0, 0)
      camera.position.set(2.6, 4.6, 6.2)
    }
    camera.lookAt(0, 1.52, 0)
    shadowSpan = 12
    sun.shadow.normalBias = 0.012
  } else if (log) {
    place(hero, 0, 0)
    camera.position.set(-11, 4, Math.max(14, 17 / camera.aspect))
    camera.lookAt(-1, 1.3, 0)
  } else if (tree && view === 'grain') {
    const distance = Number(q.get('distance') ?? 20)
    place(distance > 12 ? mid : hero, 0, 0)
    camera.position.set(0, 1.6, distance)
    camera.lookAt(0, Math.min(21, 1.6 + 0.31 * distance), 0)
    shadowSpan = Math.max(12, distance)
  } else if (tree && (view === 'bark' || view === 'near' || view === 'up')) {
    place(hero, 0, 0)
    camera.position.set(0.65, 1.6, view === 'up' ? 3.5 : 6)
    camera.lookAt(0, view === 'up' ? 14 : 1.96, 0)
    shadowSpan = view === 'up' ? 66 : 13
  } else if (tree && view === 'scale') {
    place(hero, 0, 0)
    camera.position.set(0, 1.6, 60)
    camera.lookAt(0, 26.5, 0)
    shadowSpan = 68
  } else if (tree && view === 'foot') {
    place(hero, 0, 0)
    camera.position.set(0.5, 1.6, 12)
    camera.lookAt(0, 5.4, 0)
    shadowSpan = 16
  } else if (tree && view === 'family') {
    for (const [i, age] of (['giant', 'giant', 'old', 'young'] as const).entries()) {
      place(redwoodTree(age, 18 + i, 'hero', look), (i - 1.5) * 21, 0, 0, [1, 1, 0.83, 0.6][i])
    }
    camera.position.set(0, 8, Math.max(69, 85 / camera.aspect))
    camera.lookAt(0, 28, 0)
    shadowSpan = 74
  } else if (tree && view === 'handover') {
    const distance = Number(q.get('distance') ?? 120)
    const level = q.get('level')
    if (level === 'baked') impostorAt(0, 0)
    else place(level === 'far' ? model('far') : mid, 0, 0)
    camera.position.set(0, 1.6, distance)
    camera.lookAt(0, 29, 0)
    shadowSpan = 70
  } else if (tree && view === 'compare') {
    // Same pose at 300 m. The third tree uses the chosen impostor frame resolution.
    place(mid, -38, -300)
    place(model('far'), 0, -300)
    impostorAt(38, -300)
    camera.position.set(0, 2, 0)
    camera.lookAt(0, 31, -300)
    camera.fov = 30
  } else if (tree && (view === 'whole' || view === 'levels')) {
    place(hero, view === 'levels' ? -18 : 0, 0)
    if (view === 'levels') {
      place(mid, 0, 0)
      impostorAt(18, 0)
    }
    camera.position.set(0, 20, view === 'levels' ? Math.max(71, 54 / camera.aspect) : 68)
    camera.lookAt(0, 29, 0)
    shadowSpan = 67
  } else if (view === 'bark') {
    place(hero, 0, 0)
    camera.position.set(0.4, 1.6, 2.6)
    camera.lookAt(0, 2.2, 0)
  } else if (view === 'shrub') {
    place(hero, 0, 0)
    place(hero, 3.2, -2.5, 1.3, 0.8)
    camera.position.set(0.5, 1.6, 5.5)
    camera.lookAt(0.6, 0.8, -0.5)
  } else if (view === 'near') {
    place(hero, 0, 0)
    camera.position.set(1.5, 1.7, 5)
    camera.lookAt(0, 4.5, 0)
  } else if (view === 'whole') {
    place(hero, 0, 0)
    camera.position.set(0, 6, 40)
    camera.lookAt(0, H * 0.45, 0)
  } else if (view === 'levels') {
    place(hero, -12, 0)
    place(mid, 0, 0, 0)
    impostorAt(12, 0)
    camera.position.set(0, 6, 44)
    camera.lookAt(0, H * 0.45, 0)
  } else if (view === 'far') {
    // A grove at 400 m: mixed sizes and turns, the level the game uses at that distance.
    const random = mulberry(seed)
    for (let i = 0; i < 70; i++) {
      const a = random() * Math.PI * 2, r = Math.sqrt(random()) * 70
      const x = Math.cos(a) * r, z = -400 + Math.sin(a) * r * 0.6, yaw = random() * 6.3, s = 0.7 + random() * 0.7
      if (useImpostors) impostorAt(x, z, yaw, s); else place(mid, x, z, yaw, s)
    }
    camera.position.set(0, 8, 0)
    camera.lookAt(0, 12, -400)
    camera.fov = 30
    shadowSpan = 120
    sunDir = light === 'back' ? sunFrom(0.35, -1, 0.42) : sunFrom(0.6, 1, 0.75)
  } else if (view === 'grove') {
    const random = mulberry(seed)
    for (let i = 0; i < 24; i++) {
      const a = random() * Math.PI * 2, r = 6 + Math.sqrt(random()) * 40
      place(i < 12 ? hero : mid, Math.cos(a) * r, -40 + Math.sin(a) * r, random() * 6.3, 0.7 + random() * 0.7)
    }
    camera.position.set(0, 2, 12)
    camera.lookAt(0, 8, -40)
    shadowSpan = 70
  }
  if (impostorMesh && impostors.instanceCount) {
    for (const name of ['tree', 'form']) impostors.getAttribute(name).needsUpdate = true
    scene.add(impostorMesh)
  }
  if (atlasI && impostorView) {
    const plane = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.MeshBasicNodeMaterial({ map: atlasI.color, transparent: true }))
    const s2 = new THREE.Scene(); s2.background = new THREE.Color(0xd8d8d8); s2.add(plane)
    const cam2 = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10); cam2.position.z = 2
    renderer.render(s2, cam2)
    ;(window as unknown as { __conifer: unknown }).__conifer = { bakeMs }
    return
  }
  if (light === 'dusk') {
    scene.background = new THREE.Color(0x927f97)
    scene.fog.color.setHex(0xa896a5)
    sunDir = sunFrom(-1, 0.4, 0.16)
    sun.color.setHex(0xffac74)
    sun.intensity = 2.2
    hemi.color.setHex(0xabbde5)
    hemi.intensity = 0.57
  }
  camera.updateProjectionMatrix()
  const focus = view === 'far' && !stump ? new THREE.Vector3(0, 0, -400) : view === 'grove' ? new THREE.Vector3(0, 0, -40) : new THREE.Vector3()
  sun.position.copy(focus).addScaledVector(sunDir, 200)
  sun.target.position.copy(focus)
  const cam = sun.shadow.camera as THREE.OrthographicCamera
  cam.left = cam.bottom = -shadowSpan
  cam.right = cam.top = shadowSpan
  cam.near = 10
  cam.far = 400
  cam.updateProjectionMatrix()

  addEventListener('resize', () => {
    camera.aspect = innerWidth / innerHeight
    camera.updateProjectionMatrix()
    renderer.setSize(innerWidth, innerHeight)
  })
  renderer.render(scene, camera)
  renderer.render(scene, camera)
  let impostorWGSL: { vertex: number; fragment: number } | null = null
  if (impostorMesh && impostors.instanceCount) {
    const shader = await renderer.debug.getShaderAsync(scene, camera, impostorMesh)
    impostorWGSL = { vertex: shader.vertexShader?.length ?? 0, fragment: shader.fragmentShader?.length ?? 0 }
  }
  ;(window as unknown as { __conifer: unknown }).__conifer = {
    impostorWGSL,
    form, seed, view, light, heroTriangles: tris(hero), midTriangles: tris(mid),
    boughs: skeleton.boughs.length, bakeMs: Math.round(bakeMs), allBakeMs: Math.round(allBakeMs), atlasMs: Math.round(atlasMs), heroMs: Math.round(t2 - t1), midMs: Math.round(t3 - t2),
  }
  renderer.setAnimationLoop(() => renderer.render(scene, camera))
}

function mulberry(seed: number) {
  let a = seed * 2654435761 >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

main()
