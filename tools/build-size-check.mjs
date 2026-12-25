#!/usr/bin/env node
/**
 * Hard blocking build-size & zero-video release gate (#476, Option C #783, Terrain PBR #762).
 *
 * Inspects a built `dist/` folder (excluding source maps `.map`, `.assetsignore`, and frozen
 * `v/` archive metadata), prints a concise category breakdown table, and exits 1 if:
 *   1. Any video/animated-gif binary (`.mp4`, `.mov`, `.webm`, `.avi`, `.gif`) ships in `dist/`.
 *   2. Total deployed size, not counting biome ground packs, exceeds `maxTotalRawBytes` or
 *      `maxTotalGzipBytes`.
 *   3. Any stray, uncompressed, Draco, or textured GLB ships, any compressed vehicle GLB
 *      under `assets/vehicles/` exceeds `maxVehicleGlbBytes`, or all vehicle GLBs together
 *      exceed `maxTotalVehicleGlbBytes`.
 *   4. Any stray, unhashed, or malformed `.ktx2` ships, any mobile (<= 512 px) terrain KTX2
 *      pack exceeds `maxTerrainKtx2MobileBytes`, or any desktop (<= 1024 px) terrain KTX2 pack
 *      exceeds `maxTerrainKtx2DesktopBytes`. Those are what one world entry downloads. All packs
 *      together have no ceiling (#926): no player downloads them all, so their total is reported
 *      on the TERRAIN PACKS line instead.
 *   5. Any share card exceeds `maxShareCardBytes` or any other image exceeds `maxImageBytes`.
 *   6. A model file ships that no deployed script names, or an HTML page names one (#1025):
 *      every model file must be reachable by a player, and the first download requests none.
 *
 * LIMITS below is the one place the numbers live. `limitsTable()` prints them, and
 * `node tools/living-docs.mjs sync` copies that table into docs/PERFORMANCE-STANDARDS.md.
 * AGENTS.md and the area agent files state them by hand; tools/build-size-check.test.mjs fails
 * when one of those differs from LIMITS. Change a number here, then run sync and that test.
 *
 * Usage:
 *   node tools/build-size-check.mjs [distDir]
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'
import {
  GLB, TERRAIN_BASIS, TERRAIN_KTX2, VEHICLE_GLB, inspectTerrainKtx2, inspectVehicleGlb,
} from './check-shipped-assets.mjs'

const KiB = 1024
const MiB = 1024 * 1024

export const VIDEO_RE = /\.(mp4|mov|webm|avi|gif)$/i
export const IMAGE_RE = /\.(png|jpe?g|webp|avif|bmp|ico)$/i
export const KTX2_RE = /\.ktx2$/i
export const SHARE_CARD_RE = /^brand\/share-[0-9a-f]{8}\.png$/

export const LIMITS = {
  // Base 21.0 MiB raw / 8.2 MiB gzip (#476) + 2.5 MiB raw / 2.3 MiB gzip terrain KTX2 & Basis transcoder headroom
  // (#762, raised in f05390542 on 20 December 2026) gave 23.5 raw / 10.5 gzip. The owner then set the gzip
  // total to a round 10 on #1000 (24 December 2026): "Let's just have this be a round number and go with 10
  // megabytes. More importantly, builds don't need to always be as absolutely optimized as they possibly can."
  // So neither total is lowered to chase the build's current size; raise or lower one only on his word.
  // Both count everything deployed except biome ground packs (#926, his 23 December 2026 decision): a
  // player downloads one pack per world, never the set, so packs answer to the two per-download ceilings.
  maxTotalRawBytes: Math.round(23.5 * MiB),
  maxTotalGzipBytes: Math.round(10.0 * MiB),
  maxShareCardBytes: 320 * KiB,
  maxImageBytes: 250 * KiB,
  maxVehicleGlbBytes: 250 * KiB,
  maxTotalVehicleGlbBytes: Math.round(1.2 * MiB),
  maxTerrainKtx2MobileBytes: 600 * KiB,
  maxTerrainKtx2DesktopBytes: Math.round(1.5 * MiB),
}

/**
 * The source files allowed to request a model file, each approved by the owner by name (#1025,
 * 24 December 2026: "Keep Omega, tighten the rule"). Adding a file here needs his approval naming
 * the model it loads. tools/build-size-check.test.mjs fails when any other file under src/ imports one.
 */
export const MODEL_LOADERS = [
  'src/vehicles/omega/stockBase.ts', // Omega, #783, 19 December 2026
]

/** What each limit covers, in the order the documents list them. A limit with no entry here fails limitsTable(). */
const LIMIT_LABELS = {
  maxTotalRawBytes: 'Everything deployed except biome ground packs, raw',
  maxTotalGzipBytes: 'Everything deployed except biome ground packs, gzip',
  maxShareCardBytes: 'The generated share card',
  maxImageBytes: 'Any other image',
  maxVehicleGlbBytes: 'One vehicle GLB under `assets/vehicles/`',
  maxTotalVehicleGlbBytes: 'All vehicle GLBs together',
  maxTerrainKtx2MobileBytes: 'One mobile (512 px) terrain KTX2 pack (one world entry)',
  maxTerrainKtx2DesktopBytes: 'One desktop (1024 px) terrain KTX2 pack (one world entry)',
}

/** A size the way the documents state it: `23.5 MiB`, `250 KiB`. */
export function statedSize(bytes) {
  return bytes >= MiB ? `${+(bytes / MiB).toFixed(2)} MiB` : `${+(bytes / KiB).toFixed(1)} KiB`
}

/**
 * Every limit this gate enforces, as the table the performance standard carries. The two rows of
 * zero are rules without a number in LIMITS: no video or animation binary, and no GLB that is not
 * a checked vehicle mesh.
 */
export function limitsTable(limits = LIMITS) {
  const videos = /\(([^)]*)\)/.exec(VIDEO_RE.source)[1].split('|').map(ext => `\`.${ext}\``).join(', ')
  const sizes = Object.keys(limits).map(key => {
    if (!LIMIT_LABELS[key]) throw new Error(`LIMITS.${key} has no entry in LIMIT_LABELS, so the documents would not state it`)
    return `| ${LIMIT_LABELS[key]} | \`<= ${statedSize(limits[key])}\` | \`LIMITS.${key}\` |`
  })
  return [
    '| In deployed `dist/` (excluding `.map` and frozen `v/`) | Limit | In `tools/build-size-check.mjs` |',
    '|---|---|---|',
    ...sizes.slice(0, 2),
    `| Video and animation binaries (${videos}) | \`0\` | \`VIDEO_RE\` |`,
    '| Any other GLB, or one that is uncompressed, Draco or textured | `0` | `inspectVehicleGlb` |',
    '| A model file that no deployed script names, or that an HTML page names | `0` | `MODEL_LOADERS`, #1025 |',
    ...sizes.slice(2),
  ].join('\n')
}

function emptyTerrainPacks() {
  return { files: 0, mobileFiles: 0, desktopFiles: 0, raw: 0, gzip: 0, largestMobile: 0, largestDesktop: 0 }
}

function walk(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) walk(full, out)
    else if (entry.isFile()) out.push(full)
  }
  return out
}

function categoryOf(rel) {
  if (VIDEO_RE.test(rel)) return 'video'
  if (KTX2_RE.test(rel) || TERRAIN_BASIS.test(rel)) return 'terrain'
  if (rel.endsWith('.wasm')) return 'wasm'
  if (GLB.test(rel)) return 'glb'
  if (rel.startsWith('assets/lab/') || rel.startsWith('lab/')) return 'lab'
  if (rel.endsWith('.js')) return 'js'
  if (rel.endsWith('.css')) return 'css'
  if (rel.startsWith('welcome/')) return 'welcome'
  if (rel.startsWith('brand/') && /\.(png|webp|jpe?g|svg)$/i.test(rel)) return 'brand'
  if (rel.startsWith('fonts/') || /\.(woff2?|ttf|otf)$/i.test(rel)) return 'fonts'
  return 'other'
}

export function fmtBytes(bytes) {
  if (bytes >= MiB) return `${(bytes / MiB).toFixed(2)} MiB`
  if (bytes >= KiB) return `${(bytes / KiB).toFixed(1)} KiB`
  return `${bytes} B`
}

/**
 * Measure and validate all deployed files in `distDir` against `limits`.
 * Returns `{ ok, files, totalRaw, totalGzip, gatedRaw, gatedGzip, terrainPacks, categories, violations }`.
 * `totalRaw` and `totalGzip` are everything deployed; `gatedRaw` and `gatedGzip` leave out the
 * biome ground packs and are what the total ceilings measure.
 */
export function checkBuildSize(distDir, limits = LIMITS) {
  if (!existsSync(distDir)) {
    return {
      ok: false,
      files: 0,
      totalRaw: 0,
      totalGzip: 0,
      gatedRaw: 0,
      gatedGzip: 0,
      terrainPacks: emptyTerrainPacks(),
      categories: {},
      violations: [`missing build directory: ${distDir}`],
    }
  }
  const categories = {}
  const violations = []
  let files = 0
  let totalRaw = 0
  let totalGzip = 0
  let totalVehicleGlbRaw = 0
  const terrainPacks = emptyTerrainPacks()
  const models = [] // every model file the placement rules allow
  const scripts = [] // the text of every deployed script
  const pages = [] // [path, text] of every deployed HTML page

  for (const full of walk(distDir)) {
    const rel = relative(distDir, full).split(sep).join('/')
    if (rel.startsWith('v/') || rel.endsWith('.map') || rel === '.assetsignore') continue
    const buf = readFileSync(full)
    const raw = buf.length
    const gzip = gzipSync(buf, { level: 6 }).length
    files++
    totalRaw += raw
    totalGzip += gzip

    const cat = categoryOf(rel)
    if (!categories[cat]) categories[cat] = { files: 0, raw: 0, gzip: 0 }
    categories[cat].files++
    categories[cat].raw += raw
    categories[cat].gzip += gzip

    if (/\.(js|mjs)$/i.test(rel)) scripts.push(buf.toString('latin1'))
    else if (/\.html?$/i.test(rel)) pages.push([rel, buf.toString('latin1')])
    if (VEHICLE_GLB.test(rel)) models.push(rel)

    if (VIDEO_RE.test(rel)) {
      violations.push(`forbidden video/animation binary in dist/: ${rel} (${fmtBytes(raw)})`)
    } else if (GLB.test(rel)) {
      if (!VEHICLE_GLB.test(rel)) {
        violations.push(`forbidden GLB in dist/: ${rel} (${fmtBytes(raw)})`)
      } else {
        totalVehicleGlbRaw += raw
        for (const problem of inspectVehicleGlb(buf)) {
          violations.push(`invalid vehicle GLB in dist/: ${rel} (${problem})`)
        }
        if (raw > limits.maxVehicleGlbBytes) {
          violations.push(`vehicle GLB exceeds ${fmtBytes(limits.maxVehicleGlbBytes)} ceiling: ${rel} (${fmtBytes(raw)})`)
        }
      }
    } else if (KTX2_RE.test(rel)) {
      if (!TERRAIN_KTX2.test(rel)) {
        violations.push(`forbidden KTX2 in dist/: ${rel} (${fmtBytes(raw)})`)
      } else {
        terrainPacks.files++
        terrainPacks.raw += raw
        terrainPacks.gzip += gzip
        const problems = inspectTerrainKtx2(buf)
        for (const problem of problems) {
          violations.push(`invalid terrain KTX2 in dist/: ${rel} (${problem})`)
        }
        if (problems.length === 0) {
          const maxDim = Math.max(buf.readUInt32LE(20), buf.readUInt32LE(24))
          const tierLimit = maxDim <= 512 ? limits.maxTerrainKtx2MobileBytes : limits.maxTerrainKtx2DesktopBytes
          const tierLabel = maxDim <= 512 ? 'mobile' : 'desktop'
          if (tierLabel === 'mobile') {
            terrainPacks.mobileFiles++
            terrainPacks.largestMobile = Math.max(terrainPacks.largestMobile, raw)
          } else {
            terrainPacks.desktopFiles++
            terrainPacks.largestDesktop = Math.max(terrainPacks.largestDesktop, raw)
          }
          if (raw > tierLimit) {
            violations.push(`terrain ${tierLabel} KTX2 exceeds ${fmtBytes(tierLimit)} ceiling: ${rel} (${fmtBytes(raw)})`)
          }
        }
      }
    } else if (SHARE_CARD_RE.test(rel) && raw > limits.maxShareCardBytes) {
      violations.push(`share card exceeds ${fmtBytes(limits.maxShareCardBytes)} ceiling: ${rel} (${fmtBytes(raw)})`)
    } else if (IMAGE_RE.test(rel) && !SHARE_CARD_RE.test(rel) && raw > limits.maxImageBytes) {
      violations.push(`image exceeds ${fmtBytes(limits.maxImageBytes)} ceiling: ${rel} (${fmtBytes(raw)})`)
    }
  }

  // #1025: every model file must be reachable by a player, and the first download requests none.
  // A file is reachable when a deployed script names it; Vite writes the hashed name into the
  // chunk of whichever loader imports it. A page that names one would fetch it before play.
  for (const rel of models) {
    const name = rel.slice(rel.lastIndexOf('/') + 1)
    if (!scripts.some(text => text.includes(name))) {
      violations.push(`model file nothing requests in dist/: ${rel} (no deployed script names it; remove it or load it)`)
    }
  }
  for (const [rel, text] of pages) {
    const named = /[\w./-]*\.glb\b/i.exec(text)
    if (named) violations.push(`${rel} names a model file (${named[0]}); the first download must request none`)
  }

  if (totalVehicleGlbRaw > limits.maxTotalVehicleGlbBytes) {
    violations.push(`total vehicle GLBs ${fmtBytes(totalVehicleGlbRaw)} exceeds ceiling ${fmtBytes(limits.maxTotalVehicleGlbBytes)}`)
  }
  const gatedRaw = totalRaw - terrainPacks.raw
  const gatedGzip = totalGzip - terrainPacks.gzip
  if (gatedRaw > limits.maxTotalRawBytes) {
    violations.push(`total deployed raw size without ground packs ${fmtBytes(gatedRaw)} exceeds ceiling ${fmtBytes(limits.maxTotalRawBytes)}`)
  }
  if (gatedGzip > limits.maxTotalGzipBytes) {
    violations.push(`total deployed gzip size without ground packs ${fmtBytes(gatedGzip)} exceeds ceiling ${fmtBytes(limits.maxTotalGzipBytes)}`)
  }

  return { ok: violations.length === 0, files, totalRaw, totalGzip, gatedRaw, gatedGzip, terrainPacks, categories, violations }
}

/**
 * The ground packs line of every size report (#926): their total is reported, never gated; the
 * largest single download on each tier is what a world entry costs, beside its ceiling.
 */
export function terrainPacksLine(packs, limits = LIMITS) {
  const count = Math.max(packs.mobileFiles, packs.desktopFiles)
  return `TERRAIN PACKS: ${count} packs (${packs.files} files), ${fmtBytes(packs.raw)} total (reported, no ceiling)`
    + ` | largest phone download ${fmtBytes(packs.largestMobile)} (limit ${fmtBytes(limits.maxTerrainKtx2MobileBytes)})`
    + ` | largest desktop download ${fmtBytes(packs.largestDesktop)} (limit ${fmtBytes(limits.maxTerrainKtx2DesktopBytes)})`
}

export function formatReport(res, limits = LIMITS) {
  const lines = [
    `BUILD SIZE (${res.files} deployed files, excluding .map): ${fmtBytes(res.totalRaw)} raw | ${fmtBytes(res.totalGzip)} gzip`,
    `  without ground packs: ${fmtBytes(res.gatedRaw)} raw (limit ${fmtBytes(limits.maxTotalRawBytes)}) | ${fmtBytes(res.gatedGzip)} gzip (limit ${fmtBytes(limits.maxTotalGzipBytes)})`,
    terrainPacksLine(res.terrainPacks, limits),
    '  category   files       raw      gzip',
  ]
  const ordered = Object.entries(res.categories).sort((a, b) => b[1].raw - a[1].raw)
  for (const [cat, stats] of ordered) {
    lines.push(
      `  ${cat.padEnd(10)} ${String(stats.files).padStart(5)} ${fmtBytes(stats.raw).padStart(9)} ${fmtBytes(stats.gzip).padStart(9)}`,
    )
  }
  if (res.violations.length) {
    lines.push('BUILD SIZE CHECK FAILED:')
    for (const v of res.violations) lines.push(`  - ${v}`)
  } else {
    lines.push('BUILD SIZE OK')
  }
  return lines.join('\n')
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const dir = process.argv[2] ?? 'dist'
  const res = checkBuildSize(dir)
  console.log(formatReport(res))
  if (!res.ok) process.exit(1)
}
