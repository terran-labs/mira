/**
 * Isolated WebGPU Studio / In-Biome Preview Lab for the Tropic & Mire Vegetation Study (#802).
 *
 * Completely untouched by ordinary play (mirrors `coniferLab.ts`). Renders high-res WebGPU
 * beauty shots, multi-phase animated Star-Bloom studies, and deterministic frame sequences
 * for motion clips, while measuring exact triangle counts, draw calls, atlas memory, and
 * hemi-octahedral impostor readiness.
 *
 *   /veg-study-lab.html?shot=tropic-grove|tropic-lotus|mire-star-day|mire-star-dusk|mire-grove|mire-star-motion
 */
import * as THREE from 'three/webgpu'
import {
  Fn,
  cameraPosition,
  cos,
  float,
  mix,
  normalize,
  positionLocal,
  positionWorld,
  pow,
  sin,
  smoothstep,
  vec3,
  vertexColor,
} from 'three/tsl'
import { bakeImpostors } from '../conifers/coniferImpostor'
import { MiraBuggySkin } from '../../../vehicles/skins/MiraBuggySkin'
import {
  buildVegAtlas,
  createStarBloomMaterial,
  createVegMaterial,
  createVegUniforms,
  type FloatUniform,
} from './vegMaterial'
import { triangleCount } from './meshBuilder'
import {
  buildCretaceousPalm,
  buildGiantTreeFern,
  buildTropicLilyPad,
  buildTropicLotus,
} from './tropicSpecies'
import {
  buildAlienStarBloom,
  buildMireFantasyLotus,
  buildMireHorsetailCycad,
  buildMireJurassicFern,
  buildMireLilyPad,
} from './mireSpecies'

type ShotName =
  | 'tropic-grove'
  | 'tropic-lotus'
  | 'mire-star-day'
  | 'mire-star-dusk'
  | 'mire-grove'
  | 'mire-star-motion'

const q = new URLSearchParams(location.search)
const shot = (q.get('shot') ?? 'tropic-grove') as ShotName
const atlasRes = Number(q.get('res') ?? 2) // Default res=2 (2048x2048) for crisp close-up study inspection; res=1 is 1024x1024 runtime default
const checkImpostors = q.has('impostors')

/** Procedural gradient sky dome with sun/moon glow disc so reflections and horizons look authentically Mira. */
function buildSkyDome(opts: {
  zenith: THREE.Color
  horizon: THREE.Color
  ground: THREE.Color
  sunDir: THREE.Vector3
  sunColor: THREE.Color
  sunGlow: number
}): THREE.Mesh {
  const mat = new THREE.MeshBasicNodeMaterial({ side: THREE.BackSide, depthWrite: false })
  const zCol = vec3(opts.zenith.r, opts.zenith.g, opts.zenith.b)
  const hCol = vec3(opts.horizon.r, opts.horizon.g, opts.horizon.b)
  const gCol = vec3(opts.ground.r, opts.ground.g, opts.ground.b)
  const sDir = vec3(opts.sunDir.x, opts.sunDir.y, opts.sunDir.z)
  const sCol = vec3(opts.sunColor.r, opts.sunColor.g, opts.sunColor.b)
  const glowAmt = float(opts.sunGlow)

  mat.colorNode = Fn(() => {
    const d = normalize(positionLocal)
    const up = d.y.clamp(0, 1)
    const sky = mix(hCol, zCol, pow(up, float(0.58)))
    const base = mix(gCol, sky, smoothstep(-0.08, 0.04, d.y))
    const sunDot = d.dot(sDir).clamp(0, 1)
    const halo = pow(sunDot, float(18)).mul(0.32).add(pow(sunDot, float(260)).mul(1.8))
    return base.add(sCol.mul(halo).mul(glowAmt))
  })()

  const dome = new THREE.Mesh(new THREE.SphereGeometry(650, 32, 20), mat)
  dome.name = 'Study sky dome'
  return dome
}

/** Procedural animated TSL water plane with Fresnel sky reflection, ripples, and subtle sun/bio shimmer. */
function buildWaterPlane(
  timeU: FloatUniform,
  opts: {
    shallow: THREE.Color
    deep: THREE.Color
    skyRefl: THREE.Color
    sunDir: THREE.Vector3
    sunColor: THREE.Color
    rippleAmp: number
    bioGlow?: THREE.Color
  },
): THREE.Mesh {
  const mat = new THREE.MeshStandardNodeMaterial({
    roughness: 0.11,
    metalness: 0.05,
    transparent: true,
  })
  const cShallow = vec3(opts.shallow.r, opts.shallow.g, opts.shallow.b)
  const cDeep = vec3(opts.deep.r, opts.deep.g, opts.deep.b)
  const cSky = vec3(opts.skyRefl.r, opts.skyRefl.g, opts.skyRefl.b)
  const sDir = vec3(opts.sunDir.x, opts.sunDir.y, opts.sunDir.z)
  const sCol = vec3(opts.sunColor.r, opts.sunColor.g, opts.sunColor.b)
  const amp = float(opts.rippleAmp)

  mat.colorNode = Fn(() => {
    const wp = positionWorld
    const w1 = sin(wp.x.mul(1.7).add(timeU.mul(1.4))).mul(cos(wp.z.mul(1.4).sub(timeU.mul(1.1))))
    const w2 = sin(wp.x.mul(3.9).sub(wp.z.mul(2.8)).add(timeU.mul(2.1)))
    const ripple = w1.mul(0.6).add(w2.mul(0.4))
    const viewDir = normalize(cameraPosition.sub(wp))
    const nPerturb = normalize(vec3(ripple.mul(amp), float(1.0), w2.mul(amp)))
    const ndv = nPerturb.dot(viewDir).clamp(0, 1)
    const fresnel = pow(float(1).sub(ndv), float(3.4)).mul(0.82).add(0.08)
    // Shallow near shore (dist < 14), deeper further out + gentle caustic tint
    const caustics = pow(sin(wp.x.mul(2.8).add(w1)).mul(cos(wp.z.mul(2.6).sub(w2))).mul(0.5).add(0.5), float(3.0))
    const dist = wp.xz.length()
    const base = mix(cShallow, cDeep, smoothstep(4, 34, dist)).add(cShallow.mul(caustics).mul(0.18))
    // Crisp specular sun sparkle on ripples
    const halfVec = normalize(sDir.add(viewDir))
    const spec = pow(nPerturb.dot(halfVec).clamp(0, 1), float(140)).mul(1.5)
    let col = mix(base, cSky, fresnel).add(sCol.mul(spec))
    if (opts.bioGlow) {
      const bCol = vec3(opts.bioGlow.r, opts.bioGlow.g, opts.bioGlow.b)
      const glowPool = float(1).sub(smoothstep(1.5, 11.0, wp.xz.length()))
      col = col.add(bCol.mul(glowPool).mul(0.26).mul(float(0.85).add(ripple.mul(0.15))))
    }
    return col
  })()

  mat.opacityNode = float(0.92)
  const geo = new THREE.PlaneGeometry(520, 520, 1, 1)
  geo.rotateX(-Math.PI / 2)
  const mesh = new THREE.Mesh(geo, mat)
  mesh.receiveShadow = true
  mesh.name = 'Study water'
  return mesh
}

/** Sculpted gentle coastal island or mossy Mire bank mesh with procedural TSL micro-texture detail. */
function buildTerrainBank(
  heightAt: (x: number, z: number) => number,
  colorAt: (x: number, y: number, z: number) => [number, number, number],
  size = 110,
  segs = 128,
): THREE.Mesh {
  const geo = new THREE.PlaneGeometry(size, size, segs, segs)
  geo.rotateX(-Math.PI / 2)
  const pos = geo.getAttribute('position') as THREE.BufferAttribute
  const colors = new Float32Array(pos.count * 3)
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i)
    const z = pos.getZ(i)
    const y = heightAt(x, z)
    pos.setY(i, y)
    const [r, g, b] = colorAt(x, y, z)
    colors[i * 3] = r
    colors[i * 3 + 1] = g
    colors[i * 3 + 2] = b
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3))
  geo.computeVertexNormals()
  const mat = new THREE.MeshStandardNodeMaterial({
    vertexColors: true,
    roughness: 0.88,
    metalness: 0.0,
  })
  // Multi-scale procedural ground detail & wet shoreline darkening (Mira wet-shore style)
  mat.colorNode = Fn(() => {
    const wp = positionWorld
    const m1 = sin(wp.x.mul(1.8).add(sin(wp.z.mul(1.4)))).mul(cos(wp.z.mul(2.1).sub(wp.x.mul(0.7))))
    const m2 = sin(wp.x.mul(7.3).add(wp.z.mul(6.1))).mul(cos(wp.z.mul(8.9).sub(wp.x.mul(5.4))))
    const grain = float(0.9).add(m1.mul(0.09)).add(m2.mul(0.045))
    const wet = float(1).sub(smoothstep(0.0, 0.42, wp.y)).mul(smoothstep(-0.25, 0.04, wp.y))
    const base = vertexColor().mul(grain)
    return mix(base, base.mul(0.62), wet)
  })()
  const mesh = new THREE.Mesh(geo, mat)
  mesh.receiveShadow = true
  mesh.castShadow = false
  return mesh
}

/** Drop a real Mira Buggy mesh cleanly on all 4 wheels at (x, z) for genuine monumental scale reference. */
async function placeMiraBuggy(
  scene: THREE.Scene,
  x: number,
  groundY: number,
  z: number,
  yaw: number,
): Promise<THREE.Object3D> {
  const skin = new MiraBuggySkin()
  await skin.ready
  skin.object.visible = true
  // Force all 4 off-road wheels & suspension arms to their exact rest hubs
  for (let i = 0; i < 4; i++) {
    const wx = i % 2 ? 1.1 : -1.1
    const wz = i < 2 ? -1.3 : 1.3
    skin.setWheel(i, new THREE.Vector3(wx, -0.2, wz), i < 2 ? 0.14 : 0, 0, true)
  }
  skin.object.rotation.y = yaw
  // Wheel hub rests at local y = -0.20, tyre radius = 0.52 -> tyre bottom at local y = -0.72
  skin.object.position.set(x, groundY + 0.72, z)
  skin.object.updateMatrixWorld(true)
  scene.add(skin.object)
  return skin.object
}

/** Floating luminous wetland spore motes for Mire dusk atmosphere. */
function buildBioluminescentMotes(
  scene: THREE.Scene,
  timeU: FloatUniform,
  center: THREE.Vector3,
  count: number,
): void {
  const geo = new THREE.BufferGeometry()
  const pos = new Float32Array(count * 3)
  const phases = new Float32Array(count)
  let s = 80299
  const rand = () => {
    s = (s * 1664525 + 1013904223) >>> 0
    return s / 4294967296
  }
  for (let i = 0; i < count; i++) {
    const a = rand() * Math.PI * 2
    const r = 1.0 + Math.sqrt(rand()) * 11.5
    pos[i * 3] = center.x + Math.cos(a) * r
    pos[i * 3 + 1] = center.y + 0.35 + rand() * 4.4
    pos[i * 3 + 2] = center.z + Math.sin(a) * r
    phases[i] = rand() * Math.PI * 2
  }
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3))
  geo.setAttribute('phase', new THREE.BufferAttribute(phases, 1))
  const mat = new THREE.PointsNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending })
  mat.size = 5.5
  mat.colorNode = Fn(() => {
    const p = positionLocal
    const shimmer = sin(timeU.mul(2.1).add(p.x.mul(1.7)).add(p.z.mul(1.3))).mul(0.4).add(0.6)
    return vec3(0.42, 1.0, 0.94).mul(shimmer).mul(1.5)
  })()
  const pts = new THREE.Points(geo, mat)
  scene.add(pts)
}

async function main() {
  const renderer = new THREE.WebGPURenderer({ antialias: true, forceWebGL: q.has('webgl') })
  renderer.setPixelRatio(1)
  renderer.setSize(innerWidth, innerHeight)
  renderer.toneMapping = THREE.ACESFilmicToneMapping
  renderer.toneMappingExposure = shot === 'mire-star-dusk' || shot === 'mire-star-motion' ? 1.12 : 1.04
  renderer.shadowMap.enabled = true
  renderer.shadowMap.type = THREE.PCFSoftShadowMap
  document.body.appendChild(renderer.domElement)
  await renderer.init()

  const scene = new THREE.Scene()
  const uniforms = createVegUniforms()
  const isTropic = shot === 'tropic-grove' || shot === 'tropic-lotus'

  // Build only the needed biome atlas (or both when reporting full metrics)
  const tropicAtlas = isTropic || checkImpostors ? buildVegAtlas('tropic', atlasRes) : null
  const mireAtlas = !isTropic || checkImpostors ? buildVegAtlas('mire', atlasRes) : null
  const runtimeTropicBytes = Math.round((1024 * 1024 * 4 * 4) / 3) // exact res=1 1024x1024 mip chain = 5.33 MiB
  const runtimeMireBytes = runtimeTropicBytes

  const camera = new THREE.PerspectiveCamera(44, innerWidth / innerHeight, 0.1, 1400)

  // Lighting rig
  const sun = new THREE.DirectionalLight(0xffffff, 3.0)
  sun.castShadow = true
  sun.shadow.mapSize.set(4096, 4096)
  sun.shadow.bias = -0.0004
  sun.shadow.normalBias = 0.045
  const sunCam = sun.shadow.camera as THREE.OrthographicCamera
  sunCam.left = sunCam.bottom = -28
  sunCam.right = sunCam.top = 28
  sunCam.near = 2
  sunCam.far = 160
  sunCam.updateProjectionMatrix()

  const hemi = new THREE.HemisphereLight(0xbce2ff, 0x3b4d38, 1.0)
  scene.add(sun, sun.target, hemi)

  // Species geometry cache for accurate telemetry
  const speciesStats: Record<string, { heroTriangles: number; midTriangles: number }> = {}
  const recordSpecies = (name: string, heroG: THREE.BufferGeometry, midG: THREE.BufferGeometry) => {
    speciesStats[name] = {
      heroTriangles: Math.round(triangleCount(heroG)),
      midTriangles: Math.round(triangleCount(midG)),
    }
  }

  let drawCalls = 0
  let bloomHeartLight: THREE.PointLight | null = null
  let motionCameraCenter = new THREE.Vector3(0, 2.05, 0)

  const addMesh = (
    geo: THREE.BufferGeometry,
    mat: THREE.Material,
    x: number,
    y: number,
    z: number,
    yaw = 0,
    scale = 1,
    castShadow = true,
  ) => {
    const m = new THREE.Mesh(geo, mat)
    m.position.set(x, y, z)
    m.rotation.y = yaw
    m.scale.setScalar(scale)
    m.castShadow = castShadow
    m.receiveShadow = true
    scene.add(m)
    drawCalls++
    return m
  }

  // =========================================================================
  // SCENE 1: TROPIC GROVE (Giant Tree Ferns + Cretaceous Palms + Mira Buggy)
  // =========================================================================
  if (shot === 'tropic-grove') {
    const sunDir = new THREE.Vector3(0.58, 0.62, 0.52).normalize()
    sun.color.setHex(0xfff2d6)
    sun.intensity = 3.35
    sun.position.copy(sunDir).multiplyScalar(65)
    hemi.color.setHex(0xbbe8ff)
    hemi.groundColor.setHex(0x5d7048)
    hemi.intensity = 1.05
    scene.fog = new THREE.FogExp2(0xb8e6f2, 0.0042)

    scene.add(
      buildSkyDome({
        zenith: new THREE.Color(0x2884d8),
        horizon: new THREE.Color(0xbceefa),
        ground: new THREE.Color(0x4cb8be),
        sunDir,
        sunColor: new THREE.Color(0xfff5d4),
        sunGlow: 1.0,
      }),
    )

    // Coastal island sandbank curving smoothly into sparkling turquoise lagoon on the right & foreground-right
    const groundY = (x: number, z: number) => {
      const coast = x * 0.62 + z * 0.34
      return Math.max(-1.6, 0.95 - 0.16 * coast + 0.24 * Math.sin(x * 0.18) * Math.cos(z * 0.16))
    }
    scene.add(
      buildTerrainBank(groundY, (x, y, z) => {
        const n = 0.5 + 0.5 * Math.sin(x * 0.7) * Math.cos(z * 0.65)
        if (y < 0.36) return [0.78 + 0.06 * n, 0.72 + 0.05 * n, 0.52 + 0.04 * n] // warm coral beach sand
        if (y < 0.85) return [0.46 + 0.08 * n, 0.62 + 0.08 * n, 0.32] // coastal grass-sand transition
        return [0.2 + 0.08 * n, 0.44 + 0.1 * n, 0.17] // lush emerald island meadow
      }),
    )
    scene.add(
      buildWaterPlane(uniforms.time, {
        shallow: new THREE.Color(0x1cd4c8),
        deep: new THREE.Color(0x0a7b9e),
        skyRefl: new THREE.Color(0x9ce8f8),
        sunDir,
        sunColor: new THREE.Color(0xfff4d6),
        rippleAmp: 0.042,
      }),
    )

    const landMat = createVegMaterial(tropicAtlas!.texture, { biome: 'tropic', uniforms, roughness: 0.54 })
    const waterMat = createVegMaterial(tropicAtlas!.texture, {
      biome: 'tropic',
      uniforms,
      roughness: 0.32,
      barkRelief: 0,
      waterBob: true,
    })

    const fernHero1 = buildGiantTreeFern(101, 'hero', 7.2)
    const fernHero2 = buildGiantTreeFern(202, 'hero', 5.8)
    const fernMid = buildGiantTreeFern(101, 'mid', 7.2)
    const palmHero1 = buildCretaceousPalm(303, 'hero', 8.4)
    const palmHero2 = buildCretaceousPalm(404, 'hero', 7.2)
    const palmMid = buildCretaceousPalm(303, 'mid', 8.4)
    const padHero = buildTropicLilyPad(505, 2.2, 'hero')
    const padMid = buildTropicLilyPad(505, 2.2, 'mid')
    const lotusHero = buildTropicLotus(606, 'natural', 'hero')
    const lotusMid = buildTropicLotus(606, 'natural', 'mid')

    recordSpecies('giant-tree-fern', fernHero1, fernMid)
    recordSpecies('cretaceous-palm', palmHero1, palmMid)
    recordSpecies('tropic-lilypad', padHero, padMid)
    recordSpecies('tropic-lotus-natural', lotusHero, lotusMid)

    // Left & mid-left towering Giant Tree Ferns (spaced cleanly so every sweeping crown reads in full!)
    addMesh(fernHero1, landMat, -7.2, groundY(-7.2, -1.6), -1.6, 0.4, 1.0)
    addMesh(fernHero2, landMat, -11.4, groundY(-11.4, 2.2), 2.2, 1.9, 0.96)
    addMesh(fernHero2, landMat, -3.2, groundY(-3.2, -5.6), -5.6, 3.1, 1.06)
    addMesh(fernMid, landMat, -13.5, groundY(-13.5, -7.5), -7.5, 0.9, 0.95)

    // Right-center & lagoon-edge sweeping Cretaceous Coastal Palms (well separated, zero trunk crossing!)
    addMesh(palmHero1, landMat, 2.8, groundY(2.8, -2.8), -2.8, 2.85, 0.98)
    addMesh(palmHero2, landMat, 7.6, groundY(7.6, -6.2), -6.2, 0.85, 1.02)
    addMesh(palmHero2, landMat, -0.5, groundY(-0.5, -9.8), -9.8, 4.3, 0.94)

    // Sparkling turquoise lagoon foreground-right with Victoria lily pads & lotus floating cleanly on open water
    addMesh(padHero, waterMat, 10.6, 0.01, 5.8, 0.8, 0.96, false)
    addMesh(padHero, waterMat, 13.0, 0.01, 3.0, 2.6, 0.82, false)
    addMesh(lotusHero, waterMat, 11.7, 0.02, 4.4, 0.3, 1.45, false)

    // Real Mira Buggy on all 4 wheels on the coastal sandbank for true scale comparison
    await placeMiraBuggy(scene, -1.4, groundY(-1.4, 3.8), 3.8, 0.68)

    camera.fov = 48
    camera.updateProjectionMatrix()
    camera.position.set(1.4, 4.4, 22.8)
    camera.lookAt(-0.4, 4.2, -2.5)
  }

  // =========================================================================
  // SCENE 2: TROPIC LOTUS & VICTORIA LILY PADS CLOSE-UP
  // =========================================================================
  if (shot === 'tropic-lotus') {
    const sunDir = new THREE.Vector3(-0.42, 0.66, -0.62).normalize()
    sun.color.setHex(0xfff5dc)
    sun.intensity = 3.25
    sun.position.copy(sunDir).multiplyScalar(55)
    hemi.color.setHex(0xc4ecff)
    hemi.groundColor.setHex(0x288488)
    hemi.intensity = 1.12
    scene.fog = new THREE.FogExp2(0xbcecf5, 0.0065)

    scene.add(
      buildSkyDome({
        zenith: new THREE.Color(0x2888dc),
        horizon: new THREE.Color(0xc4f2fc),
        ground: new THREE.Color(0x32b8ba),
        sunDir,
        sunColor: new THREE.Color(0xfff6db),
        sunGlow: 0.95,
      }),
    )

    // Shallow sunlit coral lagoon bed visible slightly beneath turquoise water + far palm backdrop
    scene.add(
      buildTerrainBank(
        (x, z) => (z < -12 ? -0.4 + (-12 - z) * 0.22 + 0.3 * Math.sin(x * 0.3) : -0.95),
        (_x, y) => (y > 0.2 ? [0.3, 0.54, 0.24] : [0.72, 0.82, 0.72]),
      ),
    )
    scene.add(
      buildWaterPlane(uniforms.time, {
        shallow: new THREE.Color(0x1ad6ca),
        deep: new THREE.Color(0x0d88a8),
        skyRefl: new THREE.Color(0xa6ecfa),
        sunDir,
        sunColor: new THREE.Color(0xfff6de),
        rippleAmp: 0.032,
      }),
    )

    const waterMat = createVegMaterial(tropicAtlas!.texture, {
      biome: 'tropic',
      uniforms,
      roughness: 0.3,
      barkRelief: 0,
      emissiveColor: [1.0, 0.84, 0.36],
      waterBob: true,
    })
    const landMat = createVegMaterial(tropicAtlas!.texture, { biome: 'tropic', uniforms, roughness: 0.56 })

    const padLarge = buildTropicLilyPad(701, 3.2, 'hero')
    const padMed = buildTropicLilyPad(702, 2.1, 'hero')
    const padSmall = buildTropicLilyPad(703, 1.55, 'hero')
    const padMid = buildTropicLilyPad(701, 3.2, 'mid')
    const lotusNatural = buildTropicLotus(711, 'natural', 'hero')
    const lotusNaturalMid = buildTropicLotus(711, 'natural', 'mid')
    const lotusFantasy = buildTropicLotus(721, 'fantasy', 'hero')
    const lotusFantasyMid = buildTropicLotus(721, 'fantasy', 'mid')

    recordSpecies('tropic-lilypad-3m', padLarge, padMid)
    recordSpecies('tropic-lotus-natural', lotusNatural, lotusNaturalMid)
    recordSpecies('tropic-lotus-fantasy', lotusFantasy, lotusFantasyMid)

    // Giant Victoria floating lily pads arranged artfully across sparkling turquoise water
    addMesh(padLarge, waterMat, 1.8, 0.01, -0.5, 2.3, 1.0, false)
    addMesh(padMed, waterMat, -2.0, 0.01, 1.15, 0.55, 1.0, false)
    addMesh(padSmall, waterMat, -0.45, 0.01, 2.65, 4.1, 0.96, false)
    addMesh(padMed, waterMat, -3.7, 0.01, -1.7, 3.5, 1.08, false)
    addMesh(padSmall, waterMat, 3.9, 0.01, 1.85, 1.2, 1.05, false)

    // Oversized Fantasy Lotus crowns (hero centerpiece right & mid-back)
    addMesh(lotusFantasy, waterMat, 0.65, 0.02, 0.35, 0.4, 0.98)
    addMesh(lotusFantasy, waterMat, -2.15, 0.02, -1.95, 2.1, 0.86)

    // Photorealistic Natural Lotus blossoms nestled beside the foreground-left lily pads
    addMesh(lotusNatural, waterMat, -1.42, 0.02, 2.18, 1.1, 1.15)
    addMesh(lotusNatural, waterMat, -2.65, 0.02, 2.38, 2.7, 0.95)
    addMesh(lotusNatural, waterMat, 1.72, 0.02, 2.25, 0.3, 1.05)

    // Distant Tropic tree ferns & palms framing the far islet completely in frame
    const bgFern = buildGiantTreeFern(801, 'mid', 5.2)
    const bgPalm = buildCretaceousPalm(802, 'mid', 6.0)
    addMesh(bgFern, landMat, -13.5, 0.2, -32.0, 0.4, 0.88)
    addMesh(bgPalm, landMat, 12.2, 0.2, -34.0, 2.4, 0.88)
    addMesh(bgFern, landMat, -1.5, 0.2, -38.0, 1.3, 0.84)

    camera.position.set(-0.35, 2.65, 6.95)
    camera.lookAt(0.05, 0.24, -0.35)
  }

  // =========================================================================
  // SCENE 3: MIRE ALIEN STAR-BLOOM — DAYLIGHT MULTI-PHASE STUDY + BUGGY SCALE
  // =========================================================================
  if (shot === 'mire-star-day') {
    const sunDir = new THREE.Vector3(0.55, 0.56, 0.62).normalize()
    sun.color.setHex(0xf2ffe8)
    sun.intensity = 3.1
    sun.position.copy(sunDir).multiplyScalar(60)
    hemi.color.setHex(0xb4e0d8)
    hemi.groundColor.setHex(0x284032)
    hemi.intensity = 1.08
    scene.fog = new THREE.FogExp2(0x98bfb8, 0.0085)

    scene.add(
      buildSkyDome({
        zenith: new THREE.Color(0x3a707a),
        horizon: new THREE.Color(0xb2d8cf),
        ground: new THREE.Color(0x223c34),
        sunDir,
        sunColor: new THREE.Color(0xfff7dc),
        sunGlow: 0.78,
      }),
    )

    const groundY = (x: number, z: number) => {
      const bank = 0.55 - 0.04 * z + 0.14 * Math.sin(x * 0.32) * Math.cos(z * 0.28)
      return z > 7.5 ? Math.max(-0.8, bank - (z - 7.5) * 0.25) : bank
    }
    scene.add(
      buildTerrainBank(groundY, (x, y, z) => {
        const n = 0.5 + 0.5 * Math.sin(x * 0.85) * Math.cos(z * 0.75)
        return [0.14 + 0.05 * n, 0.28 + 0.11 * n + 0.05 * Math.max(0, y), 0.18 + 0.06 * n]
      }),
    )
    scene.add(
      buildWaterPlane(uniforms.time, {
        shallow: new THREE.Color(0x164a42),
        deep: new THREE.Color(0x0b2626),
        skyRefl: new THREE.Color(0x88beb8),
        sunDir,
        sunColor: new THREE.Color(0xe8fff4),
        rippleAmp: 0.018,
      }),
    )

    const mireLandMat = createVegMaterial(mireAtlas!.texture, { biome: 'mire', uniforms, roughness: 0.48 })
    const starClosedMat = createStarBloomMaterial(mireAtlas!.texture, uniforms, 0.02)
    const starMidMat = createStarBloomMaterial(mireAtlas!.texture, uniforms, 0.46)
    const starOpenMat = createStarBloomMaterial(mireAtlas!.texture, uniforms, 1.0)

    const starHero = buildAlienStarBloom(901, 'hero', 1.0, 0)
    const starMid = buildAlienStarBloom(901, 'mid', 1.0, 0)
    const mireFernMid = buildMireJurassicFern(902, 'mid', 7.0)
    const horsetailMid = buildMireHorsetailCycad(903, 'mid', 4.6)

    recordSpecies('alien-star-bloom', starHero, starMid)
    recordSpecies('mire-jurassic-fern', buildMireJurassicFern(902, 'hero', 7.0), mireFernMid)
    recordSpecies('mire-horsetail-cycad', buildMireHorsetailCycad(903, 'hero', 4.6), horsetailMid)

    // Left: Phase 0 — Closed deeply-ribbed bulbous teardrop bud
    addMesh(starHero, starClosedMat, -5.0, groundY(-5.0, -0.8), -0.8, 0.35, 1.0)
    // Center: Phase 0.46 — Unfurling chalice showing inner petal-whorl corolla & rising tendrils
    addMesh(starHero, starMidMat, -0.35, groundY(-0.35, -1.6), -1.6, 0.85, 1.04)
    // Right hero: Phase 1.0 — Full 8-petal star-rosette with arching luminous stamen-tendrils!
    addMesh(starHero, starOpenMat, 4.45, groundY(4.45, -0.4), -0.4, -0.25, 1.06)

    // Background Mire Jurassic ferns & horsetails framing the misty wetland
    addMesh(mireFernMid, mireLandMat, -10.5, groundY(-10.5, -8.5), -8.5, 0.7, 1.05)
    addMesh(mireFernMid, mireLandMat, 9.8, groundY(9.8, -8.0), -8.0, 2.2, 1.1)
    addMesh(horsetailMid, mireLandMat, -3.5, groundY(-3.5, -9.8), -9.8, 1.1, 1.0)
    addMesh(horsetailMid, mireLandMat, 5.2, groundY(5.2, -9.5), -9.5, 3.8, 0.95)

    // Real Mira Buggy on all 4 wheels in foreground-left for unmistakable monumental scale
    await placeMiraBuggy(scene, -4.8, groundY(-4.8, 4.6), 4.6, 0.62)

    uniforms.time.value = 1.4
    camera.fov = 46
    camera.updateProjectionMatrix()
    camera.position.set(0.25, 3.65, 16.4)
    camera.lookAt(0.2, 2.25, -1.0)
  }

  // =========================================================================
  // SCENE 4 & 6: MIRE ALIEN STAR-BLOOM — DUSK BIOLUMINESCENCE & MOTION CLIP
  // =========================================================================
  if (shot === 'mire-star-dusk' || shot === 'mire-star-motion') {
    uniforms.nightGlow.value = 1.0
    const moonDir = new THREE.Vector3(-0.45, 0.42, -0.78).normalize()
    sun.color.setHex(0x6c96c8)
    sun.intensity = 1.05
    sun.position.copy(moonDir).multiplyScalar(55)
    hemi.color.setHex(0x284d62)
    hemi.groundColor.setHex(0x0c1e1a)
    hemi.intensity = 0.65
    scene.fog = new THREE.FogExp2(0x0d2128, 0.017)

    scene.add(
      buildSkyDome({
        zenith: new THREE.Color(0x06101c),
        horizon: new THREE.Color(0x163a46),
        ground: new THREE.Color(0x071416),
        sunDir: moonDir,
        sunColor: new THREE.Color(0x98d8f0),
        sunGlow: 0.65,
      }),
    )

    // Mossy wetland island mound surrounded by reflective dark-emerald mirror water
    const groundY = (x: number, z: number) => {
      const dist = Math.hypot(x + 0.6, z + 1.2)
      return Math.max(-0.85, 0.72 * Math.exp(-(dist * dist) / 36) - 0.14 + 0.08 * Math.sin(x * 0.6) * Math.cos(z * 0.5))
    }
    scene.add(
      buildTerrainBank(groundY, (x, y, z) => {
        const n = 0.5 + 0.5 * Math.sin(x * 0.9) * Math.cos(z * 0.9)
        return [0.06 + 0.03 * n, 0.17 + 0.08 * n + 0.06 * Math.max(0, y), 0.13 + 0.04 * n]
      }),
    )
    scene.add(
      buildWaterPlane(uniforms.time, {
        shallow: new THREE.Color(0x0c3432),
        deep: new THREE.Color(0x06181c),
        skyRefl: new THREE.Color(0x265e68),
        sunDir: moonDir,
        sunColor: new THREE.Color(0x96e4ff),
        rippleAmp: 0.015,
        bioGlow: new THREE.Color(0x38f2dc),
      }),
    )

    const mireLandMat = createVegMaterial(mireAtlas!.texture, {
      biome: 'mire',
      uniforms,
      roughness: 0.44,
      emissiveColor: [0.46, 0.96, 0.94],
    })
    const mireWaterMat = createVegMaterial(mireAtlas!.texture, {
      biome: 'mire',
      uniforms,
      roughness: 0.3,
      barkRelief: 0,
      emissiveColor: [0.62, 0.92, 1.0],
      waterBob: true,
    })

    const starHero = buildAlienStarBloom(921, 'hero', 1.06, 0)
    const starMid = buildAlienStarBloom(921, 'mid', 1.06, 0)
    const mireFernHero = buildMireJurassicFern(922, 'hero', 7.2)
    const mireFernMid = buildMireJurassicFern(922, 'mid', 7.2)
    const horsetailHero = buildMireHorsetailCycad(923, 'hero', 4.8)
    const mireLotusHero = buildMireFantasyLotus(924, 'hero', 0.96)
    const mireLotusMid = buildMireFantasyLotus(924, 'mid', 0.96)
    const mirePadHero = buildMireLilyPad(925, 2.4, 'hero')
    const mirePadMid = buildMireLilyPad(925, 2.4, 'mid')

    recordSpecies('alien-star-bloom', starHero, starMid)
    recordSpecies('mire-jurassic-fern', mireFernHero, mireFernMid)
    recordSpecies('mire-fantasy-lotus', mireLotusHero, mireLotusMid)
    recordSpecies('mire-lilypad', mirePadHero, mirePadMid)

    if (shot === 'mire-star-dusk') {
      const heroOpenMat = createStarBloomMaterial(mireAtlas!.texture, uniforms, 0.96)
      const sideHalfMat = createStarBloomMaterial(mireAtlas!.texture, uniforms, 0.34)
      addMesh(starHero, heroOpenMat, -0.25, groundY(-0.25, -0.8), -0.8, 0.25, 1.05)
      addMesh(starHero, sideHalfMat, -4.85, groundY(-4.85, -2.9), -2.9, 1.4, 0.92)
    } else {
      // Motion clip: time-animated Alien Star-Bloom centered cleanly so every petal & tendril sings!
      const animMat = createStarBloomMaterial(mireAtlas!.texture, uniforms, -1)
      addMesh(starHero, animMat, 0.0, groundY(0.0, 0.0), 0.0, 0.22, 1.08)
    }

    // Soft bioluminescent heart light illuminating the inner corolla, calyx pores, and surrounding ferns
    bloomHeartLight = new THREE.PointLight(0x5ef8e8, 8.5, 16, 1.6)
    bloomHeartLight.position.set(shot === 'mire-star-dusk' ? -0.25 : 0.0, 2.45, shot === 'mire-star-dusk' ? -0.8 : 0.0)
    scene.add(bloomHeartLight)

    const lotusLight = new THREE.PointLight(0xa67cff, 3.8, 9, 1.8)
    lotusLight.position.set(3.5, 0.9, 3.4)
    scene.add(lotusLight)

    // Glowing Mire fantasy lotus & floating veined lily pads drifting on the dark mirror water
    addMesh(mirePadHero, mireWaterMat, 3.6, 0.01, 3.8, 1.8, 1.02, false)
    addMesh(mirePadHero, mireWaterMat, 5.4, 0.01, 1.8, 4.1, 0.84, false)
    addMesh(mirePadHero, mireWaterMat, -3.5, 0.01, 4.5, 0.6, 0.88, false)
    addMesh(mireLotusHero, mireWaterMat, 3.35, 0.02, 3.25, 0.6, 0.92)
    addMesh(mireLotusHero, mireWaterMat, -3.15, 0.02, 4.1, 2.2, 0.72)

    // Towering Jurassic bog tree ferns & horsetails silhouetted in the twilight mist
    addMesh(mireFernHero, mireLandMat, -7.8, groundY(-7.8, -6.2), -6.2, 0.8, 1.05)
    addMesh(mireFernHero, mireLandMat, 7.6, groundY(7.6, -6.8), -6.8, 2.6, 1.1)
    addMesh(horsetailHero, mireLandMat, 4.6, groundY(4.6, -5.2), -5.2, 1.2, 0.96)
    addMesh(horsetailHero, mireLandMat, -5.8, groundY(-5.8, -8.5), -8.5, 3.4, 1.0)

    buildBioluminescentMotes(scene, uniforms.time, new THREE.Vector3(0, 0.4, 0), 95)

    uniforms.time.value = 2.2
    if (shot === 'mire-star-dusk') {
      camera.position.set(0.95, 2.85, 9.65)
      camera.lookAt(0.25, 2.05, -0.6)
    } else {
      motionCameraCenter = new THREE.Vector3(0, 2.15, 0)
      camera.position.set(0.4, 2.95, 8.6)
      camera.lookAt(motionCameraCenter)
    }
  }

  // =========================================================================
  // SCENE 5: MIRE JURASSIC GROVE (Giant Bog Ferns, Horsetails/Cycads, Mire Lotus)
  // =========================================================================
  if (shot === 'mire-grove') {
    uniforms.nightGlow.value = 0.22
    const sunDir = new THREE.Vector3(0.48, 0.58, 0.65).normalize()
    sun.color.setHex(0xeafce6)
    sun.intensity = 3.15
    sun.position.copy(sunDir).multiplyScalar(65)
    hemi.color.setHex(0xa8dfd4)
    hemi.groundColor.setHex(0x1f3b2e)
    hemi.intensity = 1.05
    scene.fog = new THREE.FogExp2(0x88bab2, 0.009)

    scene.add(
      buildSkyDome({
        zenith: new THREE.Color(0x2e6472),
        horizon: new THREE.Color(0xa6d2c8),
        ground: new THREE.Color(0x1b342e),
        sunDir,
        sunColor: new THREE.Color(0xf6ffe4),
        sunGlow: 0.72,
      }),
    )

    // Lush mossy wetland islands separated by a wide foreground mirror water channel
    const groundY = (x: number, z: number) => {
      const channel = Math.exp(-Math.pow((z - 5.2 - 0.12 * x) / 4.1, 2))
      const bank = 0.92 - 1.65 * channel + 0.2 * Math.sin(x * 0.24) * Math.cos(z * 0.22)
      return bank
    }
    scene.add(
      buildTerrainBank(groundY, (x, y, z) => {
        const n = 0.5 + 0.5 * Math.sin(x * 0.8) * Math.cos(z * 0.7)
        return [0.11 + 0.05 * n, 0.27 + 0.11 * n + 0.06 * Math.max(0, y), 0.16 + 0.05 * n]
      }),
    )
    scene.add(
      buildWaterPlane(uniforms.time, {
        shallow: new THREE.Color(0x154b42),
        deep: new THREE.Color(0x0a2928),
        skyRefl: new THREE.Color(0x88beb8),
        sunDir,
        sunColor: new THREE.Color(0xe6fff2),
        rippleAmp: 0.018,
      }),
    )

    const mireLandMat = createVegMaterial(mireAtlas!.texture, { biome: 'mire', uniforms, roughness: 0.48 })
    const mireWaterMat = createVegMaterial(mireAtlas!.texture, {
      biome: 'mire',
      uniforms,
      roughness: 0.3,
      barkRelief: 0,
      emissiveColor: [0.62, 0.92, 1.0],
      waterBob: true,
    })

    const fernHero1 = buildMireJurassicFern(951, 'hero', 7.6)
    const fernHero2 = buildMireJurassicFern(952, 'hero', 6.2)
    const fernMid = buildMireJurassicFern(951, 'mid', 7.6)
    const horsetailHero1 = buildMireHorsetailCycad(953, 'hero', 4.9)
    const horsetailHero2 = buildMireHorsetailCycad(954, 'hero', 4.2)
    const horsetailMid = buildMireHorsetailCycad(953, 'mid', 4.9)
    const padHero = buildMireLilyPad(955, 2.7, 'hero')
    const padSmall = buildMireLilyPad(956, 1.85, 'hero')
    const padMid = buildMireLilyPad(955, 2.7, 'mid')
    const lotusHero = buildMireFantasyLotus(957, 'hero', 0.95)
    const lotusMid = buildMireFantasyLotus(957, 'mid', 0.95)

    recordSpecies('mire-jurassic-fern', fernHero1, fernMid)
    recordSpecies('mire-horsetail-cycad', horsetailHero1, horsetailMid)
    recordSpecies('mire-lilypad', padHero, padMid)
    recordSpecies('mire-fantasy-lotus', lotusHero, lotusMid)

    // Left & mid-background towering Jurassic Giant Bog Tree Ferns
    addMesh(fernHero1, mireLandMat, -5.8, groundY(-5.8, -2.5), -2.5, 0.5, 1.06)
    addMesh(fernHero2, mireLandMat, -1.2, groundY(-1.2, -5.4), -5.4, 2.2, 1.02)
    addMesh(fernHero2, mireLandMat, -9.8, groundY(-9.8, -0.5), -0.5, 1.4, 0.96)
    addMesh(fernMid, mireLandMat, 6.2, groundY(6.2, -7.8), -7.8, 3.1, 1.1)

    // Right & center-right ringed Cretaceous Horsetail Spires & Armored Mire Cycads
    addMesh(horsetailHero1, mireLandMat, 3.6, groundY(3.6, -1.8), -1.8, 0.4, 1.05)
    addMesh(horsetailHero2, mireLandMat, 7.4, groundY(7.4, -0.8), -0.8, 2.4, 0.96)
    addMesh(horsetailHero2, mireLandMat, -3.4, groundY(-3.4, -1.2), -1.2, 4.1, 0.85)

    // Foreground mirror-water channel: glowing Mire Fantasy Lotus crowns & veined giant lily pads
    addMesh(padHero, mireWaterMat, -1.4, 0.01, 5.2, 1.1, 1.0, false)
    addMesh(padSmall, mireWaterMat, 1.8, 0.01, 4.6, 3.4, 1.05, false)
    addMesh(padHero, mireWaterMat, 4.4, 0.01, 6.1, 0.5, 0.9, false)
    addMesh(padSmall, mireWaterMat, -4.3, 0.01, 6.4, 2.5, 0.95, false)
    addMesh(lotusHero, mireWaterMat, 0.55, 0.02, 5.15, 0.8, 1.02)
    addMesh(lotusHero, mireWaterMat, -2.75, 0.02, 5.75, 2.3, 0.84)
    addMesh(lotusHero, mireWaterMat, 3.15, 0.02, 5.55, 4.1, 0.78)

    // Real Mira Buggy on all 4 wheels cleanly on the dry mossy bank behind the channel for scale
    await placeMiraBuggy(scene, -6.6, groundY(-6.6, -0.6), -0.6, 0.85)

    camera.fov = 48
    camera.updateProjectionMatrix()
    camera.position.set(0.35, 4.25, 18.2)
    camera.lookAt(0.0, 2.9, -1.2)
  }

  // Optional hemi-octahedral impostor readiness check (proves zero-edit compatibility with coniferImpostor.ts)
  let impostorReport: Record<string, unknown> | null = null
  if (checkImpostors && tropicAtlas && mireAtlas) {
    const tropicHeroes = [
      buildGiantTreeFern(101, 'hero', 7.8),
      buildCretaceousPalm(303, 'hero', 8.8),
    ]
    const mireHeroes = [
      buildMireJurassicFern(902, 'hero', 7.0),
      buildMireHorsetailCycad(903, 'hero', 4.6),
      buildAlienStarBloom(901, 'hero', 1.0, 0),
    ]
    const impTropic = bakeImpostors(renderer, tropicHeroes, tropicAtlas.texture, 96)
    const impMire = bakeImpostors(renderer, mireHeroes, mireAtlas.texture, 96)
    impostorReport = {
      compatibleWithConiferImpostor: true,
      tropicBakeMs: Math.round(impTropic.bakeMs),
      tropicVariants: impTropic.variants.length,
      mireBakeMs: Math.round(impMire.bakeMs),
      mireVariants: impMire.variants.length,
      frameResolution: 96,
      grid: '8x8 hemi-octahedral',
    }
    impTropic.dispose()
    impMire.dispose()
  }

  // Deterministic frame stepper for ultra-smooth 30fps motion clip capture
  const renderAt = async (seconds: number, overrideOpen = -1) => {
    uniforms.time.value = seconds
    uniforms.bloomOverride.value = overrideOpen
    if (shot === 'mire-star-motion') {
      // Smooth 5.0-second cycle: starts poised near closed bud (0.04), unfurls gracefully to full 1.0 star-rosette around t=2.8s, lingers, breathes slightly back
      const angle = -0.34 + (seconds / 5.0) * 0.68
      const dist = 8.45 - Math.sin((seconds / 5.0) * Math.PI) * 0.85
      const elev = 2.85 + Math.sin((seconds / 5.0) * Math.PI) * 0.35
      camera.position.set(Math.sin(angle) * dist, elev, Math.cos(angle) * dist)
      camera.lookAt(motionCameraCenter)
      if (bloomHeartLight) {
        const openVal = overrideOpen >= 0 ? overrideOpen : 0.5 + 0.5 * Math.sin(seconds * 1.256637 - Math.PI * 0.5)
        bloomHeartLight.intensity = 4.2 + 7.2 * openVal
      }
    }
    await renderer.renderAsync(scene, camera)
  }

  // Warm two frames so all WebGPU pipelines and shadow maps settle cleanly
  await renderAt(uniforms.time.value)
  await renderAt(uniforms.time.value)

  const report = {
    shot,
    atlasRes,
    tropicAtlasPaintMs: tropicAtlas ? Math.round(tropicAtlas.paintMs) : null,
    mireAtlasPaintMs: mireAtlas ? Math.round(mireAtlas.paintMs) : null,
    tropicAtlasRuntimeBytesRes1: runtimeTropicBytes,
    mireAtlasRuntimeBytesRes1: runtimeMireBytes,
    tropicAtlasLabBytes: tropicAtlas?.bytes ?? null,
    mireAtlasLabBytes: mireAtlas?.bytes ?? null,
    drawCalls,
    speciesStats,
    impostorReport,
  }

  ;(window as unknown as { __vegLab: unknown }).__vegLab = {
    report,
    renderAt,
  }

  addEventListener('resize', () => {
    camera.aspect = innerWidth / innerHeight
    camera.updateProjectionMatrix()
    renderer.setSize(innerWidth, innerHeight)
  })

  if (shot !== 'mire-star-motion' && !q.has('static')) {
    const startT = performance.now()
    renderer.setAnimationLoop(() => {
      uniforms.time.value = (performance.now() - startT) * 0.001
      renderer.render(scene, camera)
    })
  }
}

main()
