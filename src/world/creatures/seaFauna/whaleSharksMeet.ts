/**
 * Tropic whale shark meet link & wildlife company registration (#1259 Part 4).
 *
 * Whale sharks are rendered and simulated by `WhaleSharks` (`water/whaleSharks/mount.ts`) on
 * `waterTime()`. This lightweight sea cast part reads the shared cached `WhaleSharkPlan` on
 * `TropicSeaPlan`, translating `dayNow()` offsets onto `waterTime()` so `?meet=whale-shark`
 * opens a traveling underwater lens right alongside the live drawn 14 m adult in both offline
 * and online rooms, and `wildlifeCompanyAt` recognizes parked visitors watching them pass.
 */
import { wrapCoord } from '../../../../shared/wrap'
import { dayNow } from '../../sky/dayCycle'
import { waterTime } from '../../water/seaWaves'
import { newPose, whaleSharkPose } from '../../water/whaleSharks/pose'
import { memberOf, type Relative, type Whereabouts } from '../meet'
import type { SeaCast, SeaStage } from './family'
import type { TropicSeaPlan } from './world'

/** Distance from which a parked visitor counts as keeping a cruising whale shark company (< 60 m alone check). */
const WHALE_SHARK_NOTICE = 36

/** Front-3/4 flank angles (~47 to 69 deg off nose) so desktop and upright phone frame the whole 14 m whale shark head-to-tail. */
const SHARK_ASIDE = [1.0, -1.0, 0.82, -0.82, 1.2, -1.2] as const

/** Translate a `dayNow()` timestamp onto `WhaleSharks`'s `waterTime()` clock. */
const sharkTime = (t: number): number => waterTime() + (t - dayNow())

export function whaleSharkMeet(_stage: SeaStage, initial: TropicSeaPlan): SeaCast<TropicSeaPlan> {
  let plan = initial
  const pose = newPose()
  const herdPose = newPose()

  /**
   * Ordered member roster:
   * - index 0: family 0's lead adult
   * - indices 1..k: remaining members of family 0 (matching `first.herd` 1-to-1 for `meet-any-1065`)
   * - indices k+1..: lead adults of other families (used by `instead` fallback)
   */
  const rosterOf = (current: TropicSeaPlan) => {
    const families = current.whaleSharks?.families ?? []
    const entries: { fi: number; mi: number }[] = []
    let primaryHerdCount = 0
    if (families.length > 0) {
      const f0 = families[0]
      let lead = f0.members.findIndex(m => m.adult)
      if (lead < 0) lead = 0
      if (f0.members[lead]) {
        entries.push({ fi: 0, mi: lead })
        for (let mi = 0; mi < f0.members.length; mi++) {
          if (mi !== lead) { entries.push({ fi: 0, mi }); primaryHerdCount++ }
        }
      }
      for (let fi = 1; fi < families.length; fi++) {
        const fam = families[fi]
        let adult = fam.members.findIndex(m => m.adult)
        if (adult < 0) adult = 0
        if (fam.members[adult]) entries.push({ fi, mi: adult })
      }
    }
    return { entries, primaryHerdCount }
  }

  return {
    update(_frame, current) {
      plan = current
    },
    hide() {},
    visit(report) {
      const ws = plan.whaleSharks
      if (!ws) return
      const wt = waterTime()
      for (let fi = 0; fi < ws.families.length; fi++) {
        const fam = ws.families[fi]
        for (let mi = 0; mi < fam.members.length; mi++) {
          const m = fam.members[mi]
          const p = whaleSharkPose(ws, fi, mi, wt, pose, null)
          if (!Number.isFinite(p.x + p.y + p.z)) continue
          report(wrapCoord(p.x, ws.size), p.y, wrapCoord(p.z, ws.size), m.length * 0.16, 4, 'whale-shark', 'a whale shark', true, WHALE_SHARK_NOTICE)
        }
      }
    },
    whereabouts(animal, t, current): Whereabouts | undefined {
      const which = memberOf(animal, 'whale-shark')
      if (which === undefined) return undefined
      const ws = current.whaleSharks
      if (!ws) return undefined
      const { entries, primaryHerdCount } = rosterOf(current)
      const pick = entries[which]
      if (!pick) return undefined
      const fam = ws.families[pick.fi]
      const wt = sharkTime(t)
      const p = whaleSharkPose(ws, pick.fi, pick.mi, wt, pose, null)
      if (!Number.isFinite(p.x + p.y + p.z)) return undefined
      const sea = ws.sea, size = ws.size
      const member = fam.members[pick.mi]
      const y = Math.min(p.y - (member.adult ? 0.6 : 0.5), sea - 2.2)
      const hx = Math.sin(p.yaw), hz = Math.cos(p.yaw)
      const herd: Relative[] = []
      for (let mi = 0; mi < fam.members.length; mi++) {
        if (mi === pick.mi) continue
        const hp = whaleSharkPose(ws, pick.fi, mi, wt, herdPose, null)
        if (!Number.isFinite(hp.x + hp.y + hp.z)) continue
        herd.push({
          x: wrapCoord(hp.x, size),
          y: Math.min(hp.y - (fam.members[mi].adult ? 0.6 : 0.5), sea - 2.2),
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
        hx,
        hz,
        tall: member.adult ? 2.4 : 1.4,
        long: member.adult ? 8.5 : 5.5,
        keep: 18,
        lensDistance: (aspect: number) => aspect < 1 ? 16.5 : 13.5,
        lensUp: 0.4,
        aside: SHARK_ASIDE,
        lensCost: (way: number, back: number, looks: NonNullable<Whereabouts['looks']>) => {
          const ox = Math.sin(way) * back, oz = Math.cos(way) * back
          const dot = Math.max(-1, Math.min(1, (ox * hx + oz * hz) / Math.max(1e-4, back)))
          const off = Math.acos(dot)
          // Prefer ~57 deg on wide screens and ~47 deg on upright phones so the full 13 m body fits cleanly without clipping.
          const ideal = back > 15 ? 0.82 : 1.0
          let cost = Math.abs(off - ideal) * 6 + (off < 0.65 ? 20 : 0)
          // Keep the lens on the open outer flank of the pod so a 15 m wingman's nose or tail never clips the foreground corners.
          const invBack2 = 1 / Math.max(1, back * back)
          for (const lk of looks) {
            for (const one of lk.herd ?? herd) {
              const dx = wrapCoord(one.x - lk.x, size), dz = wrapCoord(one.z - lk.z, size)
              const whx = one.hx ?? hx, whz = one.hz ?? hz
              const k = Math.min(1, Math.max(0, (dx * ox + dz * oz) * invBack2))
              const nearEye = Math.hypot(ox - dx, oz - dz) < 18
                || Math.hypot(ox - (dx + whx * 6), oz - (dz + whz * 6)) < 11
                || Math.hypot(ox - (dx - whx * 6), oz - (dz - whz * 6)) < 11
              if (nearEye || (k > 0.15 && Math.hypot(dx - ox * k, dz - oz * k) < 7)) {
                cost += 35
                break
              }
            }
          }
          return cost
        },
        roaming: true,
        underwater: true,
        herd,
        about: () => ({ home: wrapCoord(p.x, size), hour: 12, way: [] }),
      }
      const otherStart = 1 + primaryHerdCount
      if (which === 0 && entries.length > otherStart) {
        const instead = entries.slice(otherStart).map((_, i) => `whale-shark:${otherStart + i}`)
        return { ...base, instead, lives: { x: base.x, z: base.z } }
      }
      return base
    },
    dispose() {},
  }
}
