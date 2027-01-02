/** Swimmers (#1065). Generate a closed surface, including the fins, in the animal's
 * rest frame. Only a few frames along the spine change in play. Three blends them
 * in the ordinary skinning shader, for the shadow as well as the coloured draw. */
import * as THREE from 'three/webgpu'
import { drain, type SliceStep } from '../../../core/sliced'
import { joint, smooth, type Coat, type Paint } from '../worldFauna/sculpt'
import { grip, restOf, type Shares } from '../worldFauna/skin'

/** Tail to nose, in metres. The two ends are capped. */
type Section = [x: number, y: number, height: number, width: number]
type Blade = [x: number, y: number, z: number, halfChord: number, thickness: number]

export interface Fin {
  /** Indices of the first and last section of the opening. Angle runs from +Y toward +Z. */
  from: number
  to: number
  angle: number
  sections: Blade[]
  spread?: number
  /** Extra samples round a broad shoulder on the nearest skin. */
  nearRadius?: number
  paint: Paint
  arm?: THREE.Group
  tip?: THREE.Group
}

export interface Swimmer {
  root: THREE.Group
  /** From the head back to the hinge of the flukes. */
  shoulder: number
  spine: THREE.Group[]
  stations: number[]
}

/** Bones point along +X. Giving the parent an angle carries the next centre at
 * fixed distance, even at full stroke. Two short links ahead of the shoulder
 * let an animal look around without swinging its whole chest. */
export function swimSpine(root: THREE.Group, stations: number[], shoulder: number): Swimmer {
  const spine: THREE.Group[] = []
  spine[shoulder] = joint(root, 'chest', stations[shoulder])
  for (let i = shoulder - 1; i >= 0; i--)
    spine[i] = joint(spine[i + 1], i ? 'neck' + i : 'head', stations[i] - stations[i + 1])
  for (let i = shoulder + 1; i < stations.length; i++)
    spine[i] = joint(spine[i - 1], 'stock' + i, stations[i] - stations[i - 1])
  return { root, spine, stations, shoulder }
}

export function swimArm(chest: THREE.Group, x: number, y: number, z: number, dx: number, dy: number, dz: number) {
  const arm = joint(chest, 'fin', x, y, z)
  return { arm, tip: joint(arm, 'blade', dx, dy, dz) }
}

/** Phase never multiplies room time by a changing speed. That would turn a
 * tiny acceleration into many extra beats late in a session. */
export function strokePhase(t: number, beat: number, offset: number): number {
  const cycles = beat * t + offset
  return 2 * Math.PI * (cycles - Math.floor(cycles))
}

/** The wave is an angle along the centreline. Pass the difference to each
 * successive link so the stock bends progressively without winding up. */
export function swimWave(body: Swimmer, phase: number, effort: number, bank: number, glance: number, lift: number, arch: number) {
  const { spine, stations, shoulder } = body
  const chest = .052 * effort * Math.sin(phase)
  spine[shoulder].rotation.set(0, 0, chest)
  for (let i = shoulder - 1; i >= 0; i--) {
    spine[i].rotation.set(0, (glance - .21 * bank) / shoulder, (lift - .83 * chest) / shoulder)
  }
  let pitch = chest, yaw = 0
  for (let i = shoulder + 1; i < spine.length; i++) {
    const s = (stations[shoulder] - stations[i]) / (stations[shoulder] - stations[stations.length - 1])
    // The flukes feather against the stroke as the stock reverses.
    const fin = smooth(s, .81, 1)
    const angle = effort * (.052 + .49 * s * s) * Math.sin(phase - 3.4 * s - 1.35 * fin) + arch * s
    const turn = bank * s * .48
    spine[i].rotation.set(0, turn - yaw, angle - pitch)
    pitch = angle
    yaw = turn
  }
}

// A cubic B-spline partition. Endpoints collect the shares beyond the chain.
// The same curve serves every resolution, including the base of a fin.
function along(body: Swimmer, x: number, amount: number, shares: Shares) {
  const { spine, stations } = body
  const end = stations.length - 1
  // Carry the skull and the trailing edge rigidly past the last joint.
  // A short fade avoids pulling the eye or tusk out of the skin.
  if (x >= stations[0]) {
    const neck = (1 - smooth(x,stations[0],stations[0]+.06))/6
    shares.set(spine[0],amount*(1-neck))
    if (neck) shares.set(spine[1],amount*neck)
    return
  }
  let i = 0
  while (i < end - 1 && stations[i + 1] > x) i++
  const u = THREE.MathUtils.clamp((stations[i] - x) / (stations[i] - stations[i + 1]), 0, 1)
  const a = (1-u)**3 / 6, d = u**3 / 6
  const weights = [a, 2/3 - u*u + 3*d, 2/3 - (1-u)**2 + 3*a, d]
  for (let k = 0; k < 4; k++) {
    const bone = spine[Math.min(end, Math.max(0, i + k - 1))]
    if (weights[k] > 0) shares.set(bone, (shares.get(bone) ?? 0) + amount * weights[k])
  }
}

/** Smooth between landmarks, using a monotone tangent so the narrow beak
 * and the trailing edges never overshoot through the opposite surface. */
function section(rows: number[][], at: number) {
  const i = Math.min(rows.length - 2, Math.floor(at)), t = at - i
  const tangent = (a: number, b: number) => a*b <= 0 ? 0 : 2*a*b/(a+b)
  return rows[i].map((a, k) => {
    const b = rows[i+1][k], d = b-a
    const m = i ? tangent(a - rows[i-1][k], d) : d
    const n = i+2 < rows.length ? tangent(d, rows[i+2][k] - b) : d
    return a + t*t*(3-2*t)*d + t*(1-t)*((1-t)*m - t*n)
  })
}

type Detail = [around: number, steps: number, spans: number]
interface Flex {
  bone: THREE.Group
  weight: (x: number, y: number, z: number) => number
}
interface SwimOptions {
  /** Broad coat tones when the patterned skin is out of range. */
  farPaint?: Paint
  /** Local coordinates for detail on the near skin. */
  nearUV?: (x: number, y: number, z: number) => [number, number]
  /** Keep these coordinates where the largest markings still span several pixels. */
  middleUV?: boolean
  /** Tilt cross sections to follow a curved centreline, e.g. the grazer's lower lip. */
  pitch?: (x: number, y: number) => number
  flank?: (x: number) => number
  /** Redistribute samples around a section, e.g. to follow a jaw at every distance. */
  latitude?: (angle: number, around: number, x: number, y: number, height: number) => number
  /** Sculpt the shared vertices themselves so relief stays attached during a bend. */
  contour?: (p: THREE.Vector3, top: number, side: number, level: number) => void
  detail?: [Detail, Detail, Detail]
  /** Local movement within the continuous surface, such as a beluga's melon. */
  flex?: Flex | Flex[]
  /** Spend fewer rings between landmarks. Always keep the poles and every fin root. */
  keepRow?: (level: number, row: number, steps: number) => boolean
}

export function swimBody(ctx: Coat, body: Swimmer, profile: Section[], paint: Paint, fins: Fin[], options: SwimOptions = {}) {
  return drain(swimBodySteps(ctx, body, profile, paint, fins, options))
}

/** Keep vertex order and bone weights identical on a pieced or immediate build. */
export function* swimBodySteps(ctx: Coat, body: Swimmer, profile: Section[], paint: Paint, fins: Fin[], options: SwimOptions = {}) {
  const { flank } = options
  const detail: Detail[] = options.detail ?? [ctx.mobile ? [24,2,8] : [32,3,11], [20,1,7], [12,1,4]]
  const { root } = body
  const bones = [...body.spine]
  const flex = !options.flex ? [] : Array.isArray(options.flex) ? options.flex : [options.flex]
  for (const part of flex) bones.push(part.bone)
  for (const fin of fins) if (fin.arm && fin.tip) bones.push(fin.arm, fin.tip)
  function* build(around: number, steps: number, spans: number, level: number): Generator<SliceStep, THREE.BufferGeometry> {
    const coat = level === 2 && options.farPaint ? options.farPaint : paint
    const positions: number[] = [], colors: number[] = [], slots: number[] = [], weights: number[] = [], indices: number[] = []
    const shares: Shares = new Map(), p = new THREE.Vector3()
    function point(x: number, y: number, z: number, shade: THREE.Color, fin?: Fin, reach = 0) {
      const id = positions.length / 3
      positions.push(x,y,z)
      colors.push(shade.r,shade.g,shade.b)
      shares.clear()
      if (fin?.arm && fin.tip) {
        const wing = smooth(reach, 0, .38), tip = smooth(reach, .25, .88)
        if (wing < 1) along(body, x, 1 - wing, shares)
        shares.set(fin.arm, wing * (1 - tip))
        shares.set(fin.tip, wing * tip)
      } else if (flex.length && !fin) {
        let left = 1
        for (const part of flex) {
          const weight = Math.min(left, part.weight(x,y,z))
          if (weight > 0) { shares.set(part.bone, weight); left -= weight }
        }
        if (left > 0) along(body,x,left,shares)
      } else along(body, x, 1, shares)
      grip(shares, bones, slots, weights)
      return id
    }

    const count = (profile.length - 1) * steps
    const rows = Array.from({ length: count + 1 }, (_, i) => section(profile, i / steps))
    const ids = new Int32Array(rows.length * around).fill(-1)
    const wrap = (j: number) => (j + around) % around
    function vertex(i: number, j: number) {
      j = wrap(j)
      const k = i * around + j
      if (ids[k] >= 0) return ids[k]
      let [x, y, h, w] = rows[i]
      let angle = 2*Math.PI*j/around
      if (flank && x > .3) {
        // Bend a row of samples along the eye streak. Otherwise it jumps a
        // whole row as the colour crosses a coarse section of the face.
        const centre = Math.round(.31*around) * 2*Math.PI/around
        const side = angle > Math.PI ? -1 : 1
        const theta = side > 0 ? angle : 2*Math.PI-angle
        const target = THREE.MathUtils.lerp(centre, Math.acos(flank(x)), smooth(x,.3,.475))
        angle = side * (theta < centre ? theta*target/centre :
          target + (theta-centre)*(Math.PI-target)/(Math.PI-centre))
      }
      if (options.latitude) angle = options.latitude(angle, around, x, y, h)
      // Round the boundary of the opening into an ellipse on the surface,
      // retaining the same indices as its neighbours on the trunk.
      for (const h0 of holes) {
        const { low, high, start, end, fin } = h0
        const offset = wrap(j-low)
        if (i < start || i > end || offset > high-low) continue
        const a = (i-start)/(end-start)*2-1, b = offset/(high-low)*2-1
        const along = a*Math.sqrt(1-b*b*.5)
        const station = fin.from + (fin.to-fin.from)*(.5+.5*along)
        ;[x,y,h,w] = section(profile,station)
        const spread = fin.spread ?? (fin.arm ? .2 : fin.angle === 0 ? .27 : .43)
        angle = fin.angle + b*Math.sqrt(1-a*a*.5)*spread
      }
      const top = Math.cos(angle), side = Math.sin(angle)
      const pitch = options.pitch?.(x,y) ?? 0
      p.set(x - Math.sin(pitch)*h*top,y + Math.cos(pitch)*h*top,w*side)
      options.contour?.(p, top, side, level)
      return ids[k] = point(p.x,p.y,p.z,coat(p,top,side,i/count))
    }
    const holes = fins.map(fin => {
      const centre = Math.round(fin.angle * around / (2*Math.PI))
      const radius = level === 0 && fin.nearRadius ? fin.nearRadius : around >= 28 ? 2 : 1
      return { fin, low: centre-radius, high: centre+radius, start: fin.from*steps, end: fin.to*steps }
    })
    const quad = (a: number,b: number,c: number,d: number) => indices.push(a,b,c, a,c,d)
    let previous = 0
    for (let i = 0; i < count; i++) {
      if (i % 4 === 0) yield
      if (options.keepRow && i+1 < count && !options.keepRow(level,i+1,steps)
        && !holes.some(h => i+1 >= h.start && i+1 <= h.end)) continue
      for (let j = 0; j < around; j++) {
        if (holes.some(h => i >= h.start && i < h.end && wrap(j - h.low) < h.high - h.low)) continue
        quad(vertex(previous,j),vertex(previous,j+1),vertex(i+1,j+1),vertex(i+1,j))
      }
      previous = i+1
    }
    for (const i of [0,count]) {
      const [x,y] = rows[i], pole = point(x,y,0,coat(p.set(x,y,0),0,0,i/count))
      for (let j = 0; j < around; j++)
        indices.push(pole,vertex(i,j),vertex(i,j+(i ? 1 : -1)))
    }

    // Walk each opening in the winding of the removed faces. Extruding this
    // exact rim leaves no buried cap, duplicate seam or gap when a blade turns.
    for (const { fin, low, high, start, end } of holes) {
      yield
      let last: number[] = []
      for (let j = low; j < high; j++) last.push(vertex(start,j))
      for (let i = start; i < end; i++) last.push(vertex(i,high))
      for (let j = high; j > low; j--) last.push(vertex(end,j))
      for (let i = end; i > start; i--) last.push(vertex(i,low))
      const rim = last, n = rim.length
      const dy = -Math.sin(fin.angle), dz = Math.cos(fin.angle)
      for (let row = 1; row < spans; row++) {
        const t = row / spans
        const [x,y,z,chord,thickness] = section(fin.sections, t*(fin.sections.length-1))
        const ring: number[] = []
        for (let k = 0; k < n; k++) {
          const a = 2*Math.PI*(k - (high-low)*.5)/n
          const forward = -Math.cos(a), across = Math.sin(a)
          // Full leading edge, hollowing toward the trailing edge.
          const depth = thickness * across * (1 + .42*forward)
          p.set(x + chord*forward, y + dy*depth, z + dz*depth)
          const blend = 1 - smooth(t,0,.28)
          if (blend) {
            const b = rim[k]*3
            p.x += (positions[b]-p.x)*blend
            p.y += (positions[b+1]-p.y)*blend
            p.z += (positions[b+2]-p.z)*blend
          }
          const shade = fin.paint(p,dy*across,forward,t)
          shade.lerp(new THREE.Color().fromArray(colors,3*rim[k]),1-smooth(t,0,.37))
          ring.push(point(p.x,p.y,p.z,shade,fin,t))
        }
        for (let k = 0; k < n; k++) {
          const next = (k+1)%n
          quad(last[k],last[next],ring[next],ring[k])
        }
        last = ring
      }
      const [x,y,z] = fin.sections[fin.sections.length-1]
      const tip = point(x,y,z,fin.paint(p.set(x,y,z),0,0,1),fin,1)
      for (let k = 0; k < n; k++) indices.push(last[k],last[(k+1)%n],tip)
    }
    yield
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute(positions,3))
    g.setAttribute('color', new THREE.Float32BufferAttribute(colors,3))
    const uv = new THREE.BufferAttribute(new Float32Array(positions.length/3*2),2)
    if (options.nearUV && (level === 0 || (level === 1 && options.middleUV))) {
      for (let i=0;i<uv.count;i++) uv.setXY(i,...options.nearUV(positions[i*3],positions[i*3+1],positions[i*3+2]))
    }
    g.setAttribute('uv',uv)
    g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(slots,4))
    g.setAttribute('skinWeight', new THREE.Float32BufferAttribute(weights,4))
    g.setIndex(indices)
    yield
    g.computeVertexNormals()
    return g
  }
  if (!ctx.batch) throw new Error('A swimming skin needs a fauna batch')
  const levels: THREE.BufferGeometry[] = []
  if (!ctx.batch.worn) for (const [level, [around, steps, spans]] of detail.entries()) {
    levels.push(yield* build(around, steps, spans, level))
  }
  ctx.batch.add(root, false, levels, { root, frame: new THREE.Matrix4(), bones, rests: bones.map(b => restOf(b,root)) })
  return root
}
