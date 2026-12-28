#!/usr/bin/env node
/**
 * Build a biome ground pack (#762, #926): four surfaces in, two 8-layer KTX2 arrays out.
 *
 *   layers 0..3  sRGB albedo of the four roles (wall rock, loose rock, shore or bed, ground cover)
 *   layers 4..7  linear tangent-space normal XY (OpenGL convention) with roughness in B
 *
 * One file per tier: <id>-512.ktx2 for phones and <id>-1k.ktx2 for desktops, Basis Universal
 * ETC1S with a full mip chain, read at run time by src/world/terrain/pbrTerrainPackLoad.ts and
 * held to the per-download ceilings in tools/build-size-check.mjs.
 *
 * Usage:
 *   node tools/terrain-pack-build.mjs <sourceDir> --encoder <dir> [--out src/assets/terrain] [--tier mobile|desktop]
 *   node tools/terrain-pack-build.mjs <sourceDir> --means      print the averages only; needs no encoder
 *
 * <sourceDir> stays OUTSIDE the repository (a folder under /tmp). It holds the source maps and a
 * pack.json that names them, so no third-party file name ever enters the repository:
 *
 *   {
 *     "id": "tropic",
 *     "layers": [
 *       { "source": "<file prefix>", "roughness": [0.78, 0.94] },   wall rock
 *       { "source": "<file prefix>", "roughness": [0.55, 0.9] },    loose rock
 *       { "source": "<file prefix>", "roughness": [0.6, 0.92] },    shore or bed
 *       { "source": "<file prefix>", "roughness": [0.85, 0.97] }    ground cover
 *     ],
 *     "tiers": { "mobile": { "quality": 195 }, "desktop": { "quality": 120 } }   optional
 *   }
 *
 * A layer may also carry "even": [cells, amount]. It takes that share (0..1) of the brightness and
 * hue differences wider than 1/cells of the tile out of the albedo, keeping its average. Those wide
 * blotches are what the eye catches repeating across a hillside; the generated ground supplies the
 * broad variation instead.
 *
 * "calm": limit does the same for the few marks that stand out at 1/80 and 1/32 of the tile, in the
 * albedo and in the relief: none keeps more than about limit times the usual difference there. A dent
 * that stands out is what gives a small tile away on a cliff. The finer grain stays as it is.
 *
 * For each layer it reads <prefix>_diff*.{jpg,png,webp} and <prefix>_nor_gl*.{...}, and
 * <prefix>_rough*.{...} when present. Sources must tile and must be public domain (CC0); keep
 * the origin record of each (the site's own info file) beside it in <sourceDir>.
 *
 * Encoder: ktx2-encoder 0.6.0 (Basis Universal 2.50), the version every shipped pack was made
 * with. It is not a dependency of this repository. Install it once anywhere outside the
 * repository and pass that folder:
 *
 *   mkdir -p /tmp/mira-pack-encoder && cd /tmp/mira-pack-encoder && npm init -y && npm install ktx2-encoder@0.6.0
 *   node tools/terrain-pack-build.mjs /tmp/my-pack-sources --encoder /tmp/mira-pack-encoder
 *
 * Image reading uses this repository's own sharp (or one installed beside the encoder). The run
 * prints each file's bytes, each albedo layer's mean linear colour, each layer's average roughness and its average lean,
 * which go in the pack's `mean`, (the wall's) `wallRoughness` and `lean` in src/world/terrain/pbrTerrainPackRegistry.ts.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'

const ENCODER_VERSION = '0.6.0'
const KiB = 1024

/** Tier defaults: the settings Alpine's shipped pack was encoded with. */
export const TIERS = {
  mobile: { suffix: '512', size: 512, quality: 195, compression: 2 },
  desktop: { suffix: '1k', size: 1024, quality: 120, compression: 2 },
}

function fail(line) {
  console.error(`terrain-pack-build: ${line}`)
  process.exit(1)
}

function parseArgs(argv) {
  const args = { sourceDir: null, encoder: process.env.MIRA_PACK_ENCODER ?? null, out: 'src/assets/terrain', tier: null, means: false }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--encoder') args.encoder = argv[++i]
    else if (a === '--out') args.out = argv[++i]
    else if (a === '--tier') args.tier = argv[++i]
    else if (a === '--means') args.means = true
    else if (!args.sourceDir) args.sourceDir = a
    else fail(`unexpected argument ${a}`)
  }
  return args
}

/** The file in `dir` that starts with `<prefix>_<kind>` and is an image, or null. */
function findMap(dir, prefix, kind) {
  const start = `${prefix}_${kind}`
  const hit = readdirSync(dir).filter(f => f.startsWith(start) && /\.(jpe?g|png|webp)$/i.test(f)).sort()
  return hit.length ? join(dir, hit[0]) : null
}

async function loadEncoder(dir) {
  const how = `install it with: mkdir -p /tmp/mira-pack-encoder && cd /tmp/mira-pack-encoder && npm init -y && npm install ktx2-encoder@${ENCODER_VERSION}, then pass --encoder /tmp/mira-pack-encoder`
  if (!dir) fail(`ktx2-encoder ${ENCODER_VERSION} is needed and is not a repository dependency; ${how}`)
  const root = join(resolve(dir), 'node_modules', 'ktx2-encoder')
  if (!existsSync(join(root, 'package.json'))) fail(`no ktx2-encoder under ${dir}; ${how}`)
  const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version
  if (version !== ENCODER_VERSION) fail(`ktx2-encoder ${version} found under ${dir}, but packs are built with ${ENCODER_VERSION}; ${how}`)
  const { NodeBasisEncoder } = await import(pathToFileURL(join(root, 'dist', 'node', 'NodeBasisEncoder.js')).href)
  return new NodeBasisEncoder().init()
}

async function loadSharp(encoderDir) {
  try {
    return (await import('sharp')).default
  } catch {
    // A checkout without node_modules: use a sharp installed beside the encoder, if there is one.
    const beside = encoderDir && join(resolve(encoderDir), 'node_modules', 'sharp', 'package.json')
    if (beside && existsSync(beside)) return createRequire(beside)('sharp')
    fail('sharp is missing; run npm ci in the repository first, or npm install sharp beside the encoder')
  }
}

function encodeArray(basis, slices, tier) {
  const encoder = new basis.BasisEncoder()
  try {
    encoder.setCreateKTX2File(true)
    encoder.setTexType(1) // 2D array
    encoder.setMipGen(true)
    // The smaller sizes are averaged as light, which the colours need. The normals share the file and the
    // setting, so strong relief picks up a lean as it shrinks (up to 0.13). Do not switch it off with
    // setMipSRGB(false) to cure that: far colours would darken by 1 to 14 percent.
    // tests/world/terrain-pack-lean-926.test.ts holds what the lean may do to the light.
    encoder.setYFlip(false)
    // A linear file: the normal and roughness layers must read exact values, and the shader
    // decodes the albedo layers from sRGB itself.
    encoder.setPerceptual(false)
    if (typeof encoder.setKTX2AndBasisSRGBTransferFunc === 'function') encoder.setKTX2AndBasisSRGBTransferFunc(false)
    else encoder.setKTX2SRGBTransferFunc(false)
    encoder.setUASTC(false)
    encoder.setQualityLevel(tier.quality)
    if (typeof encoder.setETC1SCompressionLevel === 'function') encoder.setETC1SCompressionLevel(tier.compression)
    else encoder.setCompressionLevel(tier.compression)
    slices.forEach((s, i) => {
      if (encoder.setSliceSourceImage(i, s, tier.size, tier.size, 0) === false) throw new Error(`slice ${i} was refused`)
    })
    const buf = new Uint8Array(slices.length * tier.size * tier.size * 6 + 262144)
    const len = encoder.encode(buf)
    if (!len) throw new Error('the encoder returned nothing')
    return buf.slice(0, len)
  } finally {
    encoder.delete()
  }
}

/** Mean linear colour as the ground shader reads a layer (pow 2.2). */
function meanLinear(rgba) {
  const sum = [0, 0, 0], n = rgba.length / 4
  for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) sum[c] += (rgba[i * 4 + c] / 255) ** 2.2
  return sum.map(v => v / n)
}

/**
 * Take `amount` of the differences wider than 1/cells of the tile out of an albedo, in linear light
 * and keeping its mean: each texel is divided by the tile's own blur (a cells x cells average read
 * back bilinearly, wrapping at the edges so the result still tiles).
 */
export function evenOut(rgba, size, cells, amount) {
  const step = size / cells, low = new Float64Array(cells * cells * 3)
  const linear = Float64Array.from({ length: 256 }, (_, v) => (v / 255) ** 2.2)
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const at = (Math.floor(y / step) * cells + Math.floor(x / step)) * 3
    for (let c = 0; c < 3; c++) low[at + c] += linear[rgba[(y * size + x) * 4 + c]] / (step * step)
  }
  const mean = [0, 1, 2].map(c => { let t = 0; for (let i = 0; i < cells * cells; i++) t += low[i * 3 + c]; return t / (cells * cells) })
  const out = Uint8Array.from(rgba), wrap = i => (i + cells) % cells
  for (let y = 0; y < size; y++) {
    const v = (y + 0.5) / step - 0.5, y0 = Math.floor(v), fy = v - y0
    for (let x = 0; x < size; x++) {
      const u = (x + 0.5) / step - 0.5, x0 = Math.floor(u), fx = u - x0
      const a = (wrap(y0) * cells + wrap(x0)) * 3, b = (wrap(y0) * cells + wrap(x0 + 1)) * 3
      const d = (wrap(y0 + 1) * cells + wrap(x0)) * 3, e = (wrap(y0 + 1) * cells + wrap(x0 + 1)) * 3
      const o = (y * size + x) * 4
      for (let c = 0; c < 3; c++) {
        const blur = (low[a + c] * (1 - fx) + low[b + c] * fx) * (1 - fy) + (low[d + c] * (1 - fx) + low[e + c] * fx) * fy
        const lit = linear[rgba[o + c]] * (mean[c] / Math.max(blur, 1e-4)) ** amount
        out[o + c] = Math.round(255 * Math.min(1, lit) ** (1 / 2.2))
      }
    }
  }
  return out
}

/** Gaussian blur of one plane of a tile, wrapping at its edges. */
function blurTile(plane, size, sigma) {
  const r = Math.ceil(sigma * 3), weights = Float64Array.from({ length: 2 * r + 1 }, (_, i) => Math.exp(-((i - r) ** 2) / (2 * sigma * sigma)))
  const total = weights.reduce((a, b) => a + b, 0)
  // Two passes along the rows, each turning the tile, so every read runs through memory in order.
  const pass = from => {
    const out = new Float64Array(size * size), row = new Float64Array(size + 2 * r)
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < row.length; x++) row[x] = from[y * size + (((x - r) % size) + size) % size]
      for (let x = 0; x < size; x++) {
        let sum = 0
        for (let i = 0; i < weights.length; i++) sum += weights[i] * row[x + i]
        out[x * size + y] = sum / total
      }
    }
    return out
  }
  return pass(pass(plane))
}

/**
 * Hold back the marks that stand out of a surface, in its albedo and its relief, keeping both averages: at each
 * scale a difference from the tile's average is bent toward `limit` times the usual (root mean square) one.
 */
export function calmMarks(rgba, normal, size, limit, scales = [80, 32]) {
  const n = size * size, average = plane => plane.reduce((a, b) => a + b, 0) / n
  const lit = [0, 1, 2].map(c => Float64Array.from({ length: n }, (_, i) => (rgba[i * 4 + c] / 255) ** 2.2))
  const tilt = [0, 1].map(c => Float64Array.from({ length: n }, (_, i) => normal[i * 4 + c] / 127.5 - 1))
  const means = lit.map(average)
  const bend = (difference, most) => most * Math.tanh(difference / most)
  for (const cells of scales) {
    const sigma = size / cells
    const light = blurTile(Float64Array.from({ length: n }, (_, i) => lit[0][i] * 0.2126 + lit[1][i] * 0.7152 + lit[2][i] * 0.0722), size, sigma).map(v => Math.log(Math.max(v, 1e-5)))
    const usual = average(light)
    const most = Math.max(1e-6, limit * Math.sqrt(average(light.map(v => (v - usual) ** 2))))
    for (let i = 0; i < n; i++) {
      const gain = Math.exp(bend(light[i] - usual, most) - (light[i] - usual))
      for (const plane of lit) plane[i] *= gain
    }
    const broad = tilt.map(plane => { const b = blurTile(plane, size, sigma), mean = average(b); return b.map(v => v - mean) })
    const steepest = Math.max(1e-6, limit * Math.sqrt(average(broad[0].map((v, i) => v * v + broad[1][i] ** 2))))
    for (let i = 0; i < n; i++) {
      const steep = Math.hypot(broad[0][i], broad[1][i])
      if (steep < 1e-9) continue
      const less = bend(steep, steepest) / steep - 1
      tilt[0][i] += broad[0][i] * less
      tilt[1][i] += broad[1][i] * less
    }
  }
  const albedo = Uint8Array.from(rgba), relief = Uint8Array.from(normal), byte = v => Math.round(Math.max(0, Math.min(255, v)))
  lit.forEach((plane, c) => {
    const keep = means[c] / average(plane)
    for (let i = 0; i < n; i++) albedo[i * 4 + c] = byte(255 * (plane[i] * keep) ** (1 / 2.2))
  })
  tilt.forEach((plane, c) => { for (let i = 0; i < n; i++) relief[i * 4 + c] = byte((plane[i] + 1) * 127.5) })
  return { albedo, relief }
}

function percentile(sorted, q) {
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.round(q * (sorted.length - 1))))]
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  if (!args.sourceDir) fail('usage: node tools/terrain-pack-build.mjs <sourceDir> --encoder <dir> [--out src/assets/terrain] [--tier mobile|desktop]')
  const sourceDir = resolve(args.sourceDir)
  const recipePath = join(sourceDir, 'pack.json')
  if (!existsSync(recipePath)) fail(`${recipePath} is missing; see the header of this file for its shape`)
  const recipe = JSON.parse(readFileSync(recipePath, 'utf8'))
  if (!/^[a-z0-9-]+$/.test(recipe.id ?? '')) fail('pack.json needs an "id" of lower-case letters, digits and dashes')
  if (!Array.isArray(recipe.layers) || recipe.layers.length !== 4) fail('pack.json needs exactly four layers: wall rock, loose rock, shore or bed, ground cover')
  const tiers = Object.entries(TIERS)
    .filter(([name]) => !args.tier || args.tier === name)
    .map(([name, base]) => ({ name, ...base, ...(recipe.tiers?.[name] ?? {}) }))
  if (!tiers.length) fail(`unknown tier ${args.tier}`)

  const sharp = await loadSharp(args.encoder)
  const basis = args.means ? null : await loadEncoder(args.encoder)
  if (!args.means) mkdirSync(args.out, { recursive: true })

  const rgba = async (file, size) => new Uint8Array(await sharp(file).resize(size, size, { kernel: 'lanczos3' }).removeAlpha().ensureAlpha().raw().toBuffer())

  for (const tier of tiers) {
    const albedo = []
    const relief = []
    const means = [], roughness = [], leans = []
    for (const [i, layer] of recipe.layers.entries()) {
      const diff = findMap(sourceDir, layer.source, 'diff')
      const nor = findMap(sourceDir, layer.source, 'nor_gl')
      const rough = findMap(sourceDir, layer.source, 'rough')
      if (!diff || !nor) fail(`layer ${i} (${layer.source}): needs <prefix>_diff* and <prefix>_nor_gl* images in ${sourceDir}`)
      const [lo, hi] = layer.roughness ?? [0.75, 0.95]
      const [cells, amount] = layer.even ?? [1, 0]
      if (tier.size % cells) fail(`layer ${i}: "even" cells must divide ${tier.size}`)
      const read = await rgba(diff, tier.size)
      const evened = amount ? evenOut(read, tier.size, cells, amount) : read
      const normals = await rgba(nor, tier.size)
      const { albedo: d, relief: n } = layer.calm ? calmMarks(evened, normals, tier.size, layer.calm) : { albedo: evened, relief: normals }
      means.push(meanLinear(d))
      const r = rough ? await rgba(rough, tier.size) : null
      const texels = tier.size * tier.size
      // A measured roughness map keeps its own pattern, stretched between its 2nd and 98th
      // percentile onto the layer's range. Without one, roughness is read from the surface:
      // dark and steep is rough, pale and flat is smoother (how Alpine's layers were made).
      let r0 = 0, r1 = 255
      if (r) {
        const sorted = Uint8Array.from({ length: texels }, (_, k) => r[k * 4]).sort()
        r0 = percentile(sorted, 0.02)
        r1 = Math.max(r0 + 1, percentile(sorted, 0.98))
      }
      const out = new Uint8Array(texels * 4)
      for (let k = 0; k < texels; k++) {
        const o = k * 4
        let t
        if (r) {
          t = Math.max(0, Math.min(1, (r[o] - r0) / (r1 - r0)))
        } else {
          const luma = (d[o] * 0.299 + d[o + 1] * 0.587 + d[o + 2] * 0.114) / 255
          const flat = Math.max(0, Math.min(1, (n[o + 2] - 128) / 127))
          t = Math.max(0, Math.min(1, 1 - luma * 0.55 - flat * 0.35 + 0.15))
        }
        out[o] = n[o]
        out[o + 1] = n[o + 1]
        out[o + 2] = Math.round((lo + (hi - lo) * t) * 255)
        out[o + 3] = 255
      }
      let sum = 0
      for (let k = 0; k < texels; k++) sum += out[k * 4 + 2]
      roughness.push(sum / texels / 255)
      leans.push([0, 1].map(c => { let t = 0; for (let k = 0; k < texels; k++) t += out[k * 4 + c]; return t / texels / 127.5 - 1 }))
      albedo.push(d)
      relief.push(out)
    }
    const printed = `mean [${means.map(m => `[${m.map(v => v.toFixed(3)).join(', ')}]`).join(', ')}], average roughness [${roughness.map(v => v.toFixed(3)).join(', ')}], lean [${leans.map(l => `[${l.map(v => v.toFixed(3)).join(', ')}]`).join(', ')}]`
    if (args.means) { console.log(`TERRAIN PACK ${recipe.id} ${tier.name}: ${printed}`); continue }
    const t0 = performance.now()
    const file = encodeArray(basis, [...albedo, ...relief], tier)
    const name = `${recipe.id}-${tier.suffix}.ktx2`
    writeFileSync(join(args.out, name), file)
    console.log(`TERRAIN PACK ${name}: ${file.length} bytes (${(file.length / KiB).toFixed(1)} KiB), ${tier.size}x${tier.size} x 8 layers, ETC1S quality ${tier.quality}, ${Math.round(performance.now() - t0)} ms`)
    console.log(`  ${printed}`)
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(new URL(import.meta.url).pathname)) {
  main().catch(err => fail(String(err?.stack ?? err)))
}
