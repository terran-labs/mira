import { describe, expect, it } from 'vitest'
import { attribute, normalViewGeometry } from 'three/tsl'
import { BoxGeometry, Color, DataTexture, Mesh, type OrthographicCamera, type PlaneGeometry, type RenderTarget, Scene, Vector3, type WebGPURenderer } from 'three/webgpu'
import { params } from '../../shared/params'
import { lavaBankMargin, lavaBankStyle } from '../../shared/previewParams'
import { wrapDelta, wrapDistance } from '../../shared/wrap'
import { PLANETS } from '../../src/world/planets'
import { settingsForRecipe } from '../../src/world/planetMap'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { inLaunch } from '../../src/world/terrain/launchCorridor'
import { materializationPointOf } from '../../src/world/terrain/spawn'
import { structuralOccupancy } from '../../src/world/terrain/sceneryOccupancy'
import { nearCavern } from '../../src/world/terrain/caves/cavernLayout'
import { bankAt, bankMarginNow, type BankSources } from '../../src/world/terrain/lavaBanks'
import { lavaSurfaceAt } from '../../src/world/terrain/lava'
import { fireRadius, fireSites } from '../../src/world/terrain/fireFlora/layout'
import { createFireFlora } from '../../src/world/terrain/fireFlora/FireFlora'
import { grow, species } from '../../src/world/terrain/fireFlora/plants'
import { fireFootprint } from '../../src/world/terrain/fireFlora/plantFootprints'
import { fireLevels } from '../../src/world/terrain/fireFlora/mips'
import { fireSurface, tile } from '../../src/world/terrain/fireFlora/surface'
import { impostorGeometry, type ImpostorAtlas } from '../../src/world/terrain/conifers/coniferImpostor'
import { bakeFireImpostors, fireImpostorMaterial } from '../../src/world/terrain/fireFlora/fireImpostor'
import { lodDitherKeep } from '../../src/world/lod/lodFadeNode'
import { lodLevelMesh } from '../../src/world/lod/lodInstances'
import { validateShaderMesh } from '../lib/shaderScope'
import { spaceBaseBlocker } from './spaceBaseBlocker'

describe('Fire vegetation (#802)', () => {
  it('allocates no scene or atlas resources outside Fire', () => {
    const sampler = { data: { settings: { look: 1 } } } as HeightSampler
    const scene = new Scene()
    // No DOM or GPU in this test. Painting or baking anything would fail.
    expect(
      createFireFlora(
        scene,
        {} as WebGPURenderer,
        sampler,
        () => 0,
        { worldSize: 0, discs: [], strips: [] },
        new Vector3(),
      ),
    ).toBeNull()
    expect(scene.children).toHaveLength(0)
  })
  it('plants all four species on dry land clear of roads, lava, bases, pads and mouths', () => {
    const settings = settingsForRecipe(PLANETS.find((p) => p.id === 'volcanic')!)
    const data = generateTerrain(1, settings)
    const sampler = new HeightSampler(data)
    const { lava, size } = data
    const banks: BankSources = {
      worldSize: size,
      strips: lava.rivers.map((r) => ({ points: r.points, half: r.width * 0.5 })),
      discs: [...lava.pools, ...(lava.lake ? [lava.lake] : [])],
    }
    const liquid = (x: number, z: number) => lavaSurfaceAt(lava, x, z, 0)
    const sites = fireSites(sampler, liquid, banks)
    expect(new Set(sites.map((s) => s.kind))).toEqual(new Set(species))
    expect(sites).toEqual(fireSites(sampler, liquid, banks))
    // Launch reservation discs extend beyond the lane. Keep the structural
    // setback elsewhere and check the full spread of each rigid plant in the lane.
    const occupied = structuralOccupancy({ ...data, fireShelves: undefined })
    expect(sites.find(site => {
      const { reach, trunkRadius } = fireFootprint(site)
      return trunkRadius > 0 && inLaunch(data, site.x, site.z, reach)
    })).toBeUndefined()
    const pads = [...data.layout.spawns, materializationPointOf(sampler)]
    const hit = { distance: 0, dirX: 0, dirZ: 0, surface: 0 }
    const v = data.layout.volcano
    expect(
      sites.find(({ x, y, z }) => {
        const distance = (p: { x: number; z: number }) => wrapDistance(x, z, p.x, p.z, size)
        return (
          !(y > liquid(x, z)) ||
          occupied.overlaps(x, z, 2) ||
          nearCavern(data, x, z, 5) ||
          bankAt(banks, x, z, 4, hit) ||
          pads.some((p) => distance(p) < 38) ||
          distance(v) < v.calderaRadius ||
          data.caves?.some((c) => distance(c) < c.clearRadius) ||
          spaceBaseBlocker(data.spaceBases, (d) => wrapDelta(0, d, size))(x, z, 0)
        )
      }),
    ).toBeUndefined()
    expect(sites.some((p) => bankAt(banks, p.x, p.z, 35, hit))).toBe(true)
  })
  // Bug: a player's own setting planned the forest, so two friends in one room had different trees to run into (#1093).
  it('gives two friends the same trees in the same places when one keeps wider lava banks bare: some are hidden, none is moved', () => {
    // Many trees must stand by the lava here. On a world with one or two, any change of the ground empties the sample.
    const data = generateTerrain(29, settingsForRecipe(PLANETS.find((p) => p.id === 'volcanic')!))
    const sampler = new HeightSampler(data), { lava, size } = data
    const banks: BankSources = {
      worldSize: size,
      strips: lava.rivers.map((r) => ({ points: r.points, half: r.width * 0.5 })),
      discs: [...lava.pools, ...(lava.lake ? [lava.lake] : [])],
    }
    const plan = () => fireSites(sampler, (x, z) => lavaSurfaceAt(lava, x, z, 0), banks)
    const own = [lavaBankStyle, lavaBankMargin]
    const usual = plan(), key = (p: object) => JSON.stringify(p), hit = { distance: 0, dirX: 0, dirZ: 0, surface: 0 }
    try {
      for (const [style, margin] of [[0, 1], [2, 0], [3, 2]]) {
        params.set(lavaBankStyle.def.id, style)
        params.set(lavaBankMargin.def.id, margin)
        const mine = plan(), here = new Set(mine.map(key)), all = new Set(usual.map(key)), bare = bankMarginNow()
        expect(mine.filter((p) => !all.has(key(p))), `moved at ${bare} m`).toEqual([])
        const gone = usual.filter((p) => !here.has(key(p)))
        expect(gone.filter((p) => !bankAt(banks, p.x, p.z, bare + fireRadius(p.kind, p.scale), hit)), `hidden away from the lava at ${bare} m`).toEqual([])
        expect(mine.filter((p) => bankAt(banks, p.x, p.z, bare + fireRadius(p.kind, p.scale), hit)), `left standing within ${bare} m`).toEqual([])
        // The widest anyone can ask for does hide some.
        if (margin === 2) expect(gone.length).toBeGreaterThan(0)
      }
    } finally {
      for (const p of own) params.set(p.def.id, p.def.default)
    }
  })
  // The animals keep their homes off this much ground. A plant that grew wider would stand in one.
  it('keeps every near plant inside the footprint its neighbours are told of', () => {
    for (const kind of species) {
      const at = grow(kind, 0, 802).getAttribute('position')
      let widest = 0
      for (let i = 0; i < at.count; i++) widest = Math.max(widest, Math.hypot(at.getX(i), at.getZ(i)))
      const { reach } = fireFootprint({ x: 0, y: 0, z: 0, kind, scale: 1, yaw: 0 })
      expect(widest, kind).toBeLessThanOrEqual(reach)
      expect(widest, `${kind}, and it asks for little more than it needs`).toBeGreaterThan(reach * .8)
    }
  })
  it('preserves sparse foliage at cutout distance without darkening exposed edges', () => {
    const w = 32,
      h = 16,
      data = new Uint8Array(w * h * 4)
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x += 4) {
        // One opaque sample in each 4 by 4 patch of foliage.
        if (y % 4 === 0) data.set([255, 155, 55, 255], 4 * (y * w + x))
      }
    const mip = fireLevels(data, w, h)[1]
    expect(mip.data[3]).toBeGreaterThanOrEqual(128)
    expect(mip.data[0]).toBe(255)
    expect(mip.data[7]).toBe(0)
  })
  it.each(species)('%s stays inside the mesh limits', (kind) => {
    for (const lod of [0, 1, 2] as const) {
      const g = grow(kind, lod, 802)
      expect(g.index!.count / 3).toBeLessThanOrEqual([12000, 3200, 450][lod])
      expect(g.boundingSphere!.radius).toBeGreaterThan(0)
      for (const a of Object.values(g.attributes)) expect(a.array.every(Number.isFinite)).toBe(true)
      g.dispose()
    }
  })
  // Without a normal of its own the back of a leaf is lit from the lava below, and the tree is brown on phones.
  it('lights both sides of a leaf from the same side on a phone', () => {
    const { material } = fireSurface(new DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1), true, new Vector3(0, 1, 0))
    expect(material.normalNode).toBe(normalViewGeometry)
  })
  // A face built the wrong way round is lit from the wrong side: half of every fern frond, and the sunny side of a
  // cycad's trunk, stood in shade.
  it.each([0, 1] as const)('turns every leaf to the sky and every scale out from its stem, shape %i', (lod) => {
    for (const kind of species) {
      const g = grow(kind, lod, 802), at = g.getAttribute('position'), leaf = g.getAttribute('leafWarmth'), uv = g.getAttribute('uv'), index = g.index!
      const area = { leaf: 0, leafWrong: 0, scale: 0, scaleWrong: 0 }
      const [a, b, c] = [new Vector3(), new Vector3(), new Vector3()]
      for (let i = 0; i < index.count; i += 3) {
        const v = index.getX(i)
        a.fromBufferAttribute(at, v); b.fromBufferAttribute(at, index.getX(i + 1)); c.fromBufferAttribute(at, index.getX(i + 2))
        const middle = a.clone().add(b).add(c).divideScalar(3), face = b.sub(a).cross(c.sub(a)), size = face.length() / 2
        if (leaf.getX(v) === 1) { area.leaf += size; if (face.y < 0) area.leafWrong += size; continue }
        const cell = Math.floor(uv.getX(v) * 4) + 4 * Math.floor(uv.getY(v) * 2)
        if (kind !== 'cycad' || (cell !== tile.bark && cell !== tile.scale)) continue
        // The trunk leans by 8 cm over its height, and the cone stands on its top and leans on.
        const up = Math.max(0, middle.y - 1.3) / 1.07, x = 0.08 * Math.min(1, (middle.y + 0.09) / 1.39) + 0.14 * up * Math.cos(1.1), z = 0.14 * up * Math.sin(1.1)
        area.scale += size
        if (face.x * (middle.x - x) + face.z * (middle.z - z) < 0) area.scaleWrong += size
      }
      if (area.leaf) expect(area.leafWrong / area.leaf, `${kind}, leaves facing down`).toBeLessThan(0.1)
      if (area.scale) expect(area.scaleWrong / area.scale, `${kind}, scales facing in`).toBeLessThan(0.1)
      g.dispose()
    }
  })
  // A far picture has one channel for a plant's own light and lights it by the plant's kind. A conifer with a hot
  // part would show it as an ember, and a cycad's cone lit as embers would go out by day a few metres ahead.
  it('gives each tall plant one kind of light of its own, the first embers and the others heat', () => {
    for (const kind of species.slice(0, 3)) {
      const g = grow(kind, 0, 802), packed = g.getAttribute('leafWarmth')
      const warmth = Array.from({ length: packed.count }, (_, i) => packed.getY(i))
      expect(warmth.some((w) => (kind === species[0] ? w < 0 : w > 0)), kind).toBe(true)
      expect(warmth.some((w) => (kind === species[0] ? w > 0 : w < 0)), kind).toBe(false)
      g.dispose()
    }
  })
  // A plant that binds a ninth vertex buffer, or whose shader does not build, is not drawn at all.
  it.each([false, true])('draws a plant and its impostor part way through a hand-over, phone %s', (phone) => {
    const map = new DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1)
    const { material, flatLight } = fireSurface(map, phone, new Vector3(0, 1, 0))
    for (const kind of species) {
      const { mesh } = lodLevelMesh(grow(kind, 1, 802), material, 1, kind, { tinted: false })
      mesh.count = 1
      expect(validateShaderMesh(mesh), kind).toEqual([])
    }
    const baked = { color: map, normal: map, variants: [{ radius: 1, halfWidth: 1, centerY: 1, col: 0, row: 0 }], cols: 1, rows: 1, frame: 48 }
    const far = lodLevelMesh(impostorGeometry(1), material, 1, 'far', { tinted: false }).mesh.geometry
    const uniforms = { near: { value: 0 }, band: { value: 1 }, worldSize: { value: 0 }, far: { value: 900 } }
    const keep = lodDitherKeep(attribute<'float'>('lodFade', 'float'))
    expect(validateShaderMesh(new Mesh(far, fireImpostorMaterial(baked as unknown as ImpostorAtlas, uniforms, phone ? 2 : 3, keep, flatLight)))).toEqual([])
  })
  // The plants are baked again for each world and each rebuild of its land. A scratch or a depth buffer kept
  // from one bake is memory a phone never gets back; a part of the atlas left out is a plant that vanishes far away.
  it('fills the far pictures at every bake, and keeps only the pictures', () => {
    const map = new DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1)
    const live = new Set<RenderTarget>(), filled = new Map<RenderTarget, number>()
    let target: RenderTarget | null = null, failAfter = Infinity
    const mips = new Map<RenderTarget, number>()
    const renderer = {
      autoClear: true, getRenderTarget: () => null, getClearColor: (c: Color) => c, getClearAlpha: () => 1, setClearColor() {},
      setRenderTarget(next: RenderTarget | null) {
        target = next
        if (!next || filled.has(next)) return
        live.add(next); filled.set(next, 0)
        next.addEventListener('dispose', () => live.delete(next))
      },
      render(scene: Scene, camera: OrthographicCamera) {
        expect(live.has(target!), 'drawn into a target already given back').toBe(true)
        if (!failAfter--) throw new Error('the device is gone')
        if (target!.texture.generateMipmaps && target!.texture.mipmapsAutoUpdate) mips.set(target!, (mips.get(target!) ?? 0) + 1)
        const quad = scene.children[0] as Mesh<PlaneGeometry>
        // The atlas is filled by plain quads; the plants themselves are drawn into the scratch.
        if (scene.children.length === 1 && camera.right - camera.left === target!.width) filled.set(target!, filled.get(target!)! + quad.geometry.parameters.width * quad.geometry.parameters.height)
      },
    }
    for (let world = 0; world < 2; world++) {
      const plants = [1, 2, 3].map((h) => new BoxGeometry(1, h, 1))
      const baked = bakeFireImpostors(renderer as unknown as WebGPURenderer, plants, map, 48)
      expect([...live].map((t) => t.texture)).toEqual([baked.color, baked.normal])
      for (const t of live) {
        expect(t.depthBuffer).toBe(false)
        expect(filled.get(t)).toBe(t.width * t.height)
        expect(mips.get(t), 'mips made once, from the whole picture').toBe(1)
      }
      expect(renderer.autoClear).toBe(true)
      baked.dispose()
      expect(live.size).toBe(0)
    }
    // A bake that fails gives the screen back: the game would go on drawing into a scratch nobody sees.
    const plants = [1, 2, 3].map((h) => new BoxGeometry(1, h, 1))
    for (failAfter of [1, 2]) {
      expect(() => bakeFireImpostors(renderer as unknown as WebGPURenderer, plants, map, 48)).toThrow('the device is gone')
      expect([target, renderer.autoClear, live.size]).toEqual([null, true, 0])
    }
  })
})
