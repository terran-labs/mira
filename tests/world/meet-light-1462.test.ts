import { expect, it } from 'vitest'
import { Vector3 } from 'three/webgpu'
import { sunSpatialScale } from '../../shared/params'
import { readLinkStart, settleVisitLight } from '../../src/world/linkStart'
import { MEET_LINKS } from '../../src/world/meetLinks'
import { currentHour } from '../../src/world/sky/dayCycle'
import { hourWhere } from '../../src/world/sky/hourWhere'
import { sunDayLength, sunTimeOfDay } from '../../src/world/sky/skyParams'
import { VisualDayClock } from '../../src/world/sky/visualDayClock'
import { wrapHour } from '../../src/world/sky/skyMath'

// The last covered sky sample was at the pad, before the meeting
// lens took over. The clock must not ease from that stale sample.
it.each(MEET_LINKS)('draws the first sky at the held %s lens within a minute of local time', meet => {
  const saved = [sunTimeOfDay.value, sunDayLength.value, sunSpatialScale.value]
  try {
    sunDayLength.value = 0
    sunSpatialScale.value = 1
    const size = 2048, lens = { x: size / 3, y: 20, z: 0, yaw: 0, pitch: 0, near: .1 }
    for (const opens of [true, false]) {
      const eye = new Vector3(), clock = new VisualDayClock()
      sunTimeOfDay.value = 3
      clock.update(0, 12, 0, 1)
      clock.resume(true)
      const link = readLinkStart(new URLSearchParams({ meet, time: '22' }), () => {})
      const visit = link.take({
        opens, setHour(h) { sunTimeOfDay.value = h },
        terrain: { size, meetStart: () => ({
          animal: lens, home: lens.x, position: new Vector3(), heading: 0,
          look: 0, pose: lens, note: '', beside: [],
        }) },
      })
      if (!visit?.pose) throw Error('Missing meeting lens for ' + meet)
      const pose = visit.pose
      let first = NaN
      settleVisitLight({ update() { eye.set(pose.x, pose.y, pose.z) } }, {
        resumeVisualClock: catchUp => clock.resume(catchUp),
        update(dt) {
          clock.update(1, currentHour(), dt, 1)
          first = wrapHour(clock.hour + hourWhere(eye.x, size) - currentHour())
        },
      })
      if (!opens) expect(sunTimeOfDay.value).toBe(3)
      expect(Math.abs(first - (opens ? 22 : hourWhere(pose.x, size)))).toBeLessThan(1 / 60)
    }
  } finally {
    ;[sunTimeOfDay.value, sunDayLength.value, sunSpatialScale.value] = saved
  }
})
