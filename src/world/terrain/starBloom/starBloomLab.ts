/**
 * Star-bloom lab (issue 802 study): the bloom on a patch of mire under a sky, to judge shape,
 * paint and motion in seconds. Nothing here is wired into a world.
 *
 *   /star-bloom-lab.html?view=day|closeup|dusk|motion|levels|atlas&t=2&open=1
 *
 *   day      bud, half open and full star side by side, with a buggy for scale
 *   closeup  down into the open star
 *   dusk     the plants' own light after dark, beside a lotus pond
 *   motion   one bloom opening over five seconds (window.__starBloomFrame(t) draws second t)
 *   levels   hero, mid and far meshes side by side
 *   atlas    the painted atlas
 *
 * window.__starBloom reports triangles per level, draws, atlas bytes and build times once a
 * frame is drawn. ?live=1 runs on the clock instead of holding ?t.
 */
import * as THREE from 'three/webgpu'
import { float, mix, mx_noise_float, normalize, pass, positionLocal, positionWorld, smoothstep, uv, vec3 } from 'three/tsl'
import { bloom } from 'three/addons/tsl/display/BloomNode.js'
import { fbm, rng } from '../noise'
import { BLOOM_ATLAS_H, BLOOM_ATLAS_W, bloomAtlasBytes, starBloomAtlasLevels } from './starBloomAtlasPaint'
import { BLOOM_LIGHT, LOTUS_LOOK, STAR_BLOOM_LOOK, starBloomMaterial } from './starBloomMaterial'
import { MIRE_GROUND, growLotus, growStarBloom, type BloomLevel } from './starBloomPlant'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any
const q = new URLSearchParams(location.search)
const view = q.get('view') ?? 'day'
const dark = view === 'dusk' || view === 'motion'
const POND = new THREE.Vector3(4.6, 0, 5.2), POND_R = 4.2
const hasPond = dark

/** The lab's ground: a gentle roll, and a basin for the pond in the dark views. */
function groundHeight(x: number, z: number): number {
  // Low hills beyond the clearing give the horizon a shape.
  const away = Math.min(1, Math.max(0, (Math.hypot(x, z) - 38) / 60))
  const roll = 0.1 * fbm(x * 0.11, z * 0.11, 5, 3) + 0.025 * fbm(x * 0.6, z * 0.6, 9, 2) + away * away * (3 - 2 * away) * (5 + 6 * fbm(x * 0.021, z * 0.021, 17, 3))
  if (!hasPond) return roll
  const d = Math.hypot(x - POND.x, z - POND.z), k = Math.min(1, Math.max(0, (POND_R + 1.6 - d) / 3))
  return roll - 0.75 * k * k * (3 - 2 * k)
}

function atlasTexture(levels: ReturnType<typeof starBloomAtlasLevels>): THREE.DataTexture {
  const texture = new THREE.DataTexture(levels[0].data, BLOOM_ATLAS_W, BLOOM_ATLAS_H, THREE.RGBAFormat)
  texture.name = 'Star-bloom petals, bark and pads'
  texture.colorSpace = THREE.SRGBColorSpace
  texture.minFilter = THREE.LinearMipmapLinearFilter
  texture.magFilter = THREE.LinearFilter
  texture.generateMipmaps = false
  texture.anisotropy = 8
  texture.mipmaps = levels as unknown as THREE.DataTexture['mipmaps']
  texture.needsUpdate = true
  return texture
}

async function main() {
  const renderer = new THREE.WebGPURenderer({ antialias: true, forceWebGL: q.has('webgl') })
  renderer.setPixelRatio(1)
  renderer.setSize(innerWidth, innerHeight)
  renderer.toneMapping = THREE.ACESFilmicToneMapping
  renderer.toneMappingExposure = dark ? 1.15 : 1.0
  renderer.shadowMap.enabled = true
  renderer.shadowMap.type = THREE.PCFSoftShadowMap
  document.body.appendChild(renderer.domElement)
  await renderer.init()

  const t0 = performance.now()
  const levels = starBloomAtlasLevels()
  const atlas = atlasTexture(levels)
  const atlasMs = performance.now() - t0

  if (view === 'atlas') {
    const scene = new THREE.Scene()
    scene.background = new THREE.Color(0x202020)
    scene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 1), new THREE.MeshBasicNodeMaterial({ map: atlas })))
    const cam = new THREE.OrthographicCamera(-1.05, 1.05, 0.656, -0.656, 0.1, 10)
    cam.position.z = 2
    renderer.toneMapping = THREE.NoToneMapping
    await renderer.renderAsync(scene, cam)
    ;(window as unknown as { __starBloom: unknown }).__starBloom = { atlasMs: Math.round(atlasMs), atlasBytes: bloomAtlasBytes(levels) }
    return
  }

  const t1 = performance.now()
  const grown = { hero: growStarBloom('hero'), mid: growStarBloom('mid'), far: growStarBloom('far') }
  const growMs = performance.now() - t1
  const material = starBloomMaterial(atlas, grown.hero.table, STAR_BLOOM_LOOK)

  // ---- Sky, light and ground ----
  const scene = new THREE.Scene()
  const sunDir = new THREE.Vector3()
  const sunFrom = (dx: number, dz: number, altitude: number) => sunDir.set(dx, 0, dz).normalize().multiplyScalar(Math.cos(altitude)).setY(Math.sin(altitude))
  const look = dark
    ? { zenith: 0x060a1c, horizon: 0x1c2c48, glow: 0x2f6a66, fog: 0x0f1a2a, fogNear: 16, fogFar: 95, sun: 0x9db8ff, sunPower: view === 'motion' ? 1.7 : 0.7, hemiSky: 0x33456e, hemiGround: 0x0b140e, hemi: view === 'motion' ? 1.15 : 0.6, night: view === 'motion' ? 0.75 : 1 }
    : { zenith: 0x3f78b8, horizon: 0xc4dccf, glow: 0xfff0c8, fog: 0xb4cfc4, fogNear: 22, fogFar: 170, sun: 0xfff0d8, sunPower: 3.3, hemiSky: 0xbcd8f0, hemiGround: 0x48502e, hemi: 1.0, night: 0 }
  if (view === 'closeup') sunFrom(-0.75, -0.5, 0.62); else if (dark) sunFrom(0.7, -0.6, 0.42); else sunFrom(-0.8, 0.28, 0.66)

  const skyMaterial = new THREE.MeshBasicNodeMaterial({ side: THREE.BackSide, fog: false, depthWrite: false })
  const dir = normalize(positionLocal) as N
  const rise = dir.y.max(0)
  const towardsSun = dir.dot(vec3(sunDir.x, sunDir.y, sunDir.z)).max(0)
  const zenith = new THREE.Color(look.zenith), horizon = new THREE.Color(look.horizon), glow = new THREE.Color(look.glow)
  skyMaterial.colorNode = mix(vec3(horizon.r, horizon.g, horizon.b), vec3(zenith.r, zenith.g, zenith.b), smoothstep(0, 0.75, rise.sqrt()))
    .add(vec3(glow.r, glow.g, glow.b).mul(towardsSun.pow(dark ? 3 : 24).mul(dark ? 0.55 : 0.5)).mul(float(1).sub(rise.mul(dark ? 1.4 : 0)).max(0)))
  const dome = new THREE.Mesh(new THREE.SphereGeometry(900, 32, 16), skyMaterial)
  dome.frustumCulled = false
  // The same sky lights the scene: reflections on wet bark, water and the buggy's paint.
  const skyScene = new THREE.Scene()
  skyScene.add(new THREE.Mesh(dome.geometry, skyMaterial))
  const pmrem = new THREE.PMREMGenerator(renderer)
  scene.environment = pmrem.fromScene(skyScene, 0.02).texture
  scene.environmentIntensity = dark ? 0.9 : 0.55
  pmrem.dispose()
  scene.add(dome)
  scene.fog = new THREE.Fog(look.fog, look.fogNear, look.fogFar)

  const sun = new THREE.DirectionalLight(look.sun, look.sunPower)
  sun.position.copy(sunDir).multiplyScalar(120)
  sun.castShadow = true
  sun.shadow.mapSize.set(4096, 4096)
  sun.shadow.bias = -0.0004
  sun.shadow.normalBias = 0.04
  const shadowCam = sun.shadow.camera as THREE.OrthographicCamera
  shadowCam.left = shadowCam.bottom = -16
  shadowCam.right = shadowCam.top = 16
  shadowCam.near = 10
  shadowCam.far = 300
  shadowCam.updateProjectionMatrix()
  const hemi = new THREE.HemisphereLight(look.hemiSky, look.hemiGround, look.hemi)
  // A soft fill from the camera's side so a backlit petal's near face still reads.
  const fill = new THREE.DirectionalLight(dark ? 0x4a6aa0 : 0xdfeaff, dark ? 0.18 : 0.55)
  fill.position.set(6, 10, 22)
  scene.add(sun, sun.target, hemi, fill)
  BLOOM_LIGHT.night.value = Number(q.get('night') ?? look.night)
  BLOOM_LIGHT.sunDir.value.copy(sunDir)
  BLOOM_LIGHT.sunColor.value.set(look.sun).multiplyScalar(look.sunPower)
  BLOOM_LIGHT.sky.value.set(look.hemiSky).multiplyScalar(look.hemi)

  const groundGeometry = new THREE.PlaneGeometry(180, 180, 220, 220)
  groundGeometry.rotateX(-Math.PI / 2)
  const gp = groundGeometry.getAttribute('position') as THREE.BufferAttribute
  for (let i = 0; i < gp.count; i++) gp.setY(i, groundHeight(gp.getX(i), gp.getZ(i)))
  groundGeometry.computeVertexNormals()
  const groundMaterial = new THREE.MeshStandardNodeMaterial({ roughness: 1, metalness: 0 })
  const at = vec3((positionWorld as N).x, 0, (positionWorld as N).z)
  const patch = (mx_noise_float(at.mul(0.33)) as N).add((mx_noise_float(at.mul(1.4)) as N).mul(0.45))
  const grain = (mx_noise_float(at.mul(7)) as N).mul(0.5).add(0.5)
  const c = (hex: number) => { const k = new THREE.Color(hex); return vec3(k.r, k.g, k.b) }
  const wet = smoothstep(-0.08, -0.3, (positionWorld as N).y)
  groundMaterial.colorNode = mix(mix(c(MIRE_GROUND), c(0x4a6424), smoothstep(-0.25, 0.55, patch)), c(0x1b2414), smoothstep(0.15, 0.8, patch.negate()))
    .mul(grain.mul(0.3).add(0.78)).mul(mix(float(1), float(0.45), wet))
  groundMaterial.roughnessNode = mix(float(0.96), float(0.4), wet)
  const ground = new THREE.Mesh(groundGeometry, groundMaterial)
  ground.receiveShadow = true
  scene.add(ground)

  const blooms: THREE.Mesh[] = []
  // Reeds: clumps of curved blades round the clearing, so the ground is not bare and the
  // plants have something to stand taller than. Lab dressing, one instanced draw.
  {
    const blade = new THREE.PlaneGeometry(0.07, 1, 1, 5)
    blade.translate(0, 0.5, 0)
    const bp = blade.getAttribute('position') as THREE.BufferAttribute
    for (let i = 0; i < bp.count; i++) { const h = bp.getY(i); bp.setX(i, bp.getX(i) * (1 - h * h * 0.9)); bp.setZ(i, 0.28 * h * h) }
    blade.computeVertexNormals()
    const reedMaterial = new THREE.MeshStandardNodeMaterial({ side: THREE.DoubleSide, roughness: 0.7 })
    reedMaterial.colorNode = mix(c(0x24361a), c(0x86a83c), (uv() as N).y)
    const random = rng(77), places: THREE.Matrix4[] = []
    const spot = new THREE.Object3D()
    const keepOut: [number, number, number][] = [[-5.7, 0, 2.3], [-0.9, 0.2, 2.3], [4.4, -0.2, 2.3], [0, 0, 2.3], [-4.6, 0, 2.3], [4.6, 0, 2.3], [-3.0, 3.2, 2.6]]
    for (let k = 0; k < 420; k++) {
      const a = random() * Math.PI * 2, r = 2.5 + Math.pow(random(), 0.7) * 42
      const cx = Math.cos(a) * r, cz = Math.sin(a) * r - 6
      if (keepOut.some(([x, z, d]) => Math.hypot(cx - x, cz - z) < d)) continue
      if (hasPond && Math.hypot(cx - POND.x, cz - POND.z) < POND_R + 0.6) continue
      const tall = 0.5 + 1.1 * random() * random()
      for (let b = 0; b < 9; b++) {
        const x = cx + (random() - 0.5) * 0.5, z = cz + (random() - 0.5) * 0.5
        spot.position.set(x, groundHeight(x, z) - 0.03, z)
        spot.rotation.set(0, random() * Math.PI * 2, 0)
        spot.scale.set(1 + random(), tall * (0.6 + 0.6 * random()), 0.6 + 1.2 * random())
        spot.updateMatrix()
        places.push(spot.matrix.clone())
      }
    }
    const reeds = new THREE.InstancedMesh(blade, reedMaterial, places.length)
    places.forEach((m, i) => reeds.setMatrixAt(i, m))
    reeds.castShadow = reeds.receiveShadow = true
    reeds.frustumCulled = false
    scene.add(reeds)
  }

  // ---- Plants ----
  const plant = (level: BloomLevel, x: number, z: number, open: number, phase: number, yaw = 0, scale = 1) => {
    const mesh = new THREE.Mesh(grown[level].geometry, material)
    mesh.position.set(x, groundHeight(x, z) - 0.02, z)
    mesh.rotation.y = yaw
    mesh.scale.setScalar(scale)
    mesh.userData.bloomOpen = open
    mesh.userData.bloomPhase = phase
    mesh.castShadow = mesh.receiveShadow = true
    mesh.frustumCulled = false
    scene.add(mesh)
    blooms.push(mesh)
    return mesh
  }
  const camera = new THREE.PerspectiveCamera(36, innerWidth / innerHeight, 0.1, 2500)
  const target = new THREE.Vector3(0, 2.2, 0)
  let lotusTriangles = 0, lotusDraws = 0
  let heartLight: THREE.PointLight | null = null
  const motes: { sprite: THREE.Sprite; home: THREE.Vector3; seed: number }[] = []

  if (view === 'day') {
    plant('hero', -5.7, 0, 0, 0.4, 0.3)
    plant('hero', -0.9, 0.2, 0.5, 2.1, 1.1)
    plant('hero', 4.4, -0.2, 1, 4.0, 2.0)
    camera.position.set(0, 3.7, 14.6)
    target.set(0, 2.05, 0)
  } else if (view === 'closeup') {
    plant('hero', 0, 0, 1, 4.0, 0.2)
    camera.fov = 40
    camera.position.set(3.0, 4.7, 3.9)
    target.set(0.2, 2.3, 0)
  } else if (view === 'levels') {
    plant('hero', -4.6, 0, 1, 1, 0.2)
    plant('mid', 0, 0, 1, 1, 0.2)
    plant('far', 4.6, 0, 1, 1, 0.2)
    camera.position.set(0, 2.6, 15)
    target.set(0, 2.1, 0)
  } else {
    plant('hero', 0, 0, view === 'motion' ? 0 : 1, 4.0, 0.2)
    if (view === 'dusk') {
      plant('mid', -9.5, -4.5, 0.55, 1.3, 1.0, 0.92)
      plant('mid', 7.5, -11, 0, 2.6, 2.2, 1.05)
      plant('far', -16, -24, 1, 5.2, 0.4, 1.1)
      plant('far', 3, -34, 0.4, 0.7, 1.9)
      plant('far', 21, -27, 1, 3.3, 2.7, 0.9)
    }
    // The pond: dark still water, lotus and their pads.
    const water = new THREE.Mesh(new THREE.CircleGeometry(POND_R + 1.4, 64), new THREE.MeshStandardNodeMaterial({ color: 0x04100d, roughness: 0.04, metalness: 0 }))
    water.rotation.x = -Math.PI / 2
    water.position.set(POND.x, -0.3, POND.z)
    scene.add(water)
    const lotus = growLotus('hero', 3, 6)
    const lotusMaterial = starBloomMaterial(atlas, lotus.table, LOTUS_LOOK)
    for (const [dx, dz, open, phase, yaw, s] of [[-1.6, -1.2, 1, 1.0, 0.2, 1.25], [1.3, 0.6, 0.85, 3.1, 2.4, 1.0], [-0.4, 2.3, 0.35, 5.0, 4.1, 0.85]] as const) {
      const mesh = new THREE.Mesh(lotus.geometry, lotusMaterial)
      mesh.position.set(POND.x + dx, -0.3, POND.z + dz)
      mesh.rotation.y = yaw
      mesh.scale.setScalar(s)
      mesh.userData.bloomOpen = open
      mesh.userData.bloomPhase = phase
      mesh.frustumCulled = false
      mesh.castShadow = mesh.receiveShadow = true
      scene.add(mesh)
      lotusDraws++
      const lamp = new THREE.PointLight(LOTUS_LOOK.light, 1.6 * open, 6, 2)
      lamp.position.set(POND.x + dx, 0.25, POND.z + dz)
      scene.add(lamp)
    }
    lotusTriangles = lotus.triangles
    // The heart's light is warm and pale, so the petals keep their own colour after dark.
    heartLight = new THREE.PointLight(0xffeedd, 7, 16, 2)
    heartLight.position.set(0, 2.6, 0)
    scene.add(heartLight)
    // Pollen adrift: a few soft sparks round the bloom and over the water.
    const random = rng(41)
    const moteMaterial = new THREE.SpriteNodeMaterial({ transparent: true, blending: THREE.AdditiveBlending, depthWrite: false })
    const fall = smoothstep(0.5, 0, (uv() as N).sub(0.5).length())
    const moteColour = new THREE.Color(STAR_BLOOM_LOOK.light)
    moteMaterial.colorNode = vec3(moteColour.r, moteColour.g, moteColour.b).mul(fall.mul(fall)).mul(2.2)
    moteMaterial.opacityNode = fall
    for (let i = 0; i < 70; i++) {
      const sprite = new THREE.Sprite(moteMaterial)
      const overWater = i % 3 === 0
      const a = random() * Math.PI * 2, r = overWater ? random() * POND_R : 0.8 + random() * 5.5
      const home = overWater ? new THREE.Vector3(POND.x + Math.cos(a) * r, 0.2 + random() * 1.4, POND.z + Math.sin(a) * r) : new THREE.Vector3(Math.cos(a) * r, 0.5 + random() * 4.2, Math.sin(a) * r)
      sprite.scale.setScalar(0.05 + 0.07 * random())
      scene.add(sprite)
      motes.push({ sprite, home, seed: random() * 40 })
    }
    if (view === 'motion') {
      camera.fov = 38
    } else {
      camera.fov = 40
      camera.position.set(-3.6, 4.4, 9.8)
      target.set(1.5, 1.7, 0.8)
    }
  }

  // A buggy for scale, built by the game's own generator. Optional: ?buggy=0.
  if (view === 'day' && q.get('buggy') !== '0') {
    try {
      const [{ MiraBuggySkin }, { params }, { vehicleShading }] = await Promise.all([import('../../../vehicles/skins/index'), import('../../../../shared/params'), import('../../../core/quality')])
      params.set(vehicleShading.def.id, 3)
      const skin = new MiraBuggySkin()
      skin.setColors(0xe96d26, 0xffb94a)
      await skin.ready
      skin.object.position.set(-3.0, groundHeight(-3.0, 3.2) + 0.65, 3.2)
      skin.object.rotation.y = -0.55
      skin.object.traverse(o => { o.castShadow = true })
      scene.add(skin.object)
    } catch (error) {
      console.warn('star-bloom lab: no buggy for scale', error)
    }
  }

  // ---- Frames ----
  const sceneColour = pass(scene, camera)
  const pipeline = dark ? new THREE.RenderPipeline(renderer, (sceneColour as N).add(bloom(sceneColour as N, 0.36, 0.5, 0.85))) : null
  const openOverride = q.has('open') ? Number(q.get('open')) : null
  const ease = (a: number, b: number, x: number) => { const k = Math.min(1, Math.max(0, (x - a) / (b - a))); return k * k * (3 - 2 * k) }
  const draw = async (t: number) => {
    BLOOM_LIGHT.time.value = t
    if (view === 'motion') {
      // Five seconds: the bud breathes, opens from 0.4 s to 4.2 s, and the stamens sway on.
      blooms[0].userData.bloomOpen = openOverride ?? ease(0.4, 4.2, t)
      const turn = -0.42 + 0.3 * ease(0, 5, t)
      camera.position.set(Math.sin(turn) * 8.2, 3.1 + 0.6 * ease(0, 5, t), Math.cos(turn) * 8.2)
      target.set(0, 2.55, 0)
    } else if (openOverride !== null) for (const b of blooms) b.userData.bloomOpen = openOverride
    if (heartLight) heartLight.intensity = (view === 'dusk' ? 5 : 7) * BLOOM_LIGHT.night.value * (0.25 + 0.75 * Number(blooms[0].userData.bloomOpen)) * (0.85 + 0.15 * Math.sin(t * 1.5 + 4))
    for (const m of motes) {
      m.sprite.position.set(m.home.x + 0.35 * Math.sin(t * 0.31 + m.seed), m.home.y + 0.25 * Math.sin(t * 0.23 + m.seed * 1.7) + 0.02 * t, m.home.z + 0.35 * Math.cos(t * 0.27 + m.seed * 0.6))
    }
    camera.lookAt(target)
    camera.updateProjectionMatrix()
    if (pipeline) await pipeline.renderAsync(); else await renderer.renderAsync(scene, camera)
  }
  addEventListener('resize', () => {
    camera.aspect = innerWidth / innerHeight
    renderer.setSize(innerWidth, innerHeight)
  })
  const startT = Number(q.get('t') ?? 2)
  await draw(startT)
  await draw(startT)
  const info = renderer.info.render as unknown as { drawCalls: number; triangles: number }
  ;(window as unknown as { __starBloomFrame: unknown }).__starBloomFrame = draw
  ;(window as unknown as { __starBloom: unknown }).__starBloom = {
    view, triangles: { hero: grown.hero.triangles, mid: grown.mid.triangles, far: grown.far.triangles, lotusWithPads: lotusTriangles },
    drawsPerBloom: 1, materials: 1 + (lotusDraws ? 1 : 0), poseRows: grown.hero.table.length,
    atlas: { width: BLOOM_ATLAS_W, height: BLOOM_ATLAS_H, bytesWithMips: bloomAtlasBytes(levels), bitmapsShipped: 0 },
    frame: { drawCalls: info.drawCalls, triangles: info.triangles, blooms: blooms.length, lotus: lotusDraws },
    ms: { atlasPaint: Math.round(atlasMs), growThreeLevels: Math.round(growMs) },
  }
  if (q.has('live')) {
    const began = performance.now()
    renderer.setAnimationLoop(() => { void draw(startT + (performance.now() - began) / 1000) })
  }
}

main()
