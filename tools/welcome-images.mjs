#!/usr/bin/env node
/**
 * The Welcome panel's pictures: web-sized WebP from the showcase originals in art/welcome/.
 *
 *   node tools/welcome-images.mjs          # write public/welcome/*.webp and the manifest
 *   node tools/welcome-images.mjs --check  # exit 1 if the outputs are missing or stale
 *
 * The originals are 3840 x 2160 captures from tools/showcase.mjs --hud hidden (v26.11.1711,
 * the interface hidden so the pictures never show a HUD the game has replaced) and stay in
 * the repository as source. Each becomes four widths, 640 to 1920, so a phone fetches a small
 * one and a large high-density screen a sharp one (welcome.ts picks with srcset and sizes). The manifest (src/ui/welcome/shots.generated.ts)
 * records each file's width, height and bytes and the picture's average colour, which the
 * panel paints while the picture loads, so no extra bytes are spent on a placeholder.
 *
 * The owner's rule (AGENTS.md): these may load only after the player deliberately opens
 * Welcome. src/ui/welcome/welcome.ts sets their src only then; tests/ui/welcome-images.mjs
 * proves zero image requests before that.
 *
 * Needs cwebp and ffmpeg (Homebrew), as tools/showcase.mjs does. Run it when an original in
 * art/welcome/ or SHOTS below changes, and commit what it writes.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const FFMPEG = process.env.FFMPEG ?? '/opt/homebrew/bin/ffmpeg'
const CWEBP = process.env.CWEBP ?? '/opt/homebrew/bin/cwebp'
const IMG2WEBP = process.env.IMG2WEBP ?? '/opt/homebrew/bin/img2webp'
const WIDTHS = [640, 960, 1280, 1920]
/**
 * Quality for a page whose job is to look good (Foreman, 17 November 2026): WebP quality 88
 * with noise shaping and the deblocking filter off, which keeps the fine detail (the wings' hex
 * pattern, terrain texture, the vehicles) crisp; checked at 100 percent for banding and smearing.
 * A picture whose largest width would pass MAX_BYTES is instead encoded to that size.
 */
const QUALITY = ['-q', '88', '-sns', '0', '-f', '0']
const MAX_BYTES = 120 * 1024
const ANIM_WIDTH = 960
const ANIM_FPS = 16
const ANIM_SECONDS = 4.5
const ANIM_MAX_BYTES = 1200 * 1024

/** The carousel slides, alternating animated WebP clips and stills, in the order Welcome shows them. */
export const SHOTS = [
  { id: 'jet-formation-anim', anim: true, alt: 'Jets flying in formation toward the camera above a curved world with moving plasma streaks' },
  { id: 'canyon-convoy-v2', alt: 'Multi-vehicle Badlands action at golden hour with plasma streaks, a Zorb ball, and an incoming jet' },
  { id: 'grapple-zorb-anim', anim: true, alt: 'A Zorb-wrapped buggy towed by a glowing energy grapple behind a hovercraft in the Badlands' },
  { id: 'lobby-galaxy', alt: 'The galaxy lobby with the Mira wordmark above orbiting worlds' },
  { id: 'water-splash-anim', anim: true, alt: 'Buggy and hovercraft plunging into Archipelago waves throwing water spray' },
  { id: 'lagoon-splash', alt: 'Buggy and hovercraft skipping across an Archipelago lagoon with waves and spray' },
  { id: 'lava-splash-anim', anim: true, alt: 'Vehicles rushing along a glowing volcanic night shore with lava splashes and plasma streaks' },
  { id: 'jet-formation-clean', alt: 'Four jets flying in V-formation toward the camera above Badlands spires' },
]

const sourceOf = (shot) => join(root, 'art/welcome', `${shot.id}.${shot.anim ? 'mp4' : 'jpg'}`)
const outputOf = (id, width) => join(root, 'public/welcome', `${id}-${width}.webp`)
const animOutputOf = (id) => join(root, 'public/welcome', `${id}-anim.webp`)
const manifestPath = join(root, 'src/ui/welcome/shots.generated.ts')

function webpWidth(file) {
  const buf = readFileSync(file).subarray(0, 30)
  if (buf.toString('ascii', 12, 16) === 'VP8X') return 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16))
  return ANIM_WIDTH
}

/** Average colour of the picture, as a CSS hex colour: ffmpeg scales it to one pixel. */
function averageColour(shot, file) {
  const args = shot.anim
    ? ['-loglevel', 'error', '-ss', '2.5', '-i', file, '-vframes', '1', '-vf', 'scale=1:1:flags=area', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']
    : ['-loglevel', 'error', '-i', file, '-vf', 'scale=1:1:flags=area', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']
  const raw = execFileSync(FFMPEG, args)
  return `#${[...raw.subarray(0, 3)].map(v => v.toString(16).padStart(2, '0')).join('')}`
}

function manifestText(entries) {
  return `// Written by tools/welcome-images.mjs from art/welcome/. Do not edit; run the tool.
export interface WelcomeShot { id: string; alt: string; colour: string; width: number; height: number; files: { width: number; url: string; bytes: number }[]; anim?: { width: number; url: string; bytes: number } }
export const WELCOME_SHOTS: readonly WelcomeShot[] = ${JSON.stringify(entries, null, 2)}
`
}

const check = process.argv.includes('--check')
mkdirSync(join(root, 'public/welcome'), { recursive: true })
const entries = []
for (const shot of SHOTS) {
  const source = sourceOf(shot)
  if (!existsSync(source)) throw new Error(`missing original ${source}`)
  const files = []
  let anim = undefined
  const scratch = !check && shot.anim ? mkdtempSync(join(tmpdir(), `mira-welcome-${shot.id}-`)) : null
  try {
    let posterSource = source
    if (scratch) {
      posterSource = join(scratch, 'poster.png')
      execFileSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', '-ss', '2.5', '-i', source, '-vframes', '1', posterSource])
    }
    for (const width of WIDTHS) {
      const out = outputOf(shot.id, width)
      if (!check) {
        const encode = (rate) => execFileSync(CWEBP, ['-quiet', ...rate, '-m', '6', '-sharp_yuv', '-metadata', 'none', '-resize', String(width), '0', posterSource, '-o', out])
        encode(QUALITY)
        if (statSync(out).size > MAX_BYTES) encode(['-size', String(MAX_BYTES - 2048), '-pass', '6', '-sns', '0', '-f', '0'])
      }
      if (!existsSync(out)) { console.error(`missing ${out}`); process.exit(1) }
      files.push({ width, url: `/welcome/${shot.id}-${width}.webp`, bytes: statSync(out).size })
    }
    if (shot.anim) {
      const animOut = animOutputOf(shot.id)
      if (!check) {
        const framesDir = join(scratch, 'frames')
        const delayMs = String(Math.round(1000 / ANIM_FPS))
        const encodeAnim = (w, qualities) => {
          rmSync(framesDir, { recursive: true, force: true })
          mkdirSync(framesDir, { recursive: true })
          execFileSync(FFMPEG, [
            '-hide_banner', '-loglevel', 'error', '-y', '-i', source, '-t', String(ANIM_SECONDS),
            '-vf', `fps=${ANIM_FPS},scale=${w}:-2:flags=lanczos`, '-q:v', '2', join(framesDir, '%04d.jpg'),
          ])
          const frameFiles = readdirSync(framesDir).filter((f) => f.endsWith('.jpg')).sort().map((f) => join(framesDir, f))
          for (const q of qualities) {
            execFileSync(IMG2WEBP, ['-loop', '0', '-lossy', '-q', String(q), '-m', '4', '-d', delayMs, ...frameFiles, '-o', animOut], { maxBuffer: 1 << 26 })
            if (statSync(animOut).size <= ANIM_MAX_BYTES) return true
          }
          return false
        }
        if (!encodeAnim(ANIM_WIDTH, [68, 56, 46, 36])) encodeAnim(720, [58, 48, 38, 30])
      }
      if (!existsSync(animOut)) { console.error(`missing ${animOut}`); process.exit(1) }
      anim = { width: webpWidth(animOut), url: `/welcome/${shot.id}-anim.webp`, bytes: statSync(animOut).size }
    }
  } finally {
    if (scratch) rmSync(scratch, { recursive: true, force: true })
  }
  // The originals are 16:9; the outputs keep that shape.
  entries.push({ id: shot.id, alt: shot.alt, colour: averageColour(shot, source), width: 16, height: 9, files, ...(anim ? { anim } : {}) })
}
const text = manifestText(entries)
if (check) {
  if (!existsSync(manifestPath) || readFileSync(manifestPath, 'utf8') !== text) { console.error('src/ui/welcome/shots.generated.ts is stale: run node tools/welcome-images.mjs'); process.exit(1) }
} else writeFileSync(manifestPath, text)
let total = 0
for (const e of entries) {
  for (const f of e.files) { total += f.bytes; console.log(`${f.url}\t${(f.bytes / 1024).toFixed(1)} KB`) }
  if (e.anim) { total += e.anim.bytes; console.log(`${e.anim.url}\t${(e.anim.bytes / 1024).toFixed(1)} KB (anim)`) }
}
console.log(`total\t${(total / 1024).toFixed(1)} KB (${entries.length} entries, ${WIDTHS.length} widths each + ${entries.filter((e) => e.anim).length} animations)`)
for (const width of WIDTHS) console.log(`at ${width}\t${(entries.reduce((sum, e) => sum + e.files.find(f => f.width === width).bytes, 0) / 1024).toFixed(1)} KB for all ${entries.length}`)
