// Rest-space stations are [x, y, height radius, width radius]. Even
// stations survive the far reduction. Both sides of a moving joint share
// the full ring, then tuck two smaller rings under the neighbouring part.
export function section(profile: number[][], first: number, last: number, x: number, y = 0) {
  const start = Math.max(0,first-2)
  return profile.slice(start,last+3).map(([px,py,h,w],i) => {
    const station = start+i
    if (station >= first && station <= last) return [px-x,py-y,0,h,w]
    const edge = station < first ? first : last
    const depth = Math.abs(station-edge)
    const [cx,cy,r,b] = profile[edge]
    const t = Math.min(1, .38*depth*r/Math.abs(px-cx))
    const gain = depth === 1 ? .982 : .69
    return [cx-x+(px-cx)*t,cy-y+(py-cy)*t,0,(r+(h-r)*t)*gain,(b+(w-b)*t)*gain]
  })
}
