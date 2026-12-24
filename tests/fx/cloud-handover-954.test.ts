import { describe, expect, it } from 'vitest'
import { CLOUD_HANDOVER_WARM_FRAMES, CloudHandover, marchSetting } from '../../src/fx/post/cloudHandover'
import { postCloudHandover, postClouds } from '../../src/fx/post/params'

// A graphics level step must never show as a cut in the clouds (#954). These hold what a player would
// see as one: a pass switched off while it still shows,
// the march shown before it has drawn a frame, and a slow frame at the step carrying the fade across.
const seconds = postCloudHandover.def.default as number
const live = (h: CloudHandover, wanted: boolean, dt = 1 / 60, able = true) => ({ ...h.step({ wanted, able, dt, seconds, snap: false }) })
const settle = (h: CloudHandover, wanted: boolean) => ({ ...h.step({ wanted, able: true, dt: 1 / 60, seconds, snap: true }) })

describe('cloud handover between the dome and the march (#954)', () => {
  it('fades by default, so a level step is not a one-frame swap', () => {
    expect(seconds).toBeGreaterThan(0)
  })

  it('keeps the march drawn until its share is gone', () => {
    const h = new CloudHandover()
    expect(settle(h, true)).toMatchObject({ draw: true, share: 1 })
    let last = 1, frames = 0
    for (;;) {
      const s = live(h, false)
      expect(s.share).toBeGreaterThanOrEqual(0)
      expect(s.share).toBeLessThanOrEqual(last)
      // The pass may stop only on a frame where it no longer shows.
      if (!s.draw) { expect(s.share).toBe(0); break }
      last = s.share
      expect(++frames).toBeLessThan(10000)
    }
    // It took more than a frame: both pictures were drawn while they crossed.
    expect(frames).toBeGreaterThan(2)
  })

  it('draws the march before it shows it, so it never appears with an empty history', () => {
    const h = new CloudHandover()
    expect(settle(h, false)).toMatchObject({ draw: false, share: 0 })
    const first = live(h, true)
    expect(first).toMatchObject({ draw: true, share: 0, resumed: true })
    let drawnUnseen = 1
    for (;;) {
      const s = live(h, true)
      expect(s.draw).toBe(true)
      expect(s.resumed).toBe(false)
      if (s.share > 0) break
      expect(++drawnUnseen).toBeLessThan(10000)
    }
    expect(drawnUnseen).toBeGreaterThanOrEqual(CLOUD_HANDOVER_WARM_FRAMES)
    let s = live(h, true)
    for (let i = 0; i < 10000 && s.share < 1; i++) s = live(h, true)
    expect(s).toMatchObject({ draw: true, share: 1 })
  })

  it('does not let one slow frame at the step carry the fade across', () => {
    const steady = new CloudHandover(), hitched = new CloudHandover()
    settle(steady, true); settle(hitched, true)
    // The frame of the step itself took 0.4 s on one of them (a Pixel 11 Pro froze 0.39 s there).
    const a = live(steady, false, 1 / 20), b = live(hitched, false, 0.4)
    expect(b.share).toBe(a.share)
    expect(b.draw).toBe(true)
    // A clock that is not a number moves nothing.
    expect(live(hitched, false, NaN).share).toBe(b.share)
  })

  it('reverses from where it is when the level steps back mid-fade', () => {
    const h = new CloudHandover()
    settle(h, true)
    let s = live(h, false)
    for (let i = 0; i < 10; i++) s = live(h, false)
    const turned = live(h, true)
    expect(turned.draw).toBe(true)
    expect(turned.resumed).toBe(false)
    expect(turned.share).toBeGreaterThan(s.share)
    expect(turned.share).toBeLessThan(1)
  })

  it('gives the dome the whole sky when the graph cannot draw the march, and goes straight to the end under cover', () => {
    const h = new CloudHandover()
    settle(h, true)
    expect(live(h, true, 1 / 60, false)).toMatchObject({ draw: false, share: 0 })
    expect(settle(h, true)).toMatchObject({ draw: true, share: 1 })
    expect(settle(h, false)).toMatchObject({ draw: false, share: 0 })
    // After everything was released the first frame has no picture to be continuous with.
    h.reset()
    expect(live(h, true)).toMatchObject({ draw: true, share: 1 })
  })

  it('keeps the march as the level it is leaving drew it until the fade ends', () => {
    // The lower level writes post.clouds 0 on the step frame, and the march's density is multiplied by it:
    // read live, the volume would empty in that frame while the dome was still fading in.
    const before = postClouds.value
    try {
      const h = new CloudHandover()
      postClouds.value = 1
      settle(h, true)
      expect(marchSetting(postClouds)).toBe(1)
      postClouds.value = 0
      let s = live(h, false)
      expect(s.draw).toBe(true)
      expect(marchSetting(postClouds)).toBeGreaterThan(0)
      for (let i = 0; i < 10000 && s.draw; i++) {
        expect(marchSetting(postClouds)).toBeGreaterThan(0)
        s = live(h, false)
      }
      expect(s).toMatchObject({ draw: false, share: 0, faded: true })
      expect(marchSetting(postClouds)).toBe(0)
      // Back up: the level's own value at once, whatever was held.
      postClouds.value = 0.5
      live(h, true)
      expect(marchSetting(postClouds)).toBe(0.5)
    } finally { postClouds.value = before }
  })

  it('leaves what the clouds hold alone when the mist crosses beside them', () => {
    // Both fades step every frame. If the mist's wrote the clouds' held settings, the clouds would empty on
    // the step frame at any level where the mist is not leaving.
    const before = postClouds.value
    try {
      const clouds = new CloudHandover(), mist = new CloudHandover(false)
      postClouds.value = 1
      settle(clouds, true); settle(mist, true)
      postClouds.value = 0
      const s = live(clouds, false)
      expect(live(mist, true).share).toBe(1)
      expect(s.draw).toBe(true)
      expect(marchSetting(postClouds)).toBe(1)
      mist.reset()
      expect(marchSetting(postClouds)).toBe(1)
      // On the same clock the two shares are the same number.
      settle(clouds, true); settle(mist, true)
      for (let i = 0; i < 12; i++) expect(live(mist, false).share).toBe(live(clouds, false).share)
    } finally { postClouds.value = before }
  })

  it('reports a fade out as under way from its first frame, even on a frame the clock did not move', () => {
    // A caller that waits for the fade to finish must not see it as finished while the march still has the
    // whole picture and is only about to leave: its passes would never be seen to sleep.
    const h = new CloudHandover()
    settle(h, true)
    expect(h.fading).toBe(false)
    const s = live(h, false, 0)
    expect(s).toMatchObject({ draw: true, share: 1 })
    expect(h.fading).toBe(true)
    let frames = 0
    while (h.fading) { live(h, false); expect(++frames).toBeLessThan(10000) }
    expect(h.share).toBe(0)
  })

  it('swaps in one frame with the time set to 0, as before the fade existed', () => {
    const h = new CloudHandover()
    const at0 = (wanted: boolean) => ({ ...h.step({ wanted, able: true, dt: 1 / 60, seconds: 0, snap: false }) })
    expect(at0(true)).toMatchObject({ draw: true, share: 1 })
    expect(at0(false)).toMatchObject({ draw: false, share: 0 })
  })
})
