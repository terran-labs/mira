import { Group } from 'three/webgpu'
import { expect, it } from 'vitest'
import { levelsForProfile, presetCell } from '../../src/core/quality'
import { fireBirdLevel } from '../../src/world/creatures/obsidianFauna/birdBodies'
import { eelLevel, octopusLevel } from '../../src/world/creatures/seaFauna/dwellers'
import { skyBirdLevel } from '../../src/world/creatures/skyFauna/alpineSky'
import { shoreBirdLevel } from '../../src/world/creatures/tropicBirds'
import { blueFootedBooby } from '../../src/world/creatures/tropicBirds/blueFootedBooby'
import { frigatebird } from '../../src/world/creatures/tropicBirds/frigatebird'
import { whiteTern } from '../../src/world/creatures/tropicBirds/whiteTern'
import { volcanicLevels } from '../../src/world/creatures/volcanicFauna'
import { waftLevel } from '../../src/world/creatures/waft/garden'
import { FaunaBatch } from '../../src/world/creatures/worldFauna/batch'
import { materials, randomStream } from '../../src/world/creatures/worldFauna/sculpt'

it('keeps shells near through 25 m and keeps the far silhouettes beyond it', () => {
  for (const [profile, quality] of [['mobile', 2], ['desktop', 3], ['desktop', 4]] as const) {
    const mobile = profile === 'mobile'
    const range = Number(presetCell('fauna.range', quality, profile))
    const detail = Number(presetCell('fauna.detail', quality, profile))
    const pixels = mobile ? Math.floor(844 * levelsForProfile(profile)[quality].pixelRatio) : 900
    const scale = pixels / (mobile ? 844 : 1080) * Math.tan(35 * Math.PI / 180) / Math.tan(40 * Math.PI / 180)
    const view = { x: 0, y: 0, z: 0, size: 2048, reach: range }
    const frame = { t: 0, dt: 0, now: 0, view, people: [], vehicles: [], bodies: [] }
    const coat = { mobile, batch: new FaunaBatch(), palette: materials(mobile), random: randomStream(1731) }
    const glider = frigatebird(coat, new Group(), 0)
    const booby = blueFootedBooby(coat, new Group())
    const tern = whiteTern(coat, new Group())
    const shells = Array.from({ length: 3 }, () => ({ root: new Group(), moth: false }))
    const moths = Array.from({ length: 6 }, () => ({ root: new Group(), moth: true }))
    for (const { root } of moths) root.userData.distance = .25
    const shellLevels = (d: number) => {
      for (const { root } of shells) root.userData.distance = d * d
      volcanicLevels([...moths, ...shells], mobile, range, detail)
      return shells.map(s => s.root.userData.level)
    }
    const others = (d: number) => [
      fireBirdLevel(d * d, true, mobile, range, detail),
      fireBirdLevel(d * d, false, mobile, range, detail),
      waftLevel(d, range, detail),
      skyBirdLevel(d),
      shoreBirdLevel(d, scale, glider),
      shoreBirdLevel(d, scale, booby),
      shoreBirdLevel(d, scale, tern),
      eelLevel(d * d, range),
      octopusLevel(frame, d * d, d * d),
    ]
    expect(new Set(shellLevels(25)), profile).toEqual(new Set([0]))
    if (mobile) expect(moths.every(m => m.root.userData.level !== 0)).toBe(true)
    expect(new Set(others(25)), profile).toEqual(new Set([1]))
    // The near eagle flashes at these two distances during a pan.
    for (const d of [18, 24]) expect(skyBirdLevel(d)).toBe(1)
    expect(octopusLevel(frame, 40 ** 2, 24 ** 2)).toBe(1)
    // Zoom can move both switches. Each animal must still show all three shapes in order.
    const samples = Array.from({ length: 121 }, (_, i) => {
      const d = i + .5
      return [...shellLevels(d), ...others(d), shoreBirdLevel(d, scale * 2, glider)]
    })
    for (let i = 0; i < samples[0].length; i++) {
      const track = samples.map(row => row[i])
      expect(track[0]).toBe(0)
      expect(track.indexOf(2)).toBeGreaterThanOrEqual(25)
      expect(track.indexOf(1)).toBeGreaterThan(0)
      expect(track.indexOf(2) - track.indexOf(1)).toBeGreaterThanOrEqual(6)
    }
  }
})
