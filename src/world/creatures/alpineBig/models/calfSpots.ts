import * as THREE from 'three/webgpu'
import { sides, smooth } from '../../worldFauna/sculpt'
import { growFrom } from '../../worldFauna/skin'

// Like the mule deer fawn, each spot has a cream centre surrounded by its own
// rim of ordinary fur. A whole row can land on one triangle of the middle coat,
// so put the centres in the skin at the same coordinates on both meshes.
export function calfSpots(random: () => number, cream: THREE.Color) {
  const marks: { x: number; y: number; side: number; radius: number; strength: number; rise: number }[] = []
  for (const side of sides) {
    // Below the ribs the coat splits into the leg sockets. Leave room
    // for the whole rim on the flank, even on its broadest triangles.
    for (const [row, count] of [9, 7, 4].entries()) {
      for (let i = 0; i < count; i++) {
        const t = (i + (random() - .5) * .32) / (count - 1)
        const x = row === 2 ? -.184 + .35 * t : -.54 + row * .064 + (.86 - row * .132) * t
        const y = row === 2 ? 1.108 + .048 * (random() - .5)
          : 1.348 + .056 * smooth(x, -.08, .32) - .106 * row + (random() - .5) * .042
        const fade = smooth(x, -.62, -.36) * (1 - smooth(x, .14, .4))
        const radius = (.033 + .011 * random()) * (.78 + .22 * fade)
        marks.push({ x, y, side, radius, strength: .52 + .48 * fade, rise: row ? .94 : .76 })
      }
    }
  }
  return function* paint(surface: THREE.BufferGeometry, level: number) {
    const attrs = surface.attributes as Record<string, THREE.BufferAttribute>
    const original = attrs.position.count, rim = 7
    const faces = Array.from(surface.index!.array)
    if (level !== 2) {
      const count = original + marks.length * (1 + rim)
      for (const [name, attr] of Object.entries(attrs)) {
        const array = name === 'skinIndex' ? new Uint16Array(count * 4) : new Float32Array(count * attr.itemSize)
        array.set(attr.array)
        surface.setAttribute(name, new THREE.BufferAttribute(array, attr.itemSize))
      }
    }
    const { position, normal, color, uv, skinIndex, skinWeight } = attrs
    const X = (i: number) => position.getX(i), Y = (i: number) => position.getY(i)
    const tint = (i: number, f: number) => color.setXYZ(i,
      color.getX(i) * (1-f) + cream.r * f, color.getY(i) * (1-f) + cream.g * f, color.getZ(i) * (1-f) + cream.b * f)
    let next = original
    for (const side of sides) {
      const spots = marks.filter(m => m.side === side)
      const flank = (i: number) => side * position.getZ(i) >= -1e-6 && X(i) > -.81 && X(i) < .58 && Y(i) > .84 && Y(i) < 1.64
      if (level === 2) {
        // Leave a little warmth where the rows merge at a distance.
        for (let i = 0; i < original; i++) if (flank(i)) {
          let weight = 0
          for (const m of spots) weight = Math.max(weight, m.strength * (1 - smooth(Math.hypot(X(i)-m.x,Y(i)-m.y), .015, .17)))
          tint(i, weight * .115)
        }
        continue
      }
      // Work in side view. Keep the boundary of the flank fixed, including
      // the openings for the legs. A directed edge knows the face on its left.
      const patch: number[] = [], across = new Map<number, number>()
      const edge = (i: number, j: number) => i * position.count + j
      const cross = (i: number, j: number, x: number, y: number) =>
        side * ((X(i)-x)*(Y(j)-y) - (Y(i)-y)*(X(j)-x))
      const put = (k: number, i: number, j: number, l: number) => {
        faces[k] = i; faces[k+1] = j; faces[k+2] = l
        across.set(edge(i,j), k); across.set(edge(j,l), k); across.set(edge(l,i), k)
      }
      for (let k = 0; k < faces.length; k += 3) {
        const i = faces[k], j = faces[k+1], l = faces[k+2]
        if (flank(i) && flank(j) && flank(l) && cross(i,j,X(l),Y(l)) > 0) {
          patch.push(k)
          put(k,i,j,l)
        }
      }
      const n = new THREE.Vector3()
      function insert(x: number, y: number) {
        for (const k of patch) {
          const i = faces[k], j = faces[k+1], l = faces[k+2]
          const a = cross(j,l,x,y), b = cross(l,i,x,y), c = cross(i,j,x,y)
          if (a < 0 || b < 0 || c < 0) continue
          const sum = a+b+c, v = next++
          for (const attr of [position,normal,color,uv]) for (let d = 0; d < attr.itemSize; d++)
            attr.setComponent(v,d,(a*attr.getComponent(i,d)+b*attr.getComponent(j,d)+c*attr.getComponent(l,d))/sum)
          n.fromBufferAttribute(normal,v).normalize()
          normal.setXYZ(v,n.x,n.y,n.z)
          growFrom(skinIndex,skinWeight,[i,j,l],[a/sum,b/sum,c/sum],v,1)
          // Flip a shared diagonal if the two opposite angles exceed a half
          // turn. This keeps the nearest rim around the centre, even where
          // the old triangle ran all the way from the ribs to the shoulder.
          function round(face: number, u: number, w: number) {
            const other = across.get(edge(w,u))
            if (other !== undefined) {
              const o = faces[other]+faces[other+1]+faces[other+2]-u-w
              const dot = (p: number) => (X(u)-X(p))*(X(w)-X(p)) + (Y(u)-Y(p))*(Y(w)-Y(p))
              if (o !== v && dot(o)*cross(u,w,X(v),Y(v)) + dot(v)*cross(w,u,X(o),Y(o)) < -1e-12) {
                across.delete(edge(u,w))
                across.delete(edge(w,u))
                put(face,u,o,v)
                put(other,o,w,v)
                round(face,u,o)
                round(other,o,w)
              }
            }
          }
          const end = faces.length
          patch.push(end,end+3)
          put(k,i,j,v)
          put(end,j,l,v)
          put(end+3,l,i,v)
          round(k,i,j)
          round(end,j,l)
          round(end+3,l,i)
          return v
        }
      }
      for (const [index, m] of spots.entries()) {
        if (index % 6 === 0) yield
        for (let k = 0; k < rim; k++) {
          const angle = 2 * Math.PI * k / rim
          insert(m.x + m.radius*Math.cos(angle), m.y + m.radius*m.rise*Math.sin(angle))
        }
        insert(m.x,m.y)
      }
      // Colour after subdivision so the next spot cannot inherit cream
      // from the previous one. Old vertices inside a rim get the same dye.
      for (let i = 0; i < next; i++) if (flank(i)) {
        for (const m of spots) {
          const d = Math.hypot(X(i)-m.x,(Y(i)-m.y)/m.rise) / m.radius
          if (d < 1) tint(i,m.strength * (1 - d))
        }
      }
    }
    if (level !== 2) surface.setIndex(faces)
  }
}
