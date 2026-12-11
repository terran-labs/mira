import { frontOpen, rearOpen, roofCrown, sampleArch, stockSpec, type OmegaShapeSpec } from './stockShell'

/** Dimensions from the Blender BuildSpec. Tracks use the off-road chassis and
 * carry their separate pod, while Leviathan's two rear axles share one arch. */
export function omegaVariantSpec(build: 1 | 2 | 3): OmegaShapeSpec {
  const tandem = build === 3
  const stretch = tandem ? 1.3 : 0
  const rear = stockSpec.rear - stretch
  const axles = tandem ? [1.6, -1.694, -2.784] : [1.6, -1.694]
  const hubX = tandem ? 0.95 : 1.07
  const wheelRadius = 0.47 * (tandem ? 1.08 : 1.45)
  const wheelHalfWidth = tandem ? 0.2 : 0.25
  const restHub = -0.48 - (tandem ? 0.04 : 0.18)
  const archTravel = tandem ? 0 : 0.1
  const arches = [frontOpen, rearOpen].map((profile, index) =>
    profile
      .map(([dy, z]): [number, number] => {
        const axle = index === 0 ? axles[0] : dy < 0 ? axles[axles.length - 1] : axles[1]
        const longitudinal = Math.fround(dy),
          vertical = Math.fround(z - restHub)
        const distance = Math.hypot(longitudinal, vertical)
        const extent = wheelRadius + 0.032 + archTravel * Math.max(0, vertical / distance)
        const scale = Math.max(1, extent / distance)
        return [axle + Math.fround(longitudinal * scale), restHub + Math.fround(vertical * scale)]
      })
      .filter(([y]) => y > rear + 0.19 && y < 2.38)
      .sort((a, b) => a[0] - b[0])
  )
  const rearYaw = (31 * Math.PI) / 180
  return {
    build,
    stretch,
    rear,
    axles,
    hubX,
    restHub,
    wheelRadius,
    wheelHalfWidth,
    arches,
    // Stretch only the rear quarter. The hood keeps its stock plan profile.
    xPlan: (y) => stockSpec.xPlan(y < 0 ? Math.min(0, y + stretch) : y),
    archHeight: (y) => sampleArch(arches[y > 0 ? 0 : 1], y),
    crown: (y) => roofCrown(y, stretch),
    // The exported fixed deck carries split normals around its lip. Tilt the
    // upper perimeter toward the authored reflection, keeping the crown smooth.
    shadeRoof(normal, row, column, rows, columns) {
      const right = columns / 2 - 1
      if (column > right || normal.z < 0.65) return
      if (row === 0) {
        normal.x += tandem ? -0.5 : 0.39
        normal.y -= 0.49
      } else if (row === rows - 1) {
        normal.y += 0.48
      } else if (column === 0) {
        normal.y -= 0.7
      } else if (column === right) {
        normal.x -= 0.47
        normal.y += 0.47
      } else return
      normal.normalize()
    },
    wellDepth: (front) =>
      hubX -
      (front
        ? Math.hypot(wheelRadius, wheelHalfWidth)
        : wheelHalfWidth * Math.cos(rearYaw) + wheelRadius * Math.sin(rearYaw)) -
      0.03
  }
}
