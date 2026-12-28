/**
 * #926: a ground photograph roughens a hill, it never tips it. A photographed surface that leans on average shades
 * every slope it lies on as if the slope faced another way: Desert's far walls stood up to a fifth brighter at noon.
 */
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { PACK_ROLE_COVER, PACK_ROLE_LOOSE, PACK_ROLE_SHORE, PACK_ROLE_WALL, TERRAIN_PBR_PACKS, TERRAIN_PBR_PACK_IDS, packNormalLayer } from '../../src/world/terrain/pbrTerrainPackRegistry'

const require = createRequire(import.meta.url)
const basisDir = join(dirname(require.resolve('three/package.json')), 'examples/jsm/libs/basis')
const RGBA32 = 13
/** What material.ts multiplies a photograph's relief by before it bends the surface. */
const NORMAL_STRENGTH = 0.55
/**
 * A slope of 45 degrees lit from its side changes its light by about as much as it is tipped, at any hour. So the
 * share of light a lean moves is the lean itself, times the layer's relief. The full size, seen close, may move it by
 * 2 percent: no eye finds that. The smaller sizes, seen far off, stay inside the 10 percent by which photographs may
 * change a hill at all. A tile under four pixels wide is not asked: it is drawn past 300 m, where relief fades out.
 */
const CLOSE = 0.02, FAR = 0.1, SMALLEST = 4

async function openPack(file: string) {
  const load = new Function('module', 'exports', 'require', '__filename', '__dirname', `${readFileSync(join(basisDir, 'basis_transcoder.js'), 'utf8')};return BASIS`)
  const basis = await load({}, {}, require, join(basisDir, 'basis_transcoder.js'), basisDir)({ wasmBinary: readFileSync(join(basisDir, 'basis_transcoder.wasm')) })
  basis.initializeBasis()
  const ktx = new basis.KTX2File(new Uint8Array(readFileSync(new URL(`../../src/assets/terrain/${file}`, import.meta.url))))
  expect(ktx.isValid() && ktx.startTranscoding()).toBeTruthy()
  /** The average lean (red, green) of one size of one layer, as the shader reads it. */
  const leanOf = (layer: number, level: number): [number, number] => {
    const px = new Uint8Array(ktx.getImageTranscodedSizeInBytes(level, layer, 0, RGBA32))
    expect(ktx.transcodeImage(px, level, layer, 0, RGBA32, 0, -1, -1)).toBeTruthy()
    const average = (channel: number) => { let sum = 0; for (let i = channel; i < px.length; i += 4) sum += px[i]; return sum / (px.length / 4) / 127.5 - 1 }
    return [average(0), average(1)]
  }
  return { leanOf, width: ktx.getWidth() as number, levels: ktx.getLevels() as number }
}

describe('the lean of the ground photographs (#926)', () => {
  for (const id of TERRAIN_PBR_PACK_IDS) for (const size of ['512', '1k']) {
    const { ground } = TERRAIN_PBR_PACKS[id]
    if (ground.kind !== 'layered') continue
    it(`${id} ${size}: no layer tips the hill it lies on, close by or far off`, async () => {
      const pack = await openPack(`${id}-${size}.ktx2`)
      for (const role of [PACK_ROLE_WALL, PACK_ROLE_LOOSE, PACK_ROLE_SHORE, PACK_ROLE_COVER] as const) {
        for (let level = 0; level < pack.levels && pack.width >> level >= SMALLEST; level++) {
          const [red, green] = pack.leanOf(packNormalLayer(role), level), [r, g] = ground.look.lean[role]
          const light = Math.hypot(red - r, green - g) * ground.look.relief[role] * NORMAL_STRENGTH
          expect(light, `layer ${role} at ${pack.width >> level} pixels`).toBeLessThan(level ? FAR : CLOSE)
        }
      }
    })
  }
})
