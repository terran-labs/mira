import { Group } from 'three/webgpu'
import { expect, it } from 'vitest'
import { levelsForProfile, presetCell } from '../../src/core/quality'
import { fireBirdLevel } from '../../src/world/creatures/obsidianFauna/birdBodies'
import { octopusLevel } from '../../src/world/creatures/seaFauna/dwellers'
import { ALPINE_SKY_CAST, skyBirdLevel } from '../../src/world/creatures/skyFauna/alpineSky'
import { frigatebirdLevel } from '../../src/world/creatures/tropicBirds/frigatebird'
import { volcanicLevels } from '../../src/world/creatures/volcanicFauna'
import { waftLevel } from '../../src/world/creatures/waft/garden'

it('keeps the near shape through 25 m and gives the middle shape six metres on both profiles', () => {
  for (const [profile, quality] of [['mobile', 2], ['desktop', 3], ['desktop', 4]] as const) {
    const mobile = profile === 'mobile'
    const range = Number(presetCell('fauna.range', quality, profile))
    const detail = Number(presetCell('fauna.detail', quality, profile))
    const pixels = mobile ? Math.floor(844 * levelsForProfile(profile)[quality].pixelRatio) : 900
    const scale = pixels / (mobile ? 844 : 1080) * Math.tan(35 * Math.PI / 180) / Math.tan(40 * Math.PI / 180)
    const view = { x: 0, y: 0, z: 0, size: 2048, reach: range }
    const frame = { t: 0, dt: 0, now: 0, view, people: [], vehicles: [], bodies: [] }
    const shells = Array.from({ length: 3 }, () => ({ root: new Group(), moth: false }))
    const moths = Array.from({ length: 6 }, () => ({ root: new Group(), moth: true }))
    for (const { root } of moths) root.userData.distance = .25
    const levels = (d: number): number[] => {
      for (const { root } of shells) root.userData.distance = d * d
      volcanicLevels([...moths, ...shells], mobile, range, detail)
      return [
        ...shells.map(s => s.root.userData.level),
        fireBirdLevel(d * d, true, mobile, range, detail),
        waftLevel(d, range, detail),
        ...ALPINE_SKY_CAST.filter(b => b.spec.style !== 'raven').map(b => skyBirdLevel(d, b.spec.style)),
        frigatebirdLevel(d, scale, mobile),
        frigatebirdLevel(d, scale * 2, mobile),
        octopusLevel(frame, d * d),
      ]
    }
    expect(new Set(levels(25)), profile).toEqual(new Set([0]))
    if (mobile) expect(moths.every(m => m.root.userData.level !== 0)).toBe(true)
    // Count metre centres. At exactly 25 m the near shape still owns the boundary,
    // and at 31 m the far shape may already own it. Zoom can move both switches.
    const samples = Array.from({ length: 121 }, (_, d) => levels(d + .5))
    for (let i = 0; i < samples[0].length; i++) {
      const track = samples.map(row => row[i])
      expect(track.indexOf(1)).toBeGreaterThanOrEqual(25)
      expect(track.indexOf(2) - track.indexOf(1)).toBeGreaterThanOrEqual(6)
    }
  }
})
