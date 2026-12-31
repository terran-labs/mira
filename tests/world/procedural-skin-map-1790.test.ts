import { cpus, loadavg } from 'node:os'
import { describe, expect, it } from 'vitest'
import { LinearFilter, LinearMipmapLinearFilter } from 'three/webgpu'
import { createVramLedger } from '../../src/core/vramLedger'
import { proceduralSkinMap } from '../../src/world/creatures/worldFauna/proceduralSkinMap'

const species = ['manatee', 'trout'] as const
const profiles = [
  { mobile: true, detail: 1, width: 256 },
  { mobile: false, detail: 0, width: 256 },
  { mobile: false, detail: 1, width: 512 },
]

// Correlate signed variation around neutral with itself shifted by a
// possible lattice period. Sample the flanks, excluding the faded margins.
function correlation(data: Uint8Array, width: number, dx: number, dy: number) {
  let aa = 0, ab = 0, bb = 0
  for (let y = width / 8; y < width * .375; y++) {
    for (let x = width * .375; x < width * .75; x++) {
      const i = y * width + x
      const a = data[4 * i] - 128, b = data[4 * (i + dy * width + dx)] - 128
      aa += a * a
      ab += a * b
      bb += b * b
    }
  }
  return Math.abs(ab / Math.sqrt(aa * bb))
}

describe.each(species)('%s flank maps', species => {
  it.each(profiles)('has filtered, finite pigment and unit relief at $width (mobile $mobile)', ({ mobile, detail, width }) => {
    const maps = proceduralSkinMap(species, mobile, detail)
    try {
      for (const map of [maps.pigment, maps.normal]) {
        expect([map.image.width, map.image.height]).toEqual([width, width / 2])
        expect(map.generateMipmaps).toBe(true)
        expect(map.minFilter).toBe(LinearMipmapLinearFilter)
        expect(map.magFilter).toBe(LinearFilter)
      }
      const p = maps.pigment.image.data as Uint8Array, n = maps.normal.image.data as Uint8Array
      let worst = 0, tilted = 0, valid = true
      for (let i = 0; i < p.length; i += 4) {
        const len = Math.hypot(n[i] - 127.5, n[i + 1] - 127.5, n[i + 2] - 127.5) / 127.5
        worst = Math.max(worst, Math.abs(1 - len))
        if (Math.abs(n[i] - 128) > 2) tilted++
        valid &&= p[i + 3] === 255 && n[i + 3] === 255 && n[i + 2] > 127
        for (let c = 0; c < 3; c++) valid &&= p[i + c] > 0 && p[i + c] < 255
      }
      expect(valid).toBe(true)
      expect(worst).toBeLessThan(Math.sqrt(3) / 255)
      expect(tilted).toBeGreaterThan(width)
      const step = width / 64
      for (const field of [p, n]) {
        let peak = 0
        for (let distance = step; distance <= 4 * step; distance++) {
          peak = Math.max(peak, correlation(field, width, distance, 0), correlation(field, width, 0, distance))
        }
        expect(peak).toBeLessThan(.35)
      }
    } finally { maps.dispose() }
  })

  it('recreates identical bytes and releases both mip chains exactly once on each unload', () => {
    const ledger = createVramLedger(true)!
    let prior: Buffer[] | undefined
    for (let i = 0; i < 4; i++) {
      const start = ledger.beginScope()
      const pair = proceduralSkinMap(species, true)
      let released = 0
      const bytes = [pair.pigment, pair.normal].map(map => {
        let size = 0
        for (let w = map.image.width; w; w >>= 1) size += w * Math.max(1, w >> 1) * 4
        ledger.track(map, map.name, size)
        map.addEventListener('dispose', () => released++)
        return Buffer.from(map.image.data as Uint8Array)
      })
      expect(ledger.endScope(start).leakedEntries()).toHaveLength(2)
      pair.dispose()
      pair.dispose()
      expect(released).toBe(2)
      expect(ledger.endScope(start).leakedBytes()).toBe(0)
      if (prior) expect(bytes.every((b, j) => b.equals(prior![j]))).toBe(true)
      prior = bytes
    }
  })

  // Opt in on an unloaded runner. Scheduling jitter on a shared test
  // worker must never gate a release.
  it.runIf(process.env.MIRA_SKIN_TIMING === '1')('builds a pair within the covered setup budget', () => {
    for (const mobile of [true, false]) {
      const times: number[] = []
      for (let i = 0; i < 21; i++) {
        const start = performance.now()
        const maps = proceduralSkinMap(species, mobile, 1)
        times.push(performance.now() - start)
        maps.dispose()
      }
      times.sort((a, b) => a - b)
      console.log(species, mobile ? 256 : 512, 'median', times[10], 'p95', times[19], 'ms', 'load', loadavg()[0], 'cores', cpus().length)
      expect(times[10]).toBeLessThan(5)
    }
  })
})
