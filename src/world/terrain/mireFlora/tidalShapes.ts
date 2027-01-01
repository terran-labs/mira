import { BufferGeometry, Color, Float32BufferAttribute, Vector3 } from 'three/webgpu'
import { tidalSteps } from './tidalSteps'

const { sin, cos, PI } = Math
const tau = 2 * PI
export const v = (x: number, y: number, z: number) => new Vector3(x,y,z)
export type Surface = { point: Vector3; normal: Vector3 }
export type Floor = (x: number, z: number) => number

// Packed with the colour of the tissue. The first component selects a sound
// band or a moving surface, the second is the tip's freedom to bend.
export const voice = { moss:0, bass:1, snap:2, hat:3, silk:4, water:5, fan:6, deck:7, mist:8, beam:9, stone:10, wall:11, laser:12, current:13 } as const

/** Shared rings, including the wrap from the last rib to the first. A whole
 * colony takes one pair of draws, for solid tissue and translucent membranes. */
export class Tissue {
  private xyz: number[] = []
  private rgb: number[] = []
  private response: number[] = []
  private indices: number[] = []
  private tint = new Color()
  constructor(readonly near: boolean, private readonly mobile=false) {}
  sample(fine: number, coarse: number) {
    if (!this.near) return coarse
    return this.mobile ? Math.max(coarse,Math.round(.72*fine)) : fine
  }
  vertex(p: Vector3, colour: number, light: number, band: number, bend = 0, alpha = 1) {
    this.xyz.push(p.x,p.y,p.z)
    this.tint.setHex(colour).toArray(this.rgb,this.rgb.length)
    this.response.push(band,bend,light,alpha)
  }
  // The receiving patch uses the glass pass. Preserve the winding of the
  // surveyed rock so the bounce cannot show through the back of a wall.
  wall(a:Vector3,b:Vector3,c:Vector3) {
    const k=this.xyz.length/3
    this.vertex(a,0,0,voice.wall)
    this.vertex(b,0,0,voice.wall)
    this.vertex(c,0,0,voice.wall)
    this.indices.push(k,k+1,k+2)
  }
  quad(a: Vector3,b: Vector3,c: Vector3,d: Vector3, colour: number, light: number, band: number) {
    const k=this.xyz.length/3
    for (const p of [a,b,c,d]) this.vertex(p,colour,light,band)
    if (!a.equals(b)) this.indices.push(k,k+2,k+1)
    this.indices.push(k,k+3,k+2)
  }
  /** Append a pre-indexed smooth-welded mesh so Tissue.geometry() computes continuous
   * averaged vertex normals across the entire organic rock sculpture (zero flat facets). */
  addIndexed(
    vertices: Float32Array,
    indices: Uint32Array,
    colors: Uint32Array,
    glow: Float32Array,
    voiceKind: Uint8Array,
    yOffset: number,
  ) {
    const base = this.xyz.length / 3
    const n = vertices.length / 3
    for (let i = 0; i < n; i++) {
      this.xyz.push(vertices[i * 3], vertices[i * 3 + 1] + yOffset, vertices[i * 3 + 2])
      this.tint.setHex(colors[i]).toArray(this.rgb, this.rgb.length)
      this.response.push(voiceKind[i], 0, glow[i], 1)
    }
    for (let i = 0; i < indices.length; i++) {
      this.indices.push(base + indices[i])
    }
  }
  /** Rings go from foot to crown, clockwise as seen from above. */
  rings(sides: number, rows: number, emit: (row: number, a: number) => void, poles=false) {
    const first = this.xyz.length/3
    for (let j=0;j<rows;j++) for (let k=0;k<sides;k++) {
      emit(j,tau*k/sides)
      if (!j) continue
      const here = first + j*sides+k, next = here+1-(k+1===sides ? sides : 0)
      // At a closed pole only one triangle per rib has area.
      if (!poles || j<rows-1) this.indices.push(here-sides,here,next)
      if (!poles || j>1) this.indices.push(here-sides,next,next-sides)
    }
  }
  /** Tapered stem with a transported cross section. Keep the same winding
   * even when the stem turns from the wall towards the ceiling. */
  stem(path: Vector3[], radius: number, base: number, tip: number, light: number,
    band: number, bend = 0, alpha = 1, taper = .18, rootBend = 0) {
    const axis = v(0,0,0), across = v(1,0,0), along = v(0,0,0), p = v(0,0,0)
    const last = path.length-1
    const sides=radius<.05 ? this.sample(5,3) : this.sample(7,4)
    this.rings(sides,path.length,(j,a) => {
      if (!a) {
        axis.subVectors(path[Math.min(last,j+1)],path[Math.max(0,j-1)]).normalize()
        if (Math.abs(across.dot(axis))>.98) across.set(0,0,1)
        across.projectOnPlane(axis).normalize()
        along.crossVectors(across,axis)
      }
      const u = j/last, r = radius*(1-u*(1-taper))
      p.copy(path[j]).addScaledVector(across,r*cos(a)).addScaledVector(along,r*sin(a))
      this.vertex(p,u<.58 ? base : tip,light*(.13+.87*u*u),band,rootBend+(bend-rootBend)*u,alpha)
    })
  }
  pearl(c: Vector3, r: number, colour: number, light: number, band: number, bend = 0, aspect = 1) {
    const small = r<.08
    const n = small ? this.sample(3,2) : this.sample(5,3)
    this.rings(small ? this.sample(7,4) : this.sample(8,6),n+1,(j,a) => {
      const t = PI*(.001+.998*j/n), w = r*sin(t)
      this.vertex(v(c.x+w*cos(a),c.y-r*aspect*cos(t),c.z+w*sin(a)),colour,light,band,bend)
    })
  }
  *geometry() {
    const g = new BufferGeometry()
    g.setAttribute('position',new Float32BufferAttribute(this.xyz,3))
    g.setAttribute('color',new Float32BufferAttribute(this.rgb,3))
    g.setAttribute('response',new Float32BufferAttribute(this.response,4))
    g.setIndex(this.indices)
    yield
    // A whole colony can have thousands of rings. Accumulate the shared
    // normals in small slices so a phone need not process them in one frame.
    const normals = new Float32Array(this.xyz.length)
    const a=v(0,0,0), b=a.clone(), c=a.clone()
    for (let i=0;i<this.indices.length;i+=3) {
      if (i%6144===0) yield
      const x=3*this.indices[i], y=3*this.indices[i+1], z=3*this.indices[i+2]
      a.fromArray(this.xyz,x)
      b.fromArray(this.xyz,y).sub(a)
      c.fromArray(this.xyz,z).sub(a)
      b.cross(c)
      for (let k=i;k<i+3;k++) {
        const j=this.indices[k]*3
        normals[j]+=b.x
        normals[j+1]+=b.y
        normals[j+2]+=b.z
      }
    }
    for (let i=0;i<normals.length;i+=3) {
      if (i%12288===0) yield
      a.fromArray(normals,i).normalize().toArray(normals,i)
    }
    g.setAttribute('normal',new Float32BufferAttribute(normals,3))
    yield
    g.computeBoundingSphere()
    g.boundingSphere!.radius += .35
    return g
  }
}

/** The bright hem covers a pleated underside. A shallow saddle at the
 * crown keeps the performer level while the growth front curls down. */
export function bracket(out: Tissue, centre: Vector3, x: number, y: number, z: number, band: number, bell = false) {
  const ribs = out.sample(bell || x<1.4 ? 8 : 16,6)
  const profile = [
    [.02,-1.2,0x38203c,.01],[.38,-.81,0x894251,.04],[.76,-.64,0xdf785e,.17],
    [.97,-.55,0xffbd74,.34],[1,-.4,0xffdf8a,1.8],[.97,-.24,0xf38851,.16],
    [.88,-.11,0xbb373a,.04],[.78,-.03,0xe06639,.08],[.71,0,0x903244,.04],
    [.52,.015,0x68334b,.01],[.012,0,0x583343,0],
  ]
  out.rings(ribs*4,profile.length,(j,a) => {
    const [r,h,tint,glow] = profile[j]
    const fold = sin(a*ribs+.2*centre.x)
    const ripple = (.044*sin(a*3+centre.z)+.025*cos(7*a+centre.x))*r
    const d = r*(1+ripple+(j<4 ? .023*fold : 0))
    const rise = h + (j<4 ? .09*fold*r : 0) + ripple*r + (bell ? .42*(1-r*r) : 0)
    out.vertex(v(centre.x+x*d*cos(a),centre.y+y*rise,centre.z+z*d*sin(a)),tint,
      glow*(j<4 ? .65+.35*fold : 1),band,bell ? .12 : 0)
  })
}

function nautilus(out: Tissue, x: number) {
  const c = v(x,1.82,-4.47)
  const n = out.sample(24,15)
  // A pearl spiral on a scalloped, spinning pad. The sign of x selects
  // the pivot in the vertex shader, so both decks stay in the stage draw.
  out.rings(out.sample(72,40),n+2,(j,a) => {
    const u = Math.max(0,(n+1-j)/n)
    const r = .54*Math.min(1,u+.002)*(1+.035*sin(a*9))
    const whorl = (.5+.5*cos(26*u-a))**4
    const edge = j===1 || j===2, h = j===0 ? -.088 : .022*whorl+.045*(1-u)**2
    out.vertex(v(x+r*cos(a),c.y+h,c.z+r*sin(a)),edge ? 0xc7ff9d : whorl>.48 ? 0xffe8b0 : 0x249b87,
      edge ? 1 : .04+whorl*.74,voice.deck)
  })
}

export function* pulpit(out: Tissue, ground: Floor) {
  const y = ground(0,-5)
  out.stem([v(0,y-.4,-5.28),v(0,.31,-5.34),v(-.12,.93,-5.29),v(0,1.44,-5)],
    1.44,0x3e3938,0x7d4a3a,.13,voice.bass,0,1,.76)
  for (let i=0;i<3;i++) {
    bracket(out,v(.1*sin(i*4),.5+.525*i,-5-.14*(2-i)),1.92+.315*i,.55,1.14+i*.205,voice.bass)
    yield
  }
  for (const side of [-1,1]) {
    bracket(out,v(side*.79,1.73,-4.47),.64,.25,.62,voice.snap)
    nautilus(out,side*.79)
    yield
  }
  yield* tidalSteps(out,ground,voice.moss)
}
