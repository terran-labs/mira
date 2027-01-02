/**
 * Trunks and plant bases rooted in the ground (#1067, `terrain.vegFootHeight`). The owner, 24 December
 * 2026: "I don't love it when the bark of glowing trees fails to match the terrain they are planted in."
 * Each test names the fault a player would see if it failed. None pins a tuned number.
 */
import * as THREE from 'three/webgpu'
import { attribute, cameraPosition, cameraViewMatrix, diffuseColor, float, normalView, positionView, positionViewDirection, positionWorld, vec3, vec4 } from 'three/tsl'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { params } from '../../shared/params'
import { lodWarmers } from '../../src/world/lod/lodWarm'
import { qualityProfile } from '../../src/core/quality'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { ArchipelagoFerns } from '../../src/world/terrain/ArchipelagoFerns'
import { fireSurface } from '../../src/world/terrain/fireFlora/surface'
import { outdoorMinimum } from '../../src/world/terrain/alpineCliffs/surface'
import { createSurface as badlandsSurface } from '../../src/world/terrain/badlandsFlora/surface'
import { BarkMaterial, barkForm, fillBarkToGround, groundTones, holdPlantAtNight, lightBarkAtNight } from '../../src/world/terrain/barkGround'
import { desertSurface } from '../../src/world/terrain/biomeFlora/biomeFloraMaterial'
import { ClipmapField, GroundReader } from '../../src/world/terrain/clipmapField'
import { coniferLeaf, coniferMaterial, trunkFoot } from '../../src/world/terrain/conifers/coniferMaterial'
import { SPECIES } from '../../src/world/terrain/forest'
import { FootColour } from '../../src/world/terrain/footColour'
import { ConiferForest, CONIFER_VARIANTS } from '../../src/world/terrain/conifers/coniferForest'
import { createTerrainMaterial, type FootLayers, type TerrainMaterial } from '../../src/world/terrain/material'
import { createGlacialFloraMaterial, glacialFoot } from '../../src/world/terrain/glacialFlora/glacialMaterial'
import { MIRE_LOOK } from '../../src/world/water/mireGlow'
import { lobeSurface } from '../../src/world/terrain/mireFlora/lobeSurface'
import { surface as mireSurface } from '../../src/world/terrain/mireFlora/surface'
import { obsidianSurface } from '../../src/world/terrain/obsidianFlora/surface'
import { bloomSurface } from '../../src/world/terrain/starBloom/bloomSurface'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { treeShape } from '../../src/world/terrain/trees'
import { pbrLayeredGroundSurface } from '../../src/world/terrain/pbrLayeredGround'
import { PACK_ROLE_COVER, TERRAIN_PBR_PACKS, type TerrainPbrPackId } from '../../src/world/terrain/pbrTerrainPackRegistry'
import { terrainPbrPackNode, terrainPbrPackReady } from '../../src/world/terrain/pbrTerrainPacks'
import { createTropicLandMaterial } from '../../src/world/terrain/tropicFlora/tropicMaterial'
import { footLean, footShare, rootInGround, setFootGround, usePlantIrradiance } from '../../src/world/terrain/vegBlend'
import { nightFaceLight, skyAccessLight } from '../../src/world/terrain/caves/skyAccessNodes'
import { groundReference } from '../../src/world/lightRig'
import { dimLight, lightDimContrast } from '../../src/world/sky/dimLight'
import { dimGainHere, dimMinimumLight, dimReflectance } from '../../src/world/sky/dimLightNodes'
import { NIGHT_SKY_DIR_Y } from '../../src/world/sky/starlightNight'
import { pixelInputs } from '../lib/pixelInputs'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'
import { runShader, type Known } from '../lib/shaderSum'
import { sharedTerrain } from './sharedTerrain'

const atlas = () => new THREE.DataTexture(new Uint8Array([90, 80, 128, 255]), 1, 1)

/** One plant drawn as every plant is: an instanced mesh with a tint of its own. */
function planted(material: THREE.MeshStandardNodeMaterial, instanced: Record<string, number> = {}): THREE.InstancedMesh {
  const geometry = new THREE.CylinderGeometry(0.4, 0.5, 6, 6, 2).translate(0, 3, 0)
  const n = geometry.getAttribute('position').count
  const add = (name: string, size: number) => geometry.setAttribute(name, new THREE.BufferAttribute(new Float32Array(n * size).fill(0.4), size))
  add('color', 3); add('leaf', 1); add('sap', 4); add('botanics', 2); add('leafWarmth', 2); add('tissue', 4); add('pigment', 4); add('glow', 4); add('night', 2)
  add('openPosition', 3); add('openNormal', 3); add('flesh', 4); add('flora', 4); add('motion', 4); add('vein', 3); add('bloomLight', 3)
  for (const [name, size] of Object.entries(instanced)) geometry.setAttribute(name, new THREE.InstancedBufferAttribute(new Float32Array(size), size))
  const mesh = new THREE.InstancedMesh(geometry, material, 1)
  mesh.setMatrixAt(0, new THREE.Matrix4())
  mesh.setColorAt(0, new THREE.Color(0.7, 0.8, 0.9))
  return mesh
}

const TARGETS = [
  { name: 'WGSL', lang: 'wgsl', Builder: THREE.WGSLNodeBuilder, features: [] },
  { name: 'WGSL f16', lang: 'wgsl', Builder: THREE.WGSLNodeBuilder, features: ['shader-f16'] },
  { name: 'GLSL', lang: 'glsl', Builder: THREE.GLSLNodeBuilder, features: [] },
] as const

describe('trunks rooted in the ground (#1067)', () => {
  let look: TerrainMaterial
  const reader = new GroundReader(), field = new ClipmapField()
  beforeAll(() => {
    look = createTerrainMaterial()
    reader.follow(field)
    setFootGround({ reader, look })
  })
  afterAll(() => { setFootGround(null); reader.dispose(); look.dispose() })

  // Bug: a hard cut where a trunk stands on its ground, or a trunk that never gets its bark back.
  it('is all ground where it meets the ground, all bark at the top of the climb, and never turns back between', () => {
    for (const ribs of [-1, 0, 1]) {
      expect(footShare(0, ribs)).toBe(0)
      expect(footShare(-0.3, ribs)).toBe(0)
      expect(footShare(1.2, ribs)).toBe(1)
      let last = 0
      for (let up = 0; up <= 1.2; up += 0.05) { const own = footShare(up, ribs); expect(own).toBeGreaterThanOrEqual(last); last = own }
    }
  })

  // Bug: one flat line round a trunk, as if it had been dipped in paint.
  it('climbs higher in the grooves of the bark than on its ribs', () => {
    expect(footShare(0.6, -1)).toBeLessThan(footShare(0.6))
    expect(footShare(0.6, 1)).toBeGreaterThan(footShare(0.6))
  })

  // Bug: a brown sock on every tree, on ice, red sand and glass alike.
  it('paints no soil of its own on a trunk', () => {
    const geometry = treeShape(SPECIES.conifer)
    const colour = geometry.getAttribute('color'), position = geometry.getAttribute('position')
    // The trunk's rings come first, twelve points each, from under the ground upward.
    for (let i = 0; i < 12; i++) {
      expect(position.getY(i)).toBeLessThan(position.getY(i + 48))
      for (let c = 0; c < 3; c++) expect(colour.getComponent(i, c)).toBeCloseTo(colour.getComponent(i + 48, c), 5)
    }
  })

  // Bug: one width for every tree, a fir's, took the giant redwoods, the stump and the fallen logs for boughs, and
  // the widest trunks in the game kept a hard line at the ground.
  it('roots every Alpine trunk by its own width, and spares low boughs', () => {
    const atWidth = (g: THREE.BufferGeometry) => {
      const at = g.getAttribute('position'), shoot = g.getAttribute('pineShoot'), leaf = g.getAttribute('leaf')
      let widest = 0
      for (let i = 0; i < at.count; i++) {
        const weight = shoot ? shoot.getW(i) : leaf.getX(i)
        if (at.getY(i) < 0.4 && weight < 0.5) widest = Math.max(widest, Math.hypot(at.getX(i), at.getZ(i)))
      }
      return widest
    }
    const planted = CONIFER_VARIANTS.map((_, variant) => ({ x: variant * 40, y: 0, z: 0, yaw: 0, girth: 1, height: 1, tint: 1, variant }))
    const forest = new ConiferForest(planted, 4096, new THREE.MeshStandardNodeMaterial())
    const seen = new Set<number>()
    for (const mesh of forest.group.children as THREE.InstancedMesh[]) {
      const [, i, level] = /^Conifer (\d+) (.+)$/.exec(mesh.name)!, { form } = CONIFER_VARIANTS[Number(i)]
      // Drawn by the sun alone: it has no foot to colour.
      if (level === 'shadow') continue
      if (level !== 'detail') expect(atWidth(mesh.geometry), `${form} ${level}`).toBeLessThanOrEqual(mesh.userData.coniferTrunk)
      // A fir's or a hemlock's boughs reach nearly four metres out at this height.
      if (/^(fir|old|young|hemlock)$/.test(form)) expect(mesh.userData.coniferTrunk).toBeLessThan(1.5)
      seen.add(Number(i))
    }
    expect(seen.size).toBe(CONIFER_VARIANTS.length)
  })

  const layerSets: Record<string, FootLayers> = {
    trees: { alpine: true, badlands: true, shore: true }, glacial: { glacial: true }, fire: { fire: true }, shore: { shore: true },
  }
  // Every kind that changes shape by a fade carries it, as in the game: without it these would count an input too few.
  const lodFade = 1
  const tallFoot = () => {
    const m = new BarkMaterial({ vertexColors: true })
    m.bark(float(1), MIRE_LOOK, float(0))
    rootInGround(m, { layers: { shore: true }, skirt: true, climbs: attribute('climbs', 'float') })
    return m
  }
  const plants: Record<string, { make: () => THREE.MeshStandardNodeMaterial; instanced?: Record<string, number>; glows?: boolean; grain?: TerrainPbrPackId }> = {
    ...Object.fromEntries(Object.entries(layerSets).map(([name, layers]) => [`plain bark on ${name}`, {
      make: () => { const m = new THREE.MeshStandardNodeMaterial({ vertexColors: true }); rootInGround(m, { layers }); return m },
    }])),
    conifer: { make: () => {
      const m = coniferMaterial(atlas(), { fade: true })
      rootInGround(m, { layers: layerSets.trees, wood: coniferLeaf().oneMinus(), trunk: trunkFoot })
      return m
    } },
    desert: { make: () => desertSurface(atlas(), false).mat, instanced: { lodFade }, glows: true },
    tropic: { make: () => createTropicLandMaterial(atlas(), false), instanced: { lodFade }, glows: true },
    fire: { make: () => {
      const { material, leaf, wood } = fireSurface(atlas(), false, new THREE.Vector3(0, 1, 0))
      rootInGround(material, { layers: layerSets.fire, wood })
      usePlantIrradiance(material)
      holdPlantAtNight(material, leaf)
      return material
    }, instanced: { lodFade }, glows: true },
    glass: { make: () => obsidianSurface(4096).material, glows: true },
    badlands: { make: () => badlandsSurface(atlas()).material },
    mire: { make: () => mireSurface(atlas(), true).material, instanced: { lodFade }, glows: true },
    glacial: { make: () => {
      const { material } = createGlacialFloraMaterial(atlas())
      rootInGround(material, glacialFoot())
      return material
    }, glows: true },
    'rain cup': { make: () => lobeSurface(atlas(), mireSurface(atlas(), true), true), instanced: { lodFade, veinCentre: 1 }, glows: true, grain: 'mire' },
    'broad foot': { make: () => {
      const m = new BarkMaterial({ vertexColors: true })
      m.bark(float(1), MIRE_LOOK, float(0))
      rootInGround(m, { layers: { shore: true }, skirt: true })
      return m
    } },
    'tall foot': { make: tallFoot, instanced: { climbs: 1 } },
    'star bloom': { make: () => bloomSurface(atlas(), true).material, instanced: { bloomPose: 4, lodFade }, glows: true },
  }
  for (const [name, plant] of Object.entries(plants)) for (const target of TARGETS) {
    it(`${name}: builds for ${target.name}, reads the ground in the vertex stage and tints it by nothing`, () => {
      const said = vi.spyOn(console, 'error').mockImplementation(() => {})
      const mesh = planted(plant.make(), plant.instanced)
      try {
        const { vertex, fragment } = buildStages(mesh, target.Builder as typeof THREE.WGSLNodeBuilder, [], target.features)
        expect(said.mock.calls.map((c) => String(c[0])).filter((m) => /TSL|THREE|Renderer/.test(m))).toEqual([])
        expect(shaderScopeErrors(vertex, fragment, target.lang)).toEqual([])
        // Bug: the plant does not draw at all. These calls are not allowed in a vertex shader.
        expect(vertex).not.toMatch(/\b(?:dpdx|dpdy|fwidth|dFdx|dFdy|textureSample|textureSampleBias|textureSampleGrad|textureGrad)\s*\(/)
        expect(vertex).toMatch(/vFootGround\s*=/)
        // Bug: a foot with none of the sky's light, black by day. Its share goes to the pixel only once the ground is read.
        if (mesh.material instanceof BarkMaterial) {
          const lines = vertex.split('\n').filter((line) => /\bFootSky\b/.test(line)), written = lines.map((line) => /\bFootSky\s*=/.test(line))
          expect(written.lastIndexOf(true), lines.join('\n')).toBeGreaterThan(0)
          expect(written.at(-1), lines.join('\n')).toBe(false)
        }
        // Bug: the ground at the foot is multiplied by the plant's own tint, and reads as ground squared (#728).
        const writes = [...fragment.matchAll(/\bDiffuseColor\s*=\s*[^;]+;/g)].map((m) => m[0])
        const tinted = writes.findIndex((w) => /vInstanceColor/.test(w)), rooted = writes.findIndex((w) => /footBlend/.test(w))
        expect(tinted).toBeGreaterThanOrEqual(0)
        expect(rooted).toBeGreaterThan(tinted)
        expect(writes[rooted]).not.toMatch(/vInstanceColor/)
        // Bug: a trunk that glows where it meets dark ground.
        if (plant.glows) expect(fragment).toMatch(/EmissiveColor\s*=\s*[^;]*FootGlow/)
      } finally {
        said.mockRestore()
        mesh.geometry.dispose()
        ;(mesh.material as THREE.Material).dispose()
      }
    })
  }

  // Bug: at night a redwood stood on a black hem. The ground never goes black, and the foot, painted and turned like
  // the ground, did. Worked out from the shaders' own nodes, for a foot right at the soil under starlight alone.
  // The ground looks of palettes.ts.
  const LOOKS: Record<string, number> = { conifer: 2, desert: 1, tropic: 3, fire: 0, mire: 8, glacial: 4, glass: 0, badlands: 6, 'broad foot': 8, 'tall foot': 8, 'rain cup': 8, 'star bloom': 8, 'plain bark on trees': 2, 'plain bark on glacial': 4, 'plain bark on fire': 0, 'plain bark on shore': 3 }
  // The night's light on each world as the game had it on screen (25 December 2026): sky, bounce and key, over pi. The old Badlands (6) were not measured: the Desert's stands in.
  const NIGHTS: Record<number, [number, number, number]> = { 0: [0.00416, 0.00101, 0.0419], 1: [0.0038, 0.00148, 0.0388], 2: [0.00555, 0.00119, 0.0582], 3: [0.0038, 0.00131, 0.0389], 4: [0.00422, 0.00241, 0.0424], 6: [0.0038, 0.00148, 0.0388], 8: [0.0052, 0.00142, 0.0491] }
  // Bug: that light stands low, so a slope towards it is lit far more, and a foot lit as level ground was a dark ring on the Desert's sand.
  const SLOPES: Record<string, number> = { level: 0, 'towards the light': 10, 'away from the light': -10 }
  // Bug: at dusk on the Archipelago's shore a foot was a pale grey sock. The sun was down behind the ground's own slope,
  // a cliff beside it hid half the sky, and the foot counted on both. Sun, sky and bounce over pi, and what a hill's shade leaves of the sky.
  const HIDDEN = 0.5, DUSK = { sun: 0.6, sky: 0.409, bounce: 0.224, share: 0.7, height: 0.052, night: 0.83 }
  // And a clear noon, in round numbers, for a foot that goes on with the photograph. By day every narrower one has the
  // shade of its crease as well, a quarter darker on purpose (`vegContactShade`).
  const NOON = { sun: 1, sky: 0.4, bounce: 0.2, share: 1, height: 0.87, night: 0 }
  // Bug: where the ground is photographed, a foot that did not go on with the photograph was a flat patch in it, and a
  // foot that did so its own way would stand out as much. So both are asked on one dark, one middling and one pale
  // spot of the photograph, and the ground's own shader says what lies there. 1 is the photograph's average.
  const SPOTS = [0.5, 1, 1.8], EYE = [40, 1.6, 63], HERE = [40, 0, 60]
  const photographed = (pack: TerrainPbrPackId) => {
    const { ground } = TERRAIN_PBR_PACKS[pack]
    if (ground.kind !== 'layered') throw Error(pack)
    const none = float(0), mean = ground.look.mean[PACK_ROLE_COVER]
    return {
      /** The one colour the whole file has, as it is stored. */
      shows: (spot: number): [unknown, number[]] => [terrainPbrPackNode(pack).value, [...mean.map((v) => (v * spot) ** (1 / 2.2)), 1]],
      /** The ground's colour there, over its generated colour. */
      over: (generated: unknown) => pbrLayeredGroundSurface(terrainPbrPackNode(pack), ground.look, {
        p: vec3(positionWorld), pN: vec3(positionWorld), dpx: vec3(0), dpy: vec3(0), normal: vec3(0, 1, 0), aboveWater: float(5), big: none, mid: none, fine: none,
        bed: none, bedFade: float(1), bedsDrawn: false, natural: float(1), wet: none, generated, generatedRoughness: float(1), rich: false,
      } as never).colour,
    }
  }
  it.each(Object.entries(plants).flatMap(([name, { grain }]) => ['night', 'dusk', ...(grain ? ['noon'] : [])].flatMap((hour) => Object.keys(SLOPES).map((slope) => [name, hour, slope]))))('%s at %s, %s: a foot is as light as its ground, on a rib and in a groove', (name, hour, slope) => {
    const kept = { ...skyAccessLight, keyDir: skyAccessLight.keyDir.clone() }, dim = { ...dimLight }
    const atNight = hour === 'night', bySun = hour === 'noon' ? NOON : DUSK, height = atNight ? NIGHT_SKY_DIR_Y : bySun.height
    // The reflection is an eighth of what the Archipelago's ground shows.
    const [sky, bounce, key] = atNight ? NIGHTS[LOOKS[name]] : [bySun.sky, bySun.bounce, 0], reflection = atNight ? 0.0025 : 0.01
    const tilt = (SLOPES[slope] * Math.PI) / 180, lies = [Math.sin(tilt), Math.cos(tilt), 0], night = atNight ? 1 : bySun.night
    Object.assign(skyAccessLight, { keyIsSky: +atNight, night, sky, bounce, key, groundLight: sky + key * NIGHT_SKY_DIR_Y })
    skyAccessLight.keyDir.set(Math.sqrt(1 - height ** 2), height, 0)
    Object.assign(dimLight, { exponent: night * lightDimContrast.value, reference: groundReference(LOOKS[name]) })
    const material = plants[name].make(), { soil } = groundTones(LOOKS[name]), weights = vec3(0.2126, 0.7152, 0.0722)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const m = material as any
    /** The one light in the sky, on the pixel's own face, and the sky itself: only that is hidden by the land about. */
    const direct = () => normalView.dot(vec3(skyAccessLight.keyDir)).max(0).mul(atNight ? key : bySun.sun)
    const heaven = () => (atNight ? nightFaceLight(normalView).sub(direct()) : nightFaceLight(normalView).mul(bySun.share)).add(reflection)
    // What falls on all that stands on the ground, as terminatorNodes.ts and three put it together.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const standing = (N: any) => vec3(diffuseColor.rgb).mul(dimGainHere(N)).mul(direct().add(heaven().add(dimMinimumLight(material, null).mul(1 / Math.PI)).mul(m.aoNode)))
    const base = THREE.NodeMaterial.prototype as unknown as { setupLighting: (N: unknown) => unknown; setupDiffuseColor: () => void; setupNormal: () => unknown }
    let bark = 0, spot = 1
    const { grain } = plants[name], photo = grain && photographed(grain)
    const lit = vi.spyOn(base, 'setupLighting').mockImplementation((N) => {
      if (!(material instanceof BarkMaterial)) return standing(N)
      // Bark's own two: the night's one light carried round to its far side, and its fill.
      const directDiffuse = standing(N).toVar(), indirectDiffuse = vec3(0).toVar(), reflectedLight = { directDiffuse, indirectDiffuse }
      const builder = { material, context: { reflectedLight } } as unknown as THREE.NodeBuilder
      const lightColor = vec3((atNight ? key : bySun.sun) * Math.PI).mul(dimGainHere(N as THREE.NodeBuilder)), lightDirection = vec3(skyAccessLight.keyDir)
      lightBarkAtNight({ lightNode: { light: { isDirectionalLight: true } }, lightDirection, lightColor, reflectedLight }, float(+atNight), builder)
      fillBarkToGround(builder, float(1), barkForm)
      return directDiffuse.add(indirectDiffuse)
    })
    const painted = vi.spyOn(base, 'setupDiffuseColor').mockImplementation(() => { diffuseColor.assign(vec4(bark, bark, bark, 1)) })
    // A trunk's side, square to the light.
    const faced = vi.spyOn(base, 'setupNormal').mockImplementation(() => vec3(0, 0, 1))
    try {
      const lean = runShader(() => vec3(footLean(vec3(lies[0], lies[1], lies[2]))), new Map() as Known)[0]
      const pixel = (up = 0, normal = lies): Known => new Map<unknown, number[]>([['DiffuseColor', [...soil.toArray(), 1]], ['vFootGround', [...soil.toArray(), 1]], ['vFootUp', [up, lean, HIDDEN]], ['vBarkPlace', [0, 1, up, lean]], ['climbs', [5]], ['veinCentre', [5]], [(material as unknown as { footSky?: unknown }).footSky, [HIDDEN]],
        [cameraViewMatrix, new THREE.Matrix4().toArray()], [normalView, normal], [positionViewDirection, [0, 0.25, Math.sqrt(1 - 0.25 ** 2)]],
        [positionWorld, HERE], [positionView, [0, -1.6, -3]], [cameraPosition, EYE], ...(photo ? [photo.shows(spot)] : [])])
      const bright = (rgb: number[]) => 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]
      if (grain) terrainPbrPackReady(grain).value = 1
      for (spot of photo ? SPOTS : [1]) {
        const on = photo ? `, photograph ${spot}` : ''
        const ground = bright(runShader(() => {
          if (photo) diffuseColor.assign(vec4(photo.over(vec3(soil.r, soil.g, soil.b)), 1))
          return outdoorMinimum(normalView).floor.add(vec3(diffuseColor.rgb).mul(dimReflectance(diffuseColor.rgb).div(diffuseColor.rgb.dot(weights))).mul(direct().add(heaven().mul(HIDDEN))))
        }, pixel()))
        for (bark of [0.01, 0.4]) {
          const at = (up: number) => {
            // A new builder each time: the rule's gain is kept with it, and the foot sets it.
            const N = { material, context: {} }, normal = runShader(() => m.setupNormal(N), pixel(up))
            return bright(runShader(() => { m.setupDiffuseColor(N); return m.setupLighting(N) }, pixel(up, normal)))
          }
          const foot = at(0)
          console.info(`${hour}, ${name}, ${slope}, bark ${bark}${on}: foot is ${(foot / ground).toFixed(3)} of its ground`)
          expect(foot / ground, `bark ${bark}${on}`).toBeGreaterThan(0.85)
          expect(foot / ground, `bark ${bark}${on}`).toBeLessThan(1.15)
          // A dark ring half way up, where the foot's light hands over to the bark's.
          expect(at(0.6), `bark ${bark}${on}, half way`).toBeGreaterThan(0.85 * Math.min(foot, at(1)))
        }
      }
    } finally {
      lit.mockRestore(); painted.mockRestore(); faced.mockRestore(); material.dispose()
      if (grain) terrainPbrPackReady(grain).value = 0
      Object.assign(skyAccessLight, kept); Object.assign(dimLight, dim)
    }
  })

  // Bug: the Mire's Rain Catcher was green down to a hand's breadth over brown soil, and a line ran all along its foot.
  // And the other way: a light that climbs as high as the colour leaves the lowest third of the trunk flat.
  it('a tall foot gives its colour way slowly, over its own climbs, and has its own round as low as any other', () => {
    const soil = [0.2, 0.1, 0.05, 1], green = vec4(0.05, 0.3, 0.05, 1), side = [0, 0, 1]
    const base = THREE.NodeMaterial.prototype as unknown as { setupDiffuseColor: () => void; setupNormal: () => unknown }
    const painted = vi.spyOn(base, 'setupDiffuseColor').mockImplementation(() => { diffuseColor.assign(green) })
    const faced = vi.spyOn(base, 'setupNormal').mockImplementation(() => vec3(0, 0, 1))
    const foot = (climbs: number) => {
      const material = tallFoot()
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const m = material as any, N = { material, context: {} }
      // No mean soil in its bark here, so that all there is of brown is the foot's.
      m.barkGround = null
      const pixel = (up: number): Known => new Map<unknown, number[]>([['vFootGround', soil], ['vBarkPlace', [0, 0, up, 0]], ['climbs', [climbs]], [m.footSky, [1]], [cameraViewMatrix, new THREE.Matrix4().toArray()]])
      return {
        // Of red to green, 2 in the soil and a sixth in the bark: the shade in the crease darkens both alike.
        brown: (up: number) => { const [r, g] = runShader(() => { m.setupDiffuseColor(N); return vec3(diffuseColor.rgb) }, pixel(up)); return r / g },
        normal: (up: number) => runShader(() => m.setupNormal(N), pixel(up)),
      }
    }
    try {
      const usual = foot(0), tall = foot(5)
      for (const f of [usual, tall]) for (const up of [-0.3, 0, 0.16]) expect(f.brown(up)).toBeCloseTo(2, 3)
      expect(usual.brown(1)).toBeCloseTo(1 / 6, 3)
      expect(tall.brown(1)).toBeGreaterThan(1.5)
      expect(tall.brown(5)).toBeCloseTo(1 / 6, 3)
      let last = Infinity
      for (let up = 0; up <= 5; up += 0.25) { const now = tall.brown(up); expect(now).toBeLessThanOrEqual(last + 1e-6); last = now }
      for (const up of [0, 0.5, 1, 1.5]) tall.normal(up).forEach((n, i) => expect(n).toBeCloseTo(usual.normal(up)[i], 6))
      tall.normal(2.2).forEach((n, i) => expect(n).toBeCloseTo(side[i], 3))
    } finally { painted.mockRestore(); faced.mockRestore() }
  })

  // Bug: a browser refuses a pixel shader with one input too many and never draws the plant. Desktop Alpine lost every
  // conifer branch ("17 inputs exceeds the maximum (16)"), and the Desert's and the Archipelago's plants once had none to spare.
  const counts: string[] = []
  afterAll(() => console.info(`pixel inputs, foot and all: ${counts.join(', ')}`))
  for (const [name, plant] of Object.entries(plants)) for (const backend of ['webgpu', 'webgl2'] as const) {
    it(`${name}: leaves one of the pixel inputs ${backend} allows, under the game's own shadows, fog and motion`, () => {
      const mesh = planted(plant.make(), plant.instanced)
      try {
        const { used, limit, names } = pixelInputs(mesh, backend)
        counts.push(`${name} ${backend} ${used} of ${limit}`)
        expect(names.some((n) => /vFootGround/.test(n))).toBe(true)
        // The last one stays free: a light or a weather that needs one more would otherwise take every plant off the screen.
        expect(used, names.join(' ')).toBeLessThan(limit)
      } finally { mesh.geometry.dispose(); (mesh.material as THREE.Material).dispose() }
    })
  }

  // The plant shader no longer compiles the ground it reads (#1310). A broken layer would
  // otherwise pass the plant checks and leave every foot on that world without its colour.
  for (const [name, layers] of Object.entries({ ...layerSets, badlands: { badlands: true, shore: true }, valley: layerSets.trees })) {
    for (const target of TARGETS) it(`${name}: paints the shared ground colour on ${target.name}`, () => {
      if (name === 'valley') look.setLook(2, false, false, 80, false, true, 4)
      const field = new FootColour({ reader, look }, layers)
      try {
        const { vertex, fragment } = buildStages(field.quad, target.Builder, [], target.features)
        expect(shaderScopeErrors(vertex, fragment, target.lang)).toEqual([])
      } finally {
        field.dispose()
        if (name === 'valley') look.setLook(0, false, false, 10000)
      }
    })
  }

  // The ferns under the Archipelago's cascades make their own material, with the foot and the fade each in an input.
  it('leaves a cascade fern one of the pixel inputs too, as the game plants it', () => {
    const profile = qualityProfile.value
    params.set(qualityProfile.def.id, 2)
    applyPlanet('archipelago', 8526)
    snapSeaLevel()
    const scene = new THREE.Scene(), warmed: THREE.Mesh[] = []
    lodWarmers.set(scene, { worldInView: true, warmHiddenMeshes(meshes, ready) {
      warmed.push(...meshes)
      ready()
      return () => {}
    } })
    const ferns = new ArchipelagoFerns(scene, new HeightSampler(sharedTerrain(8526, currentTerrainSettings())), new THREE.PerspectiveCamera())
    try {
      ferns.update()
      const mesh = warmed[0]
      expect(mesh.geometry.getAttribute('lodFade'), 'the fern fades between its shapes').toBeDefined()
      for (const backend of ['webgpu', 'webgl2'] as const) {
        const { used, limit, names } = pixelInputs(mesh, backend)
        counts.push(`cascade fern ${backend} ${used} of ${limit}`)
        expect(names.some((n) => /vFootGround/.test(n))).toBe(true)
        expect(used, names.join(' ')).toBeLessThan(limit)
      }
    } finally { ferns.dispose(); params.set(qualityProfile.def.id, profile) }
  })

  // Bug: a fir's foot stood bright meadow green on the dark needle litter under its own crown.
  it('asks how much crown stands over the ground, so a foot in a wood is as dark as the forest floor', () => {
    look.setLook(2, false, false, 80, false, true, 4)
    const asked = new Set<PropertyKey>()
    const watched = { on: reader.on, read: (xz: unknown) => new Proxy(reader.read(xz), { get: (r, k) => { asked.add(k); return Reflect.get(r, k) } }) }
    setFootGround({ reader: watched as unknown as GroundReader, look })
    const material = coniferMaterial(atlas(), { fade: true })
    rootInGround(material, { layers: layerSets.trees })
    const mesh = planted(material)
    const sample = vi.spyOn(FootColour.prototype, 'sampleGround')
    try {
      const { vertex } = buildStages(mesh, THREE.WGSLNodeBuilder, [], ['shader-f16'])
      // Compiling the Alpine surface again for each tree pipeline delayed first play on Pixel (#1310).
      // Three heightfield corners and a filtered ground colour suffice even in the granitic valley.
      expect(vertex).not.toContain('texture_2d_array')
      expect(vertex.match(/\btexture(?:Load|SampleLevel)\(/g)?.length).toBeLessThanOrEqual(4)
      const field = sample.mock.contexts[0] as FootColour
      const baked = buildStages(field.quad, THREE.WGSLNodeBuilder, [], ['shader-f16'])
      expect(shaderScopeErrors(baked.vertex, baked.fragment, 'wgsl')).toEqual([])
      expect([...asked]).toContain('canopy')
    } finally {
      sample.mockRestore()
      look.setLook(0, false, false, 10000)
      setFootGround({ reader, look }); mesh.geometry.dispose(); material.dispose()
    }
  })

  // Bug: a lab or a preview with no terrain draws plants black, or not at all.
  it('leaves a plant alone where there is no terrain to stand in', () => {
    setFootGround(null)
    const material = new THREE.MeshStandardNodeMaterial({ vertexColors: true })
    rootInGround(material, { layers: {} })
    const mesh = planted(material)
    try { expect(buildStages(mesh, THREE.WGSLNodeBuilder).vertex).not.toMatch(/vFootGround/) }
    finally { setFootGround({ reader, look }); mesh.geometry.dispose(); material.dispose() }
  })
})
