import { wrapCoord, wrapDelta } from '../../../shared/wrap'
import { PAD_X, PAD_Y, PAD_Z } from './shuttle'
import { crossingPoint, flightAt, liftWeight, type FlightSite, type SitePoint } from './schedule'
import type { HeightSampler } from '../terrain/sampler'
import { towerFoot } from '../architecture/riftColony/roads'
import { skyHeight } from '../riftTraffic/skyline'

/** All positions are world coordinates in the town's continuous map image.
 * PortSite converts the mounts to local coordinates for the flight schedule. */
export interface Launch {
  /** Exit bearing in 1/256 turns from the first full circle. */
  turns: number
  height: number
  forward: Pick<SitePoint,'x'|'z'>
  origin: SitePoint
  end: SitePoint
  parking: SitePoint
  mounts: readonly [SitePoint,SitePoint]
}

export interface HlsSite {
  /** Local coordinates relative to port origin (grounded concrete cargo apron). */
  x: number
  y: number
  z: number
  /** Local yaw around +Y; 0 faces +Z toward the central plaza. */
  yaw: number
  /** Concrete cargo apron flat deck radius (m). */
  apronRadius: number
  /** Lowest surrounding terrain height relative to HLS apron datum (m, <= 0). */
  skirtBottom: number
}

export interface PropellantFarmSite {
  /** Local coordinates relative to port origin. */
  x: number
  y: number
  z: number
  /** Tank farm cryogenic product role. */
  kind: 'lox' | 'ch4'
  /** Lowest terrain height under the concrete plinth relative to origin.y (m, <= 0). */
  skirtBottom: number
}

export interface PortSite extends FlightSite {
  origin: SitePoint
  size: number
  yaw: number
  axis: {x:number;z:number}
  /** True when seated on solid Martian bedrock with concrete blast aprons and skirts. */
  grounded?: boolean
  /** Flat concrete blast apron radius (m). */
  apronRadius?: number
  /** Buried perimeter skirt bottom relative to origin.y (m, strictly below lowest rim slope). */
  skirtBottom?: number
  /** Adjacent grounded Mars Cargo / HLS Starship berth with exterior flank winch lift. */
  hls?: HlsSite
  /** Cryogenic LOX / CH4 propellant sphere clusters off to the safe flanks. */
  propellantFarms?: readonly PropellantFarmSite[]
}

export const towers = [0, 1] as const
export const BLAST_APRON_RADIUS = 70
export const BLAST_APRON_EDGE = 78
export const HLS_LOCAL_POS = { x: 0, z: -44 } as const
export const HLS_APRON_RADIUS = 20
export const PROPELLANT_FARM_OFFSETS: readonly { x: number; z: number; kind: 'lox' | 'ch4' }[] = [
  { x: -46, z: -42, kind: 'lox' },
  { x: 46, z: -42, kind: 'ch4' },
]

export function canyonCrossing(site: PortSite, ground: HeightSampler) {
  const pad=ground.data.riftStart
  if (!pad) return
  const {size,origin}=site
  const c=site.axis.z, s=site.axis.x
  const local=(x:number,z:number,y=0)=>({x:c*x-s*z,z:s*x+c*z,y})
  const d=280, a=pad.heading+.075
  const x=pad.x-d*Math.sin(a), z=pad.z-d*Math.cos(a)
  const height=skyHeight(ground,a,d,.19)
  if (!Number.isFinite(height)) return
  const gate=local(wrapDelta(origin.x,x,size),wrapDelta(origin.z,z,size),Math.max(site.cruiseY,height-origin.y))
  const landing=canonical(site,site.town)
  const back=local(wrapDelta(x,landing.x,size),wrapDelta(z,landing.z,size))
  const town={x:gate.x+back.x,y:site.town.y,z:gate.z+back.z}
  const tangent=local(165*Math.cos(a),-165*Math.sin(a))
  if (tangent.x*town.x+tangent.z*town.z>0) { tangent.x*=-1; tangent.z*=-1 }
  site.crossing={town,gate,tangent}
  // Sample both return routes before preparing the visibility bounds.
  for (const destination of site.pads) {
    const n=Math.ceil((Math.hypot(back.x,back.z)+Math.hypot(gate.x,gate.z)+240)/2)
    for (let i=0;i<=n;i++) {
      const q=canonical(site,{...crossingPoint(site,destination,i/n),y:0})
      gate.y=Math.max(gate.y,ground.heightAt(q.x,q.z)+65-origin.y)
    }
  }
  // Higher and farther out than the shuttle. The nose points downrange
  // at the port, including when the shortest approach crosses a tile edge.
  const reach=350
  const high=skyHeight(ground,pad.heading,reach,.19)-origin.y
  if (Number.isFinite(high)) site.entry=local(
    wrapDelta(origin.x,pad.x-reach*Math.sin(pad.heading),size),
    wrapDelta(origin.z,pad.z-reach*Math.cos(pad.heading),size),
    Math.max(high,gate.y+48))
  let lift=0
  for (const i of towers) {
    const mount=site.mounts[i]
    for (let tick=-359;tick<=-130;tick++) {
      const age=tick/10
      const f=flightAt((i?180:0)+age,i,site)
      const q=canonical(site,{x:mount.x+f.x,y:f.y,z:mount.z+f.z})
      const deficit=ground.heightAt(q.x,q.z)+38-q.y
      if (deficit>0) lift=Math.max(lift,deficit/liftWeight(age))
    }
  }
  site.approachLift=lift
}

/** Local +Z faces the arriving road. The turning loop continues down the
 * middle. Both pads sit outboard so a hopper never parks in traffic. */
export function portSite(origin: SitePoint, yaw: number, size: number, landing: SitePoint,
  cruiseAltitude: number, axis = {x:Math.sin(yaw),z:Math.cos(yaw)}): PortSite {
  const c = axis.z, s = axis.x
  const dx = wrapDelta(origin.x, landing.x, size), dz = wrapDelta(origin.z, landing.z, size)
  const town = { x: c * dx - s * dz, y: landing.y - origin.y, z: s * dx + c * dz }
  const mount = towerFoot
  const pad = (side: number) => ({ x: mount(side).x + side * PAD_X, y: PAD_Y, z: mount(side).z + PAD_Z })
  return {
    origin, yaw, size, town, cruiseY: cruiseAltitude - origin.y,
    axis, mounts: [mount(-1), mount(1)], pads: [pad(-1), pad(1)],
  }
}

export function canonical(site: PortSite, p: SitePoint) {
  const { origin, axis, size } = site
  const c = axis.z, s = axis.x
  return {
    x: wrapCoord(origin.x + c * p.x + s * p.z, size), y: origin.y + p.y,
    z: wrapCoord(origin.z - s * p.x + c * p.z, size),
  }
}

/**
 * Anchor an existing PortSite onto solid Martian bedrock so neither launch mount,
 * blast apron, propellant sphere farm, nor adjacent HLS cargo apron can ever float
 * on any seed or slope. Computes buried skirt depths strictly below the lowest
 * surrounding terrain height.
 */
export function groundPortSite(site: PortSite, ground: Pick<HeightSampler, 'heightAt'>): PortSite {
  const sampleAt = (lx: number, lz: number) => {
    const w = canonical(site, { x: lx, y: 0, z: lz })
    return ground.heightAt(w.x, w.z)
  }
  const prevOriginY = site.origin.y
  const townWorldY = prevOriginY + site.town.y
  const cruiseWorldY = prevOriginY + site.cruiseY

  // Seat datum on solid terrain across centre and both launch mounts so no pad slab floats
  // above the ground or sinks below the mount footprint.
  const centerY = sampleAt(0, 0)
  const mount0Y = sampleAt(site.mounts[0].x, site.mounts[0].z)
  const mount1Y = sampleAt(site.mounts[1].x, site.mounts[1].z)
  const groundedY = Math.max(centerY, mount0Y, mount1Y)

  site.origin = { x: site.origin.x, y: groundedY, z: site.origin.z }
  site.mounts = [
    { x: site.mounts[0].x, y: 0, z: site.mounts[0].z },
    { x: site.mounts[1].x, y: 0, z: site.mounts[1].z },
  ]
  site.town = { x: site.town.x, y: townWorldY - groundedY, z: site.town.z }
  site.cruiseY = Math.max(cruiseWorldY - groundedY, 115)

  // Survey full blast apron rim (out to BLAST_APRON_EDGE) to guarantee foundation skirts
  // extend strictly below the lowest surrounding slope.
  let minApronGround = groundedY
  for (let r = 16; r <= BLAST_APRON_EDGE; r += 12) {
    const steps = 24
    for (let i = 0; i < steps; i++) {
      const a = (i / steps) * Math.PI * 2
      const h = sampleAt(Math.sin(a) * r, Math.cos(a) * r)
      if (h < minApronGround) minApronGround = h
    }
  }
  const skirtBottom = Math.min(-4, minApronGround - groundedY - 3.5)

  // Survey the adjacent HLS cargo apron footprint at (0, -44).
  let minHlsGround = groundedY
  for (let r = 8; r <= HLS_APRON_RADIUS + 4; r += 8) {
    for (let i = 0; i < 16; i++) {
      const a = (i / 16) * Math.PI * 2
      const h = sampleAt(HLS_LOCAL_POS.x + Math.sin(a) * r, HLS_LOCAL_POS.z + Math.cos(a) * r)
      if (h < minHlsGround) minHlsGround = h
    }
  }
  const hlsSkirtBottom = Math.min(skirtBottom, minHlsGround - groundedY - 3.5)

  const propellantFarms: PropellantFarmSite[] = PROPELLANT_FARM_OFFSETS.map(offset => {
    let minFarm = groundedY
    for (let dx = -16; dx <= 16; dx += 8) {
      for (let dz = -14; dz <= 14; dz += 7) {
        const h = sampleAt(offset.x + dx, offset.z + dz)
        if (h < minFarm) minFarm = h
      }
    }
    return {
      x: offset.x,
      y: 0,
      z: offset.z,
      kind: offset.kind,
      skirtBottom: Math.min(skirtBottom, minFarm - groundedY - 3.5),
    }
  })

  site.grounded = true
  site.apronRadius = BLAST_APRON_RADIUS
  site.skirtBottom = skirtBottom
  site.hls = {
    x: HLS_LOCAL_POS.x,
    y: 0,
    z: HLS_LOCAL_POS.z,
    yaw: 0,
    apronRadius: HLS_APRON_RADIUS,
    skirtBottom: hlsSkirtBottom,
  }
  site.propellantFarms = propellantFarms
  return site
}

/** Convenience constructor for a fully grounded Spaceport anchored on Martian bedrock. */
export function groundedPortSite(
  origin: Pick<SitePoint, 'x' | 'z'> & { y?: number },
  yaw: number,
  size: number,
  landing: SitePoint,
  cruiseAltitude: number,
  ground: Pick<HeightSampler, 'heightAt'>,
  axis = { x: Math.sin(yaw), z: Math.cos(yaw) },
): PortSite {
  const initialY = ground.heightAt(origin.x, origin.z)
  const site = portSite({ x: origin.x, y: initialY, z: origin.z }, yaw, size, landing, cruiseAltitude, axis)
  return groundPortSite(site, ground)
}
