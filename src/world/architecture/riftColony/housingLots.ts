import type { Ground } from './roads'

type Lot = { x: number; z: number; w: number; d: number; angle: number }

// Test both pairs of local axes. Round districts have long rows turned at
// different angles, so axis-aligned footprints would lose whole streets.
function overlaps(a: Lot, b: Lot) {
  const dx = b.x-a.x, dz = b.z-a.z
  const c = Math.abs(Math.cos(a.angle-b.angle))
  const s = Math.abs(Math.sin(a.angle-b.angle))
  function separates(p: Lot, q: Lot) {
    const u = Math.cos(p.angle), v = Math.sin(p.angle)
    return 2*Math.abs(dx*u-dz*v)>p.w+c*q.w+s*q.d ||
      2*Math.abs(dx*v+dz*u)>p.d+s*q.w+c*q.d
  }
  return !separates(a,b) && !separates(b,a)
}

export function housingLots() {
  const occupied: Lot[] = []
  function reserve(x: number, z: number, w: number, d: number, angle: number) {
    occupied.push({x,z,w,d,angle})
  }
  function infill(ground: Ground, innerRadius: number, build: (lot: Lot, floors: number) => void) {
    const w = 9, d = 10
    // The frontage on the public site sits between the existing approach and
    // two cross streets. Do not take the vehicle turning lanes for houses.
    for (let r=99; r>=innerRadius; r-=14) {
      const count = Math.floor(2*Math.PI*r/11.6)
      for (let i=0;i<count;i++) {
        const angle = 2*Math.PI*(i+0.5)/count
        const s = Math.sin(angle), c = Math.cos(angle)
        const x = r*s, z = r*c
        if (Math.abs(x)<21 || Math.abs(z)<20) continue
        const lot = { x,z,w,d,angle }
        if (!open(x,z,w,d,angle)) continue
        let low = Infinity, high = -Infinity
        for (const u of [-w/2,w/2]) for (const v of [-d/2,d/2]) {
          const y = ground(x+u*c+v*s,z+v*c-u*s)
          low = Math.min(low,y)
          high = Math.max(high,y)
        }
        if (high-low>4 || high>12 || low < -20) continue
        const floors = 2+(i%3)+Math.floor((99-r)/14)
        build(lot,floors)
      }
    }
  }
  function open(x: number, z: number, w: number, d: number, angle: number) {
    return !occupied.some(other => overlaps({x,z,w,d,angle},other))
  }
  return { reserve, infill, open }
}
