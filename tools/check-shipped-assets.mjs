#!/usr/bin/env node
// Release check for the owner's rule of 15 November 2026 (AGENTS.md, ops/DECISIONS.md):
// no recorded audio and no pre-generated bitmaps ship. Music, cues and wind are synthesised;
// images are shaders, vectors or generated at run time. The only bitmaps allowed are the
// ones platforms demand (install icons and the social share card) and the Welcome guide's
// curated pictures, which load only once the player opens it (ABOUT_PICTURES below).
// Vehicle models for sci-fi craft are generated in the game and lab; sculpted Option C (#783)
// vehicle geometry GLBs are permitted only under hashed assets/vehicles/ when texture-free and
// EXT_meshopt_compression-encoded. Uncompressed authoring controls stay in tools/models/.
//
//   node tools/check-shipped-assets.mjs            # checks dist/ (the built site)
//   node tools/check-shipped-assets.mjs public     # checks the static source folder
//   node tools/check-shipped-assets.mjs dist --allow models/textures/x.png
//
// Exits 1 and lists every offending file with its size. `--allow` exists only so a release
// can name a file another lane is still removing; it prints what it let through.
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import { basename, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

export const GLB = /\.glb$/i
/**
 * Option C (#783): content-hashed, Vite-emitted, build-generated vehicle geometry GLBs.
 * Must live under assets/vehicles/<slug>.<hash>.glb so stray, unhashed, or public/ models fail.
 */
// Approval is by name. A Cyber review export may pass validation without being in dist.
export const VEHICLE_MODELS = ['omega-base', 'omega-standard', 'omega-behemoth', 'omega-leviathan', 'omega-tracks', 'cyber-base']
export const VEHICLE_GLB = new RegExp('^assets/vehicles/(?:' + VEHICLE_MODELS.join('|') + ')\\.[A-Za-z0-9_-]{8,}\\.glb$')
export const VEHICLE_LIMITS = {
  maxVehicleGlbBytes: 400 * 1024,
  maxVehicleGlbGzipBytes: 250 * 1024,
}
/**
 * Biome KTX2 PBR terrain packs (#762): content-hashed, Vite-emitted 8-layer compressed texture
 * arrays under assets/terrain/<slug>.<hash>.ktx2 (lazy-loaded per biome, 1 shader binding).
 */
export const TERRAIN_KTX2 = /^assets\/terrain\/[a-z0-9-]+\.[A-Za-z0-9_-]{8,}\.ktx2$/
/** Lazy-loaded Basis Universal transcoder assets emitted beside biome KTX2 terrain packs (#762). */
export const TERRAIN_BASIS = /^assets\/terrain\/basis\/basis_transcoder\.(js|wasm)$/
export const AUDIO = /\.(mp3|wav|ogg|oga|opus|m4a|aac|flac|aiff?|wma|mid|midi|weba)$/i
export const IMAGE = /\.(png|jpe?g|webp|gif|bmp|ico|avif|tga|tiff?|ktx2?|hdr|exr|dds|basis)$/i

const KTX2_MAGIC = Buffer.from([0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a])

/**
 * Inspect a KTX2 binary header for biome terrain PBR pack compliance (#762):
 *   - valid 12-byte KTX2 identifier
 *   - 2D texture array with pixelDepth === 0, faceCount === 1, layerCount === 8
 *   - dimensions <= 1024x1024 with full mip chain (levelCount >= 8)
 *   - compressed with BasisLZ/ETC1S (1) or UASTC+Zstd (2)
 * Returns an array of human-readable problem strings (empty when valid).
 */
export function inspectTerrainKtx2(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 48) return ['truncated or invalid KTX2 header']
  if (!buf.subarray(0, 12).equals(KTX2_MAGIC)) return ['invalid KTX2 magic identifier']
  const width = buf.readUInt32LE(20)
  const height = buf.readUInt32LE(24)
  const depth = buf.readUInt32LE(28)
  const layers = buf.readUInt32LE(32)
  const faces = buf.readUInt32LE(36)
  const levels = buf.readUInt32LE(40)
  const supercomp = buf.readUInt32LE(44)
  const problems = []
  if (width === 0 || height === 0 || width > 1024 || height > 1024) {
    problems.push(`dimensions ${width}x${height} outside allowed 1..1024 range`)
  }
  if (depth !== 0) problems.push(`pixelDepth ${depth} must be 0 (2D array)`)
  if (layers !== 8) problems.push(`layerCount ${layers} must be 8 (4 albedo + 4 normal/roughness)`)
  if (faces !== 1) problems.push(`faceCount ${faces} must be 1`)
  if (levels < 8) problems.push(`levelCount ${levels} must be >= 8 (full mip chain required)`)
  if (supercomp !== 1 && supercomp !== 2) {
    problems.push(`unsupported supercompressionScheme ${supercomp} (expected 1 BasisLZ/ETC1S or 2 Zstd/UASTC)`)
  }
  return problems
}

const GLB_MAGIC = 0x46546c67 // "glTF"
const GLB_JSON_CHUNK = 0x4e4f534a // "JSON"

/**
 * Inspect a GLB binary's JSON chunk for Option C (#783) compliance:
 *   - valid GLB v2 header and JSON chunk
 *   - geometry-only: zero embedded `images` or `textures` (and no external buffer URIs)
 *   - compressed with `EXT_meshopt_compression` (and never `KHR_draco_mesh_compression`)
 * Returns an array of human-readable problem strings (empty when valid).
 */
export function inspectVehicleGlb(buf, limits = VEHICLE_LIMITS, gzipBytes) {
  if (!Buffer.isBuffer(buf) || buf.length < 20) return ['truncated or invalid GLB header']
  if (buf.readUInt32LE(0) !== GLB_MAGIC) return ['invalid GLB magic header']
  const version = buf.readUInt32LE(4)
  if (version !== 2) return [`unsupported GLB version ${version} (expected 2)`]
  const totalLen = buf.readUInt32LE(8)
  if (totalLen !== buf.length) return ['GLB length does not match buffer']
  const chunkLen = buf.readUInt32LE(12)
  const chunkType = buf.readUInt32LE(16)
  if (chunkType !== GLB_JSON_CHUNK || 20 + chunkLen > buf.length) return ['missing or truncated GLB JSON chunk']

  let gltf
  try {
    gltf = JSON.parse(buf.subarray(20, 20 + chunkLen).toString('utf8'))
  } catch {
    return ['malformed GLB JSON chunk']
  }
  if (!gltf || typeof gltf !== 'object' || Array.isArray(gltf)) return ['GLB JSON root is not an object']

  const problems = []
  if (buf.length > limits.maxVehicleGlbBytes) problems.push(`vehicle GLB exceeds raw ceiling (${buf.length} B)`)
  gzipBytes ??= gzipSync(buf, { level: 6 }).length
  if (gzipBytes > limits.maxVehicleGlbGzipBytes) problems.push(`vehicle GLB exceeds gzip ceiling (${gzipBytes} B)`)
  if (Array.isArray(gltf.images) && gltf.images.length > 0) {
    problems.push(`contains ${gltf.images.length} embedded image(s); vehicle GLBs must be texture-free`)
  }
  if (Array.isArray(gltf.textures) && gltf.textures.length > 0) {
    problems.push(`contains ${gltf.textures.length} texture(s); vehicle GLBs must be texture-free`)
  }
  if (Array.isArray(gltf.buffers) && gltf.buffers.some((b) => b && typeof b.uri === 'string' && b.uri.length > 0)) {
    problems.push('references external or data-URI buffers')
  }
  const exts = Array.isArray(gltf.extensionsUsed) ? gltf.extensionsUsed : []
  if (exts.includes('KHR_draco_mesh_compression')) {
    problems.push('uses forbidden KHR_draco_mesh_compression (use EXT_meshopt_compression)')
  }
  const required = Array.isArray(gltf.extensionsRequired) ? gltf.extensionsRequired : []
  for (const ext of ['EXT_meshopt_compression', 'KHR_mesh_quantization']) {
    if (!exts.includes(ext) || !required.includes(ext)) problems.push(`missing required ${ext} extension`)
  }
  // A declaration alone is not compression. Check the byte ranges in the binary payload too.
  const bin = 20 + chunkLen
  if (bin + 8 > totalLen || buf.readUInt32LE(bin + 4) !== 0x004e4942
      || bin + 8 + buf.readUInt32LE(bin) !== totalLen) {
    problems.push('missing or invalid GLB binary chunk')
  } else if (!Array.isArray(gltf.bufferViews) || !gltf.bufferViews.length || gltf.bufferViews.some(view => {
    const packed = view?.extensions?.EXT_meshopt_compression
    const start = packed?.byteOffset ?? 0
    return packed?.buffer !== 0 || !Number.isSafeInteger(start) || start < 0
      || !Number.isSafeInteger(packed.byteLength) || packed.byteLength <= 0
      || start + packed.byteLength > buf.readUInt32LE(bin)
  })) {
    problems.push('missing or invalid EXT_meshopt_compression buffer view')
  }
  return problems
}
/** Bitmaps a platform requires. Paths are relative to the checked folder. */
// Only the active mira3 install icon set (BRAND_SET in src/ui/brand/LogoMark.ts).
// Legacy unprefixed/mira-/mira2- sets and static mira3-share.png were purged in #476
// (archived releases serve their own copies from R2; the share card is generated at build time).
export const REQUIRED_BITMAPS = [
  'brand/mira3-install1-apple-touch-icon.png', 'brand/mira3-install1-icon-192.png',
  'brand/mira3-install1-icon-512.png', 'brand/mira3-install1-icon-maskable-512.png',
]
/**
 * The owner's one content exception (AGENTS.md): curated About pictures, the Welcome guide's
 * screenshots, fetched only after the player deliberately opens it. Only web-sized WebP made by
 * tools/welcome-images.mjs pass; tools/runtime-assets-check.mjs and the about and
 * discoverability browser checks prove none loads in ordinary play.
 */
/**
 * The social share card, rendered by the build (tools/brand/share-card.mjs) and named by its
 * content hash, because a released version keeps its own card at its own address (index.html's
 * og:image). Never tracked: tests/ops/no-bitmaps.test.ts keeps it out of the repository.
 */
export const SHARE_CARDS = /^brand\/share-[0-9a-f]{8}\.png$/
const ARCHIPELAGO_INVITE = /^assets\/archipelago-invite-[0-9a-f]{8}\.webp$/
export const ABOUT_PICTURES = /^welcome\/[a-z0-9-]+-1280\.webp$/

/**
 * A built site's share card (tools/brand/share-card.mjs, emitted by the build): index.html's
 * og:image and twitter:image name one file under brand/, it exists in the build, it is a PNG of
 * the size og:image:width and og:image:height declare, and it is a SHARE_CARDS name. Returns the
 * problems; none for a folder without an index.html (public/).
 */
export function shareCardProblems(dir) {
  const index = join(dir, 'index.html')
  if (!existsSync(index)) return []
  const html = readFileSync(index, 'utf8')
  const tag = (name) => new RegExp(`<meta (?:property|name)="${name}" content="([^"]*)"`).exec(html)?.[1] ?? ''
  const urls = ['og:image', 'twitter:image'].map(tag), problems = []
  if (urls[0] !== urls[1]) problems.push(`og:image and twitter:image differ: ${urls.join(', ')}`)
  const path = urls[0] ? new URL(urls[0]).pathname.slice(1) : ''
  if (!SHARE_CARDS.test(path)) return [...problems, `og:image names ${urls[0] || 'nothing'}, not a built share card (brand/share-<hash>.png)`]
  const file = join(dir, path)
  if (!existsSync(file)) return [...problems, `the share card ${path} is not in ${dir}`]
  const png = readFileSync(file), size = [png.readUInt32BE(16), png.readUInt32BE(20)], want = [Number(tag('og:image:width')), Number(tag('og:image:height'))]
  if (png.subarray(1, 4).toString() !== 'PNG' || size.join() !== want.join()) problems.push(`the share card ${path} is ${size.join(' x ')}, the tags declare ${want.join(' x ')}`)
  return problems
}

function walk(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) walk(path, out)
    else if (entry.isFile()) out.push(path)
  }
  return out
}

/** Report GLBs, recorded audio and bitmaps outside the approved paths. */
export function findForbidden(dir, allow = []) {
  const allowed = new Set([...REQUIRED_BITMAPS, ...allow])
  const audio = [], images = [], models = [], waived = []
  for (const path of walk(dir)) {
    const name = relative(dir, path).split(sep).join('/')
    // Frozen earlier releases (tools/frozen-versions.mjs) ship unchanged, as they were when
    // each passed this check. They are what a judge is promised, so they are not re-judged.
    if (name.startsWith('v/')) continue
    if (GLB.test(name)) {
      if (VEHICLE_GLB.test(name)) {
        const buf = readFileSync(path)
        const problems = inspectVehicleGlb(buf)
        if (problems.length === 0) continue
        if (allow.includes(name)) waived.push({ path: name, bytes: buf.length })
        else models.push({ path: name, bytes: buf.length, reason: problems.join('; ') })
        continue
      }
      const item = { path: name, bytes: statSync(path).size }
      if (allow.includes(name)) waived.push(item)
      else models.push(item)
      continue
    }
    const kind = AUDIO.test(name) ? audio : IMAGE.test(name) ? images : null
    if (!kind) continue
    if (kind === images && TERRAIN_KTX2.test(name)) {
      const buf = readFileSync(path)
      const problems = inspectTerrainKtx2(buf)
      if (problems.length === 0) continue
      if (allow.includes(name)) waived.push({ path: name, bytes: buf.length })
      else images.push({ path: name, bytes: buf.length, reason: problems.join('; ') })
      continue
    }
    const item = { path: name, bytes: statSync(path).size }
    if (kind === images && (ABOUT_PICTURES.test(name) || SHARE_CARDS.test(name) || ARCHIPELAGO_INVITE.test(name))) continue
    if (!allowed.has(name)) kind.push(item)
    else if (allow.includes(name)) waived.push(item)
  }
  return { audio, images, models, waived }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2), allow = []
  // Blender checks a packed file in staging before replacing any existing asset.
  if (args[0] === '--vehicle') {
    const file = args[1]
    const bytes = readFileSync(file)
    const gzip = gzipSync(bytes, { level: 6 }).length
    const problems = inspectVehicleGlb(bytes, VEHICLE_LIMITS, gzip)
    if (!VEHICLE_MODELS.includes(basename(file, '.glb'))) problems.push('unapproved model name')
    if (problems.length) {
      console.error(basename(file), problems.join(', '))
      process.exit(1)
    }
    console.log(JSON.stringify({ model: basename(file), raw: bytes.length, gzip }))
    process.exit(0)
  }
  let dir = 'dist'
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--allow') allow.push(args[++i])
    else dir = args[i]
  }
  let found
  try { found = findForbidden(dir, allow) } catch (error) { console.error(`check-shipped-assets: cannot read ${dir}: ${error.message}`); process.exit(2) }
  const line = (f) => `  ${f.path} (${f.bytes.toLocaleString('en-US')} bytes${f.reason ? `: ${f.reason}` : ''})`
  for (const f of found.waived) console.log(`waived by --allow:${line(f)}`)
  if (found.audio.length) console.error(`Shipped audio files are not allowed. Synthesise the sound instead:\n${found.audio.map(line).join('\n')}`)
  if (found.images.length) console.error(`Shipped bitmaps are not allowed unless a platform requires them. Generate them instead:\n${found.images.map(line).join('\n')}`)
  if (found.models.length) console.error(`Forbidden GLB files in the published package:\n${found.models.map(line).join('\n')}`)
  const card = shareCardProblems(dir)
  if (card.length) console.error(`The share card is wrong:\n${card.map((p) => `  ${p}`).join('\n')}`)
  if (found.audio.length || found.images.length || found.models.length || card.length) process.exit(1)
  console.log(`check-shipped-assets: ${dir} ships no forbidden GLBs, audio files or unrequired bitmaps${existsSync(join(dir, 'index.html')) ? ', and its share card is built and the declared size' : ''}`)
}
