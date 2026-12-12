#!/usr/bin/env node
/**
 * Compare two cinema runs (issue 619): how alike their pictures are, as PSNR over every frame, and
 * where they drew their vehicles, frame by frame, from the clip records (tools/cinema.mjs writes
 * `drawn` into each). Two replays of one take with the same camera should match in both; a replay
 * filmed with another camera should match in the second only.
 *
 *   node tools/cinema-compare.mjs a.json b.json [--no-psnr]
 *
 * Prints one line for each, and exits 1 if the records cannot be compared.
 */
import { spawn } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { drawnDifference } from './lib/cinema-take.mjs'

const FFMPEG = process.env.FFMPEG ?? '/opt/homebrew/bin/ffmpeg'
const args = process.argv.slice(2)
const files = args.filter((a) => !a.startsWith('--'))
if (files.length !== 2) { console.error('usage: node tools/cinema-compare.mjs a.json b.json [--no-psnr]'); process.exit(1) }
const [a, b] = await Promise.all(files.map(async (f) => JSON.parse(await readFile(resolve(f), 'utf8'))))

/** ffmpeg's psnr filter over both films: the average and the worst frame, in dB. */
function psnr(x, y) {
  return new Promise((ok, fail) => {
    const p = spawn(FFMPEG, ['-hide_banner', '-nostats', '-i', x, '-i', y, '-lavfi', '[0:v][1:v]psnr', '-f', 'null', '-'], { stdio: ['ignore', 'ignore', 'pipe'] })
    let err = ''
    p.stderr.on('data', (d) => { err += d })
    const timer = setTimeout(() => p.kill('SIGKILL'), 600000)
    p.on('close', (code) => {
      clearTimeout(timer)
      const m = /PSNR .*average:(\S+) min:(\S+) max:(\S+)/.exec(err)
      if (code !== 0 || !m) fail(new Error(err.trim().slice(-400) || `ffmpeg ${code}`))
      else ok({ average: m[1], min: m[2], max: m[3] })
    })
  })
}

let ok = true
if (!args.includes('--no-psnr')) {
  if (a.scene?.width !== b.scene?.width || a.scene?.height !== b.scene?.height) console.log('psnr: the films differ in size; not compared')
  else {
    const p = await psnr(a.output, b.output)
    console.log(`psnr: average ${p.average} dB, worst frame ${p.min} dB, best ${p.max} dB (inf: identical)`)
  }
}
const hashes = Object.keys(a.hashes ?? {}).filter((i) => i in (b.hashes ?? {}))
if (hashes.length) console.log(`hashed frames: ${hashes.filter((i) => a.hashes[i] === b.hashes[i]).length} of ${hashes.length} the same`)
const moved = drawnDifference(a.drawn, b.drawn)
if (moved) console.log(`drawn vehicles: largest difference ${moved.max.toFixed(6)} m (${moved.key}, frame ${moved.frame}) over ${moved.frames} frames, ${moved.compared} positions of ${moved.keys.join(', ')}`)
else { console.log('drawn vehicles: the records share no frames or vehicles (recorded before takes?)'); ok = false }
process.exit(ok ? 0 : 1)
