import { COMPASS, glassZone, RIM, surveyDistance } from '../../chime/survey'
import type { SliceStep } from '../../../core/sliced'
import { chimeSearchSteps, plateClearings, singerClearings, singerPlace } from '../../chime/sites'
import { fireBaseGround } from '../../terrain/fireFlora/layout'
import { fissureAt, fissureHalfWidth } from '../../terrain/fireFissures'
import { hasFireDeposit } from '../../terrain/fireSoil'
import { length2D } from '../../terrain/noise'
import { kalraithObsidianZone, obsidianCountry, volcanicSoilShare } from '../../terrain/regionalGeology'
import { terrainTriangle } from '../../terrain/rockCover'
import type { HeightSampler } from '../../terrain/sampler'
import { fireDrawnSoilAt, sampleGrid } from '../../terrain/surface'
import type { CreaturePlan } from '../plan'
import { SceneryOccupancy } from '../../terrain/sceneryOccupancy'
import type { WorldFaunaContext } from '../worldFauna'

const INSIDE = .8

/** The bank survey and the moving feet read the same ground. Only the
 * survey uses the original liquid level and the repeatable court angles. */
export function birdFooting(sampler: HeightSampler, liquid: (x:number,z:number) => number,
  clearance: number, zone = kalraithObsidianZone) {
  const { data } = sampler
  // The old coast chose shelves by weathering. Keep its triangle and
  // margin exactly, even though the surface reader now reports loam.
  const old = hasFireDeposit(data) ? undefined : terrainTriangle(data)
  const crack = { distance: 0, heat: 0 }
  return (x:number, z:number, y = sampler.heightAt(x,z)) => {
    if (!(y > liquid(x,z) + clearance)) return false
    if (old) {
      const { slope, basalt } = old(x,z)
      return volcanicSoilShare(y,1-slope,basalt,zone(x,z,data.size)) >= .58
    }
    // classifySurface counts an even mix as soil. Bare glass can still be hot.
    if (fireDrawnSoilAt(sampler,x,z,y) >= .5) return false
    if (!data.fireFissures) return true
    fissureAt(data.fireFissures,x,z,crack)
    return !crack.heat || crack.distance > fissureHalfWidth(crack.heat)
  }
}

interface Point { x: number; z: number }
export interface GlassBank extends Point {
  hx: number
  hz: number
  warmth: number
  /** Distance along the bank normal to liquid, absent at a dry vent. */
  shore?: number
  phase: number
}

/** +X faces the heat. Three four-metre wings can open abreast on the cool side. */
export const ROOSTS = [0, -4.25, 4.25]
export function onBank(bank: GlassBank, along: number, across: number) {
  return { x: bank.x + bank.hx*along - bank.hz*across, z: bank.z + bank.hz*along + bank.hx*across }
}

export function perchOf(bank: GlassBank, i: number) {
  return onBank(bank, i ? -1.9 : -1.25, ROOSTS[i])
}

/** The ash words, their walking lanes and the whole choir court all use these clearings.
 * Use the original surveyed lava level, including on a late join after a host raised it. */
export function* glassBankSteps(ctx: Omit<WorldFaunaContext,'game'>, herd?: CreaturePlan): Generator<SliceStep, GlassBank | undefined> {
  const { data, sampler, arrival } = ctx
  const { size, seed, lava, settings } = data
  // The singer's home is where the world was made with it, housed or not (chimeSite.ts): put away for a player's piece, it does not send
  // the birds to another bank, where whoever comes after the piece is gone would not find them (#542).
  const words = data.made ?? data
  // Usually cached by the terrain. A standalone cast must not drain the court survey here.
  yield* chimeSearchSteps(words)
  const singer = singerPlace(words)
  yield
  const {liquid, molten} = fireBaseGround(sampler)
  const footing = birdFooting(sampler,liquid,.4,glassZone)
  yield
  const keep = [...plateClearings(words), ...singerClearings(words)]
  if (herd) {
    const [a,b] = herd.groups[0].stops
    keep.push({ x:(a.x+b.x)/2, z:(a.z+b.z)/2, radius:5+length2D(a.x-b.x,a.z-b.z)/2 })
  }
  yield
  const plants = new SceneryOccupancy(size)
  if (ctx.plants) for (let i=0;i<ctx.plants.length;i++) {
    const p = ctx.plants[i]
    if (p.reach>0) plants.register({x:p.x,z:p.z,radius:p.reach,clearance:0,category:'plant'})
    if (i%32===31) yield
  }
  yield
  const bare = ctx.bare ?? ctx.clear
  const normal = { x:0, y:1, z:0 }
  const distance = (a: Point, b: Point) => surveyDistance(a.x,a.z,b.x,b.z,size)
  const zone = (x: number, z: number) => obsidianCountry(settings.look,x,z,size,glassZone)
  const dryGlass = (x: number, z: number) => {
    const obsidianZone = zone(x,z)
    if (obsidianZone <= .55) return false
    const height = sampler.heightAndNormalAt(x,z,normal)
    return normal.y >= .965 && sampleGrid(data,data.roadDist,x,z) > 6 && footing(x,z,height)
  }
  function* acceptable(bank: GlassBank): Generator<SliceStep,boolean> {
    const {x,z} = bank
    if (Math.max(Math.abs(x),Math.abs(z)) > size/2-20 || !dryGlass(x,z) ||
        zone(x,z)<=INSIDE) return false
    yield
    if (arrival && !arrival.open(x,z,7)) return false
    if (keep.some(d => distance(bank,d) < d.radius+8) || data.layout.spawns.some(p => distance(bank,p)<34)) return false
    if (bare?.(x,z,6) === false || plants.overlaps(x,z,6)) return false
    for (const i of ROOSTS.keys()) {
      yield
      const at = perchOf(bank,i)
      if (!dryGlass(at.x,at.z) || bare?.(at.x,at.z,2.1) === false || plants.overlaps(at.x,at.z,2.1)) return false
      // A fine crack can cross the toes without reaching the perch centre.
      if (hasFireDeposit(data)) for (const side of [-.13,.13]) {
        if (!dryGlass(at.x-side*bank.hz,at.z+side*bank.hx)) return false
      }
    }
    // Walks, landings and the little sideways hops all end on dry glass.
    for (let s=-3; s<=3; s++) {
      yield
      for (let f=-1.5; f<=5.5; f++) {
        const p = onBank(bank,f,s)
        if (!dryGlass(p.x,p.z)) return false
      }
    }
    return true
  }
  function* withShore(bank: GlassBank, limit: number, vent=false): Generator<SliceStep,GlassBank | undefined> {
    // A radius is only a hint. Keep looking when a spoke has no waterline.
    for (let d=5; d<=limit; d+=.5) {
      if (d%4===1) yield
      const {x,z} = onBank(bank,d,0)
      if (sampler.heightAt(x,z)<=molten(x,z)) {
        bank.shore = d
        bank.warmth = Math.min(1,14/d)
        return bank
      }
    }
    return vent ? bank : undefined
  }
  // Start on glass and look out to sea. A spoke coming inland from the first
  // cove can miss an open shelf beside it, especially on a concave coast.
  if (singer) {
    let best: GlassBank | undefined, nearest = Infinity
    const directions = Array.from({length:12},(_,i) => {
      const {c,s} = RIM[i*2]
      const x=Math.floor(c*1024+.5), z=Math.floor(s*1024+.5)
      const length=Math.sqrt(x*x+z*z)
      return {hx:x/length,hz:z/length}
    })
    // A folded coast can leave only one terrain cell wide enough for the
    // three perches. Search whole cells inside the song's 190 m reach.
    const step = data.fireRegions ? 4 : 8
    const radius = data.fireRegions ? Math.floor(190 / step) : 22
    for (let row=-radius; row<=radius; row++) {
      yield
      for (let col=-radius; col<=radius; col++) {
        if (col%4===0) yield
        if (row*row+col*col>radius*radius) continue
        const x = singer.x+col*step, z = singer.z+row*step
        const bank = { x,z,hx:1,hz:0,warmth:.1,phase:(seed>>>0)%43 }
        if (!(yield* acceptable(bank))) continue
        for (const {hx,hz} of directions) {
          for (let d=8; d<Math.min(nearest,116); d+=4) {
            if (d%32===8) yield
            const px=x+hx*d, pz=z+hz*d
            if (sampler.heightAt(px,pz)>molten(px,pz)) continue
            const facing = {...bank,hx,hz,warmth:Math.min(1,14/d)}
            if (yield* acceptable(facing)) {
              best = facing
              nearest = d
              if (d<=16) return yield* withShore(best,d)
            }
            break
          }
        }
      }
    }
    if (best) return yield* withShore(best,nearest)
  }
  // Most worlds already have a bank near the singer. Only index the rivers
  // on a miss, and measure each source once instead of twice per comparison.
  yield
  const near = singer ?? arrival
  const sources: {x:number;z:number;r:number;distance:number}[] = []
  function add(p: Point,r:number) {
    sources.push({x:p.x,z:p.z,r,distance:near ? distance(p,near) : 0})
  }
  for (const p of lava.pools) if (p.liquid !== 'water') add(p,p.radius)
  if (lava.lake && lava.lake.liquid !== 'water') add(lava.lake,lava.lake.radius)
  for (const river of lava.rivers) {
    if (river.liquid === 'water') continue
    for (let n=1;n<river.points.length;n+=3) {
      add(river.points[n],river.width/2)
      if (sources.length%64===0) yield
    }
  }
  yield
  if (near) sources.sort((a,b)=>a.distance-b.distance)
  yield
  // A dry vent is a second choice only on a world with no suitable river or pool bank.
  const firstVent = sources.length
  for (const vent of data.vents) add(vent,0)
  for (let i=0;i<sources.length;i++) {
    const source = sources[i]
    for (const gap of [8, 12, 18, 26, 36]) {
      yield
      if (zone(source.x,source.z) < .1 && gap+source.r < 10) continue
      for (let n=0; n<16; n++) {
        if (n%4===0) yield
        const {c:hx,s:hz} = COMPASS[(seed+n*7)&15]
        const bank = { x:source.x-(source.r+gap)*hx, z:source.z-(source.r+gap)*hz, hx,hz,
          warmth:8/gap, phase:(seed>>>0)%43 }
        if (!(yield* acceptable(bank))) continue
        const place = yield* withShore(bank,gap+10,i>=firstVent)
        if (place) return place
      }
    }
  }
}
