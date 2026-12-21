#!/usr/bin/env node
/**
 * Hard blocking build-size & zero-video release gate (#476, Option C #783, Terrain PBR #762).
 *
 * Inspects a built `dist/` folder (excluding source maps `.map`, `.assetsignore`, and frozen
 * `v/` archive metadata), prints a concise category breakdown table, and exits 1 if:
 *   1. Any video/animated-gif binary (`.mp4`, `.mov`, `.webm`, `.avi`, `.gif`) ships in `dist/`.
 *   2. Total deployed size exceeds MAX_TOTAL_RAW_BYTES or MAX_TOTAL_GZIP_BYTES.
 *   3. Any stray, uncompressed, Draco, or textured GLB ships, any compressed vehicle GLB
 *      under `assets/vehicles/` exceeds `maxVehicleGlbBytes` (250 KiB), or all vehicle GLBs
 *      together exceed `maxTotalVehicleGlbBytes` (1.2 MiB).
 *   4. Any stray, unhashed, or malformed `.ktx2` ships, any mobile (<= 512 px) terrain KTX2
 *      pack exceeds `maxTerrainKtx2MobileBytes` (600 KiB), any desktop (<= 1024 px) terrain
 *      KTX2 pack exceeds `maxTerrainKtx2DesktopBytes` (1.5 MiB), or all terrain KTX2 packs
 *      together exceed `maxTotalTerrainKtx2Bytes` (2.5 MiB).
 *   5. Any share card exceeds MAX_SHARE_CARD_BYTES or any other image exceeds MAX_IMAGE_BYTES.
 *
 * Usage:
 *   node tools/build-size-check.mjs [distDir]
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'
import {
  GLB, TERRAIN_BASIS, TERRAIN_CLIFF_GLB, TERRAIN_CLIFF_KTX2, TERRAIN_KTX2, VEHICLE_GLB,
  inspectTerrainCliffKtx2, inspectTerrainKtx2, inspectVehicleGlb,
} from './check-shipped-assets.mjs'

const KiB = 1024
const MiB = 1024 * 1024

export const VIDEO_RE = /\.(mp4|mov|webm|avi|gif)$/i
export const IMAGE_RE = /\.(png|jpe?g|webp|avif|bmp|ico)$/i
export const KTX2_RE = /\.ktx2$/i
export const SHARE_CARD_RE = /^brand\/share-[0-9a-f]{8}\.png$/

export const LIMITS = {
  // Base 21.0 MiB raw / 8.2 MiB gzip (#476) + 2.5 MiB raw / 2.3 MiB gzip terrain KTX2 & Basis transcoder headroom (#762).
  maxTotalRawBytes: Math.round(23.5 * MiB),
  maxTotalGzipBytes: Math.round(10.5 * MiB),
  maxShareCardBytes: 320 * KiB,
  maxImageBytes: 250 * KiB,
  maxVehicleGlbBytes: 250 * KiB,
  maxTotalVehicleGlbBytes: Math.round(1.2 * MiB),
  maxTerrainKtx2MobileBytes: 600 * KiB,
  maxTerrainKtx2DesktopBytes: Math.round(1.5 * MiB),
  maxTotalTerrainKtx2Bytes: Math.round(2.5 * MiB),
  maxTerrainCliffGlbBytes: 100 * KiB,
  maxTerrainCliffKtx2Bytes: 600 * KiB,
  maxTotalTerrainCliffKitBytes: 750 * KiB,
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
  if (KTX2_RE.test(rel) || TERRAIN_BASIS.test(rel) || TERRAIN_CLIFF_GLB.test(rel)) return 'terrain'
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
 * Returns `{ ok, files, totalRaw, totalGzip, categories, violations }`.
 */
export function checkBuildSize(distDir, limits = LIMITS) {
  if (!existsSync(distDir)) {
    return {
      ok: false,
      files: 0,
      totalRaw: 0,
      totalGzip: 0,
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
  let totalTerrainKtx2Raw = 0
  let totalTerrainCliffKitRaw = 0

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

    if (VIDEO_RE.test(rel)) {
      violations.push(`forbidden video/animation binary in dist/: ${rel} (${fmtBytes(raw)})`)
    } else if (GLB.test(rel)) {
      if (TERRAIN_CLIFF_GLB.test(rel)) {
        totalTerrainCliffKitRaw += raw
        for (const problem of inspectVehicleGlb(buf)) {
          violations.push(`invalid terrain cliff GLB in dist/: ${rel} (${problem})`)
        }
        if (raw > limits.maxTerrainCliffGlbBytes) {
          violations.push(`terrain cliff GLB exceeds ${fmtBytes(limits.maxTerrainCliffGlbBytes)} ceiling: ${rel} (${fmtBytes(raw)})`)
        }
      } else if (!VEHICLE_GLB.test(rel)) {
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
      if (TERRAIN_CLIFF_KTX2.test(rel)) {
        totalTerrainCliffKitRaw += raw
        for (const problem of inspectTerrainCliffKtx2(buf)) {
          violations.push(`invalid terrain cliff KTX2 in dist/: ${rel} (${problem})`)
        }
        if (raw > limits.maxTerrainCliffKtx2Bytes) {
          violations.push(`terrain cliff KTX2 exceeds ${fmtBytes(limits.maxTerrainCliffKtx2Bytes)} ceiling: ${rel} (${fmtBytes(raw)})`)
        }
      } else if (!TERRAIN_KTX2.test(rel)) {
        violations.push(`forbidden KTX2 in dist/: ${rel} (${fmtBytes(raw)})`)
      } else {
        totalTerrainKtx2Raw += raw
        const problems = inspectTerrainKtx2(buf)
        for (const problem of problems) {
          violations.push(`invalid terrain KTX2 in dist/: ${rel} (${problem})`)
        }
        if (problems.length === 0) {
          const maxDim = Math.max(buf.readUInt32LE(20), buf.readUInt32LE(24))
          const tierLimit = maxDim <= 512 ? limits.maxTerrainKtx2MobileBytes : limits.maxTerrainKtx2DesktopBytes
          const tierLabel = maxDim <= 512 ? 'mobile' : 'desktop'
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

  if (totalVehicleGlbRaw > limits.maxTotalVehicleGlbBytes) {
    violations.push(`total vehicle GLBs ${fmtBytes(totalVehicleGlbRaw)} exceeds ceiling ${fmtBytes(limits.maxTotalVehicleGlbBytes)}`)
  }
  if (totalTerrainKtx2Raw > limits.maxTotalTerrainKtx2Bytes) {
    violations.push(`total terrain KTX2 packs ${fmtBytes(totalTerrainKtx2Raw)} exceeds ceiling ${fmtBytes(limits.maxTotalTerrainKtx2Bytes)}`)
  }
  if (totalTerrainCliffKitRaw > limits.maxTotalTerrainCliffKitBytes) {
    violations.push(`total terrain cliff kit assets ${fmtBytes(totalTerrainCliffKitRaw)} exceeds ceiling ${fmtBytes(limits.maxTotalTerrainCliffKitBytes)}`)
  }
  if (totalRaw > limits.maxTotalRawBytes) {
    violations.push(`total deployed raw size ${fmtBytes(totalRaw)} exceeds ceiling ${fmtBytes(limits.maxTotalRawBytes)}`)
  }
  if (totalGzip > limits.maxTotalGzipBytes) {
    violations.push(`total deployed gzip size ${fmtBytes(totalGzip)} exceeds ceiling ${fmtBytes(limits.maxTotalGzipBytes)}`)
  }

  return { ok: violations.length === 0, files, totalRaw, totalGzip, categories, violations }
}

export function formatReport(res, limits = LIMITS) {
  const lines = [
    `BUILD SIZE (${res.files} deployed files, excluding .map): ${fmtBytes(res.totalRaw)} raw (limit ${fmtBytes(limits.maxTotalRawBytes)}) | ${fmtBytes(res.totalGzip)} gzip (limit ${fmtBytes(limits.maxTotalGzipBytes)})`,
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
