import { describe, expect, it } from 'vitest'
import { CLOUD_HANDOVER_WARM_FRAMES, CloudHandover, marchSetting, newStepHold, steppedCloudShadows, steppedLimbShafts, steppedMarchIce } from '../../src/fx/post/cloudHandover'
import { postClouds, postCloudGround, postCloudSun } from '../../src/fx/post/params'

// A graphics level step must never show as a cut in the clouds (#954). These hold what a player would
// see as one: a pass switched off while it still shows,
// the march shown before it has drawn a frame, and a slow frame at the step carrying the fade across.
// The fade length these run at, which is the setting's own default.
const seconds = 0.6
const live = (h: CloudHandover, wanted: boolean, dt = 1 / 60, able = true) => ({ ...h.step({ wanted, able, dt, seconds, snap: false }) })
const settle = (h: CloudHandover, wanted: boolean) => ({ ...h.step({ wanted, able: true, dt: 1 / 60, seconds, snap: true }) })

describe('cloud handover between the dome and the march (#954)', () => {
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

  it("keeps the clouds' two lights through the fade, so a step down never dims them at once (#1053)", () => {
    const lights = [postCloudSun, postCloudGround], before = lights.map(p => p.value)
    try {
      const h = new CloudHandover()
      for (const p of lights) p.value = 0.4
      settle(h, true)
      for (const p of lights) p.value = 0
      let s = live(h, false)
      for (let i = 0; i < 10000 && s.draw; i++) {
        for (const p of lights) expect(marchSetting(p)).toBe(0.4)
        s = live(h, false)
      }
      expect(s.draw).toBe(false)
      for (const p of lights) expect(marchSetting(p)).toBe(0)
    } finally { lights.forEach((p, i) => { p.value = before[i] }) }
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

  // Bug: post.cloudHandover 0 says "one frame, as before", but the cloud shadow and limb shaft strengths
  // kept the leaving level's value for one more frame, and the march's own settings could be held too.
  // At 0 every number a level sets must be the live one on the step frame itself.
  it('holds nothing at a fade length of 0: a step lands whole on its own frame', () => {
    const off = 0
    const hold = newStepHold()
    // High, the march drawn and asked for, shadows and shafts on.
    expect(steppedCloudShadows(hold, 1, true, true, off)).toBe(1)
    expect(steppedLimbShafts(hold, 1, true, true, 1, off)).toBe(1)
    // The step frame down to a level without them: the sky still says the march is drawn (the post chain
    // has not run yet this frame), and both must already read the lower level's 0.
    expect(steppedCloudShadows(hold, 0, true, false, off)).toBe(0)
    expect(steppedLimbShafts(hold, 0, true, false, 1, off)).toBe(0)
    // The step frame back up, the march not yet drawn: both read the higher level's value at once.
    expect(steppedLimbShafts(hold, 0, false, false, 1, off)).toBe(0)
    expect(steppedCloudShadows(hold, 1, false, true, off)).toBe(1)
    expect(steppedLimbShafts(hold, 1, false, true, 1, off)).toBe(1)
    // The halo's ice likewise: the live number, whatever the level before had.
    expect(steppedMarchIce(hold, 1, true, 1, off)).toBe(1)
    expect(steppedMarchIce(hold, 0, true, 1, off)).toBe(0)
    expect(steppedMarchIce(hold, 0.5, false, 1, off)).toBe(0.5)

    // The post chain's side at 0: the pass stops on the step frame, it is not called a quiet fade end, and
    // the march's own level settings are read live, not held.
    const h = new CloudHandover()
    const was = postClouds.value
    try {
      postClouds.value = 1 as never
      expect({ ...h.step({ wanted: true, able: true, dt: 1 / 60, seconds: off, snap: false }) }).toMatchObject({ draw: true, share: 1 })
      postClouds.value = 0 as never
      expect({ ...h.step({ wanted: false, able: true, dt: 1 / 60, seconds: off, snap: false }) }).toMatchObject({ draw: false, share: 0, faded: false })
      expect(marchSetting(postClouds)).toBe(0)
      expect(h.fading).toBe(false)
      // And back: shown whole on its first frame, as a swap is, with no frames drawn unseen.
      postClouds.value = 1 as never
      expect({ ...h.step({ wanted: true, able: true, dt: 1 / 60, seconds: off, snap: false }) }).toMatchObject({ draw: true, share: 1, resumed: true })
    } finally { postClouds.value = was }
  })

  it('with a fade, holds the shadow and the shafts on the step frame and moves the shafts with the share', () => {
    const on = 0.6
    const hold = newStepHold()
    expect(steppedCloudShadows(hold, 1, true, true, on)).toBe(1)
    expect(steppedLimbShafts(hold, 1, true, true, 1, on)).toBe(1)
    // The step frame down: held, so nothing jumps before the fade has begun.
    expect(steppedCloudShadows(hold, 0, true, false, on)).toBe(1)
    expect(steppedLimbShafts(hold, 0, true, false, 1, on)).toBe(1)
    // Part way: the shafts are at the march's share of the way between the two levels' strengths.
    expect(steppedLimbShafts(hold, 0, true, false, 0.25, on)).toBeCloseTo(0.25, 6)
    // The fade over, the dome alone: the lower level's own value.
    expect(steppedLimbShafts(hold, 0, false, false, 1, on)).toBe(0)
    expect(steppedCloudShadows(hold, 0, false, false, on)).toBe(0)
  })

  // Bug: the world is updated before the post chain steps, so on the step frame the sun's ice halo read the lower
  // level's post.clouds 0 and went out for that frame. Then it was held whole, and went out in one frame at the
  // fade's end. Going up, it stood whole over a march that did not show yet.
  it('fades the ice halo round the sun with the march, with no frame that jumps in either direction', () => {
    const h = new CloudHandover(), hold = newStepHold(), dt = 1 / 60
    let drawn = false, share = 1
    /** One frame in the game's order: the world reads the setting, then the post chain steps. */
    const frame = (setting: number) => {
      const ice = drawn ? steppedMarchIce(hold, setting, drawn, share, seconds) : 0
      const s = live(h, setting > 0, dt)
      drawn = s.draw
      share = s.draw ? s.share : 1
      return ice
    }
    // No frame may move it further than twice the fade's own mean rate.
    const most = 2 * dt / seconds
    const cross = (setting: number, from: number, to: number) => {
      let ice = from
      for (let i = 0; i < 200; i++) {
        const next = frame(setting)
        expect(Math.abs(next - ice), `frame ${i} toward post.clouds ${setting}`).toBeLessThanOrEqual(most)
        ice = next
      }
      expect(ice).toBe(to)
    }
    frame(1)
    expect(frame(1)).toBe(1)
    cross(0, 1, 0)
    cross(1, 0, 1)
  })
})
