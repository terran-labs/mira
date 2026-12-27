/**
 * Tropic whale shark meet link & wildlife company registration (#1259 Part 4).
 *
 * Whale sharks are rendered and simulated by `WhaleSharks` (`water/whaleSharks/mount.ts`).
 * This lightweight sea cast part reads the shared cached `WhaleSharkPlan` on `TropicSeaPlan`
 * so `?meet=whale-shark` opens an underwater traveling lens alongside a cruising 14 m adult
 * and `wildlifeCompanyAt` recognizes parked visitors watching them pass.
 */
import { wrapCoord } from '../../../../shared/wrap'
import { dayNow } from '../../sky/dayCycle'
import { newPose, whaleSharkPose } from '../../water/whaleSharks/pose'
import { memberOf, type Relative, type Whereabouts } from '../meet'
import type { SeaCast, SeaStage } from './family'
import type { TropicSeaPlan } from './world'

/** Distance from which a parked visitor counts as keeping a cruising whale shark company (< 60 m alone check). */
const WHALE_SHARK_NOTICE = 36

/** Front-3/4 angles off the nose so both desktop and upright phone frame the wide head, fins, and spotted body clearly. */
const SHARK_ASIDE = [0.65, -0.65, 1.05, -1.05] as const

export function whaleSharkMeet(_stage: SeaStage, initial: TropicSeaPlan): SeaCast<TropicSeaPlan> {
  let plan = initial, shown = NaN
  const pose = newPose()
  const herdPose = newPose()

  const adultsOf = (current: TropicSeaPlan) => {
    const out: { fi: number; mi: number }[] = []
    for (let fi = 0; fi < current.whaleSharks.families.length; fi++) {
      const fam = current.whaleSharks.families[fi]
      for (let mi = 0; mi < fam.members.length; mi++) {
        if (fam.members[mi].adult) out.push({ fi, mi })
      }
    }
    if (!out.length) {
      for (let fi = 0; fi < current.whaleSharks.families.length; fi++) {
        for (let mi = 0; mi < current.whaleSharks.families[fi].members.length; mi++) out.push({ fi, mi })
      }
    }
    return out
  }

  return {
    update(frame, current) {
      plan = current
      shown = frame.t
    },
    hide() {},
    visit(report) {
      const t = Number.isFinite(shown) ? shown : dayNow()
      const ws = plan.whaleSharks
      for (let fi = 0; fi < ws.families.length; fi++) {
        const fam = ws.families[fi]
        for (let mi = 0; mi < fam.members.length; mi++) {
          const m = fam.members[mi]
          const p = whaleSharkPose(ws, fi, mi, t, pose, null)
          if (!Number.isFinite(p.x + p.y + p.z)) continue
          report(wrapCoord(p.x, ws.size), p.y, wrapCoord(p.z, ws.size), m.length * 0.16, 4, 'whale-shark', 'a whale shark', true, WHALE_SHARK_NOTICE)
        }
      }
    },
    whereabouts(animal, t, current): Whereabouts | undefined {
      const which = memberOf(animal, 'whale-shark')
      if (which === undefined) return undefined
      const ws = current.whaleSharks
      const adults = adultsOf(current)
      const pick = adults[which]
      if (!pick) return undefined
      const fam = ws.families[pick.fi]
      const p = whaleSharkPose(ws, pick.fi, pick.mi, t, pose, null)
      if (!Number.isFinite(p.x + p.y + p.z)) return undefined
      const sea = ws.sea, size = ws.size
      const y = Math.min(p.y - 0.9, sea - 2.2)
      const herd: Relative[] = []
      for (let mi = 0; mi < fam.members.length; mi++) {
        if (mi === pick.mi) continue
        const hp = whaleSharkPose(ws, pick.fi, mi, t, herdPose, null)
        if (!Number.isFinite(hp.x + hp.y + hp.z)) continue
        herd.push({
          x: wrapCoord(hp.x, size),
          y: Math.min(hp.y - 0.7, sea - 2.0),
          z: wrapCoord(hp.z, size),
          hx: Math.sin(hp.yaw),
          hz: Math.cos(hp.yaw),
          tall: fam.members[mi].adult ? 2.4 : 1.4,
        })
      }
      const base = {
        x: wrapCoord(p.x, size),
        y,
        z: wrapCoord(p.z, size),
        hx: Math.sin(p.yaw),
        hz: Math.cos(p.yaw),
        tall: 2.4,
        long: 8.5,
        keep: 16,
        lensDistance: (aspect: number) => aspect < 1 ? 14.5 : 13.5,
        lensUp: 1.0,
        aside: SHARK_ASIDE,
        roaming: true,
        underwater: true,
        herd,
        about: () => ({ home: wrapCoord(p.x, size), hour: 12, way: [] }),
      }
      if (which === 0 && adults.length > 1) {
        const instead = adults.slice(1).map((_, i) => `whale-shark:${i + 1}`)
        const homeStop = fam.stops[0]
        return { ...base, instead, lives: { x: homeStop?.x ?? base.x, z: homeStop?.z ?? base.z } }
      }
      return base
    },
    dispose() {},
  }
}
