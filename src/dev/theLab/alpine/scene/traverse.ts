import { Box3, CatmullRomCurve3, MathUtils, Vector3, type BufferGeometry } from 'three'

export const traverseView = 3
const wheelbase = 2.6
const track = 1.7
const eyeHeight = 1.65
const route = new CatmullRomCurve3([
  new Vector3(54, 0, 3),
  new Vector3(57, 0, -6),
  new Vector3(58, 0, -14),
  new Vector3(56, 0, -22),
  new Vector3(54, 0, -26),
])
const routeLength = route.getLength()
const routeStations = Math.ceil(routeLength / .5) + 1
const wheelOffsets = [[1, -1], [1, 1], [-1, -1], [-1, 1]] as const
const cellSize = 3
const footprint = new Box3().setFromPoints(route.getSpacedPoints(routeStations))
  .expandByScalar(Math.hypot(wheelbase, track) * .5 + cellSize)
export const traverseShelf = {
  minX: footprint.min.x, maxX: footprint.max.x,
  minZ: footprint.min.z, maxZ: footprint.max.z,
}

// Limit the triangle lookup to the survey and its wheel footprint. Read the actual
// index buffer so the Low/High comparison includes each mesh's own diagonals.
function heightSampler(geometry: BufferGeometry) {
  const position = geometry.getAttribute('position')
  const index = geometry.getIndex()
  const buckets = new Map<number, number[]>()
  const firstX = Math.floor(footprint.min.x / cellSize), lastX = Math.floor(footprint.max.x / cellSize)
  const firstZ = Math.floor(footprint.min.z / cellSize), lastZ = Math.floor(footprint.max.z / cellSize)
  const columns = lastX - firstX + 1
  const key = (x: number, z: number) => (z - firstZ) * columns + x - firstX
  const vertex = (offset: number) => index ? index.getX(offset) : offset
  for (let offset = 0; offset < (index?.count ?? position.count); offset += 3) {
    const a = vertex(offset), b = vertex(offset + 1), c = vertex(offset + 2)
    const ax = position.getX(a), bx = position.getX(b), cx = position.getX(c)
    const minX = Math.max(firstX, Math.floor(Math.min(ax, bx, cx) / cellSize))
    const maxX = Math.min(lastX, Math.floor(Math.max(ax, bx, cx) / cellSize))
    if (minX > maxX) continue
    const az = position.getZ(a), bz = position.getZ(b), cz = position.getZ(c)
    const minZ = Math.max(firstZ, Math.floor(Math.min(az, bz, cz) / cellSize))
    const maxZ = Math.min(lastZ, Math.floor(Math.max(az, bz, cz) / cellSize))
    for (let z = minZ; z <= maxZ; z++) for (let x = minX; x <= maxX; x++) {
      const id = key(x, z)
      const bucket = buckets.get(id)
      if (bucket) bucket.push(offset)
      else buckets.set(id, [offset])
    }
  }
  return (x: number, z: number) => {
    const tileX = Math.floor(x / cellSize), tileZ = Math.floor(z / cellSize)
    const bucket = tileX < firstX || tileX > lastX || tileZ < firstZ || tileZ > lastZ
      ? undefined : buckets.get(key(tileX, tileZ))
    for (const offset of bucket ?? []) {
      const a = vertex(offset), b = vertex(offset + 1), c = vertex(offset + 2)
      const ax = position.getX(a), az = position.getZ(a)
      const bx = position.getX(b) - ax, bz = position.getZ(b) - az
      const cx = position.getX(c) - ax, cz = position.getZ(c) - az
      const det = bx * cz - bz * cx
      if (Math.abs(det) < 1e-9) continue
      const u = ((x - ax) * cz - (z - az) * cx) / det
      const v = (bx * (z - az) - bz * (x - ax)) / det
      if (u < -1e-7 || v < -1e-7 || u + v > 1 + 1e-7) continue
      const ay = position.getY(a)
      return ay + u * (position.getY(b) - ay) + v * (position.getY(c) - ay)
    }
    throw new Error('Granite traverse footprint falls outside the terrain mesh')
  }
}

export function makeTraverse(lowGeometry: BufferGeometry, highGeometry: BufferGeometry,
  clearance: (x: number, z: number) => number) {
  const lowHeight = heightSampler(lowGeometry)
  const highHeight = heightSampler(highGeometry)
  const position = new Vector3(), tangent = new Vector3()
  const target = new Vector3()

  function measure(fraction: number) {
    route.getPointAt(fraction, position)
    route.getTangentAt(fraction, tangent)
    const low: number[] = [], high: number[] = []
    let disagreement = 0
    for (const [along, across] of wheelOffsets) {
      const x = position.x + along * wheelbase * .5 * tangent.x - across * track * .5 * tangent.z
      const z = position.z + along * wheelbase * .5 * tangent.z + across * track * .5 * tangent.x
      const a = lowHeight(x, z), b = highHeight(x, z)
      low.push(a)
      high.push(b)
      disagreement = Math.max(disagreement, Math.abs(a - b))
    }
    return { low, high, disagreement }
  }

  const profile: number[] = []
  const rockLift: number[] = []
  for (let station = 0; station < routeStations; station++) {
    const distance = station / (routeStations - 1)
    const { disagreement } = measure(distance)
    profile.push(disagreement)
    rockLift.push(clearance(position.x, position.z))
  }

  const routeDisagreement = Math.max(...profile)
  function sample(fraction: number, low: boolean) {
    const measured = measure(fraction)
    const [frontLeft, frontRight, rearLeft, rearRight] = low ? measured.low : measured.high
    const forwardGrade = (frontLeft + frontRight - rearLeft - rearRight) / (2 * wheelbase)
    const rightGrade = (frontRight + rearRight - frontLeft - rearLeft) / (2 * track)
    const support = (frontLeft + frontRight + rearLeft + rearRight) * .25
    const station = fraction * (routeStations - 1)
    const i = Math.floor(station)
    const obstacleFloor = MathUtils.lerp(rockLift[i], rockLift[Math.min(i + 1, routeStations - 1)], station - i)
    const surface = (low ? lowHeight : highHeight)(position.x, position.z)
    position.y = Math.max(support + eyeHeight, surface + .85, obstacleFloor, clearance(position.x, position.z))
    // Look past the local shelf toward the valley while keeping the lake on the left.
    target.set(MathUtils.lerp(38, 17, fraction), MathUtils.lerp(26, 21, fraction), MathUtils.lerp(-41, -103, fraction))
    return {
      position,
      target,
      stats: {
        traverseDistanceM: fraction * routeLength,
        traverseLengthM: routeLength,
        traverseSlopeDeg: MathUtils.radToDeg(Math.atan(Math.hypot(forwardGrade, rightGrade))),
        traversePitchDeg: MathUtils.radToDeg(Math.atan(forwardGrade)),
        traverseRollDeg: MathUtils.radToDeg(Math.atan(rightGrade)),
        traverseWheelDeltaM: measured.disagreement,
        traverseRouteWheelDeltaM: routeDisagreement,
        traverseRouteSamples: routeStations,
      },
    }
  }
  return { sample, profile: Object.freeze(profile) }
}
