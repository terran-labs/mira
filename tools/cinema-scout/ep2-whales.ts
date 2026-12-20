import { applyChannelDefaults, params, worldSeed } from '../../shared/params'
import { wrapCoord } from '../../shared/wrap'
import { applyPlanet } from '../../src/world/planets'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { seaLevel, snapSeaLevel } from '../../src/world/seaLevel'
import { buildSeabedLifeLayout } from '../../src/world/terrain/SeabedLife'
import { buildSunkenLayout } from '../../src/world/terrain/sunkenStructures'
import { isSeaCavern } from '../../src/world/terrain/caves/seaCaveLayout'
import { planWorldWhaleSharks, whaleSharkOptions } from '../../src/world/water/whaleSharks/world'
import { newPose, whaleSharkPose } from '../../src/world/water/whaleSharks/pose'

applyChannelDefaults('beta')
applyPlanet('archipelago', 7, { source: 'preset' })
if (params.get('world.spaceBases')) params.set('world.spaceBases', 1 as never, 'preset')
snapSeaLevel()
const data = generateTerrain(worldSeed.value, currentTerrainSettings())
sealSeam(data)
const sampler = new HeightSampler(data)
const size = data.size
const sea = seaLevel()
const wrap = (v: number) => wrapCoord(v, size)
const delta = (a: number, b: number) => { let d = b - a; d -= Math.round(d / size) * size; return d }
const flatDist = (ax: number, az: number, bx: number, bz: number) => Math.hypot(delta(ax, bx), delta(az, bz))
const n = { x: 0, y: 1, z: 0 }
const slopeAt = (x: number, z: number) => { sampler.normalAt(x, z, n); return Math.acos(Math.min(1, n.y)) * 180 / Math.PI }

console.log(`=== ARCHIPELAGO SEED 7 (size=${size} m, sea=${sea.toFixed(2)} m) ===\n`)

// 1. Space Bases + nearby flat shoreline apron for SolarCampfire
const bases = data.spaceBases ?? []
console.log(`-- SPACE BASES (${bases.length}) --`)
for (const b of bases) {
  let bestShore: { x: number; z: number; y: number; slope: number; dBase: number; dWater: number } | null = null
  for (let r = b.footprintRadius + 18; r <= b.footprintRadius + 160; r += 8) {
    for (let a = 0; a < 36; a++) {
      const ang = (a / 36) * Math.PI * 2
      const x = wrap(b.x + Math.cos(ang) * r)
      const z = wrap(b.z + Math.sin(ang) * r)
      const y = sampler.heightAt(x, z)
      const sl = slopeAt(x, z)
      if (y > sea + 0.6 && y < sea + 6.0 && sl < 7.5) {
        let dWater = Infinity
        for (let wr = 10; wr <= 60; wr += 10) {
          for (let wa = 0; wa < 12; wa++) {
            const wx = wrap(x + Math.cos((wa / 12) * Math.PI * 2) * wr)
            const wz = wrap(z + Math.sin((wa / 12) * Math.PI * 2) * wr)
            if (sea - sampler.heightAt(wx, wz) > 3) { dWater = Math.min(dWater, wr); break }
          }
          if (dWater < Infinity) break
        }
        if (dWater <= 45) {
          if (!bestShore || sl + dWater * 0.15 < bestShore.slope + bestShore.dWater * 0.15) {
            bestShore = { x, z, y, slope: sl, dBase: r, dWater }
          }
        }
      }
    }
  }
  console.log(`  space-base:${b.archetype} at (${b.x.toFixed(1)}, ${b.y.toFixed(1)}, ${b.z.toFixed(1)}) r=${b.footprintRadius.toFixed(1)}`)
  if (bestShore) {
    console.log(`    -> Best SolarCampfire shore apron: (${bestShore.x.toFixed(1)}, ${bestShore.y.toFixed(2)}, ${bestShore.z.toFixed(1)}) slope=${bestShore.slope.toFixed(1)}deg, dBase=${bestShore.dBase.toFixed(0)}m, dWater=${bestShore.dWater.toFixed(0)}m`)
  }
}

// 2. Underwater wonders: vents, sunken structures, sea caves, kelp groves
const seabed = buildSeabedLifeLayout(data, sea, 1, false, true)
const sunken = buildSunkenLayout(data, sea)
const seaCaves = (data.caverns ?? []).filter(isSeaCavern)
console.log(`\n-- UNDERWATER WONDERS --`)
console.log(`  Thermal vents: ${seabed.vents.length}`)
for (const v of seabed.vents.slice(0, 8)) {
  console.log(`    vent (${v.x.toFixed(1)}, ${v.y.toFixed(1)}, ${v.z.toFixed(1)}) depth=${(sea - v.y).toFixed(1)}m h=${v.height.toFixed(1)}m`)
}
console.log(`  Sunken structures: ${sunken.length}`)
for (const s of sunken.slice(0, 8)) {
  console.log(`    sunken:${s.kind} (${s.x.toFixed(1)}, ${s.y.toFixed(1)}, ${s.z.toFixed(1)}) depth=${(sea - s.y).toFixed(1)}m r=${s.radius.toFixed(1)}m`)
}
console.log(`  Sea grottos/caves: ${seaCaves.length}`)
for (const c of seaCaves.slice(0, 6)) {
  console.log(`    seaCave (${c.x.toFixed(1)}, ${c.y.toFixed(1)}, ${c.z.toFixed(1)}) depth=${(sea - c.y).toFixed(1)}m`)
}
console.log(`  Kelp stems total: ${seabed.kelp?.length ?? 0}`)

// 3. Whale shark deterministic plan
const plan = planWorldWhaleSharks(data, { sea, seaKind: 1, frozen: false }, whaleSharkOptions())
console.log(`\n-- WHALE SHARK PLAN (families=${plan.families.length}, cycle=${plan.cycle}s, cruise=${plan.cruise}m/s) --`)
const pose = newPose()
for (const fam of plan.families) {
  const adults = fam.members.filter(m => m.adult)
  const calves = fam.members.filter(m => !m.adult)
  console.log(`\nFamily ${fam.index}: ${adults.length} adults (${adults.map(a => a.length.toFixed(1) + 'm').join(', ')}), ${calves.length} calves (${calves.map(c => c.length.toFixed(1) + 'm').join(', ')}), phase=${fam.phase.toFixed(1)}s`)
  for (const leg of fam.legs) {
    const tStart = ((leg.start - fam.phase) % plan.cycle + plan.cycle) % plan.cycle
    const tMid = (tStart + leg.duration * 0.5) % plan.cycle
    whaleSharkPose(plan, fam.index, 0, tMid, pose)
    const depth = sea - pose.y
    const extra = leg.kind === 'linger'
      ? `at (${leg.x.toFixed(0)}, ${leg.z.toFixed(0)}) ringR=${leg.ringR.toFixed(0)}m partner=${leg.partner}`
      : `len=${leg.length.toFixed(0)}m mid=(${pose.x.toFixed(0)}, ${pose.z.toFixed(0)})`
    console.log(`  [${leg.mood.padEnd(9)}] room t=${tStart.toFixed(0).padStart(4)}s..${((tStart + leg.duration) % plan.cycle).toFixed(0).padStart(4)}s (dur=${leg.duration.toFixed(0)}s) depth=${depth.toFixed(1)}m ${extra}`)
  }
  console.log(`  Events (${fam.events.length}):`)
  for (const ev of fam.events) {
    const tStart = ((ev.start - fam.phase) % plan.cycle + plan.cycle) % plan.cycle
    const tPeak = (tStart + ev.duration * 0.5) % plan.cycle
    whaleSharkPose(plan, fam.index, ev.member, tPeak, pose)
    console.log(`    [${ev.mood.padEnd(7)}] member=${ev.member} (${fam.members[ev.member].length.toFixed(1)}m) room t=${tStart.toFixed(1)}s (dur=${ev.duration}s) peak=(${pose.x.toFixed(0)}, ${pose.y.toFixed(1)}, ${pose.z.toFixed(0)}) depth=${(sea - pose.y).toFixed(1)}m`)
  }
}

if (bases.length) {
  const b0 = bases[0]
  console.log(`\n-- TWO-FAMILY POD MEETINGS (sorted by distance to space-base:${b0.archetype}) --`)
  const pods: { fam: number; partner: number; tStart: number; dur: number; x: number; z: number; depth: number; dBase: number }[] = []
  for (const fam of plan.families) {
    for (const leg of fam.legs) {
      if (leg.mood === 'pod' && leg.partner >= 0 && fam.index < leg.partner) {
        const tStart = ((leg.start - fam.phase) % plan.cycle + plan.cycle) % plan.cycle
        pods.push({ fam: fam.index, partner: leg.partner, tStart, dur: leg.duration, x: leg.x, z: leg.z, depth: sea - leg.y, dBase: flatDist(b0.x, b0.z, leg.x, leg.z) })
      }
    }
  }
  pods.sort((a, b) => a.dBase - b.dBase)
  for (const p of pods) {
    console.log(`  Fam ${p.fam} + Fam ${p.partner}: room t=${p.tStart.toFixed(0)}s (dur=${p.dur.toFixed(0)}s) at (${p.x.toFixed(0)}, ${p.z.toFixed(0)}) depth=${p.depth.toFixed(1)}m, distFromBase=${p.dBase.toFixed(0)}m`)
  }
}
