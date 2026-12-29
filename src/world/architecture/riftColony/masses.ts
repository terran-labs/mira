import { ARES_PALETTE } from '../aresRailhead'
import type { ArchMaterialRole, ArchPrimitive, SpaceBasePlan } from '../grammar'
import { buildSpaceBaseGeometry, type BaseDetail } from '../meshBuilder'

export type ColonyLook = 'glass' | 'canyon' | 'spokes'
type Point = [number, number, number]
type Builder = Parameters<BaseDetail>[0]
const tau = 2 * Math.PI

// Local heights are measured from the avenue. Keep the crown locations available
// to the terrain survey so it can test the actual skyline against the curved horizon.
export const landmarks: Record<ColonyLook, Point> = {
  glass: [-17, 112, -14], canyon: [0, 103, -48], spokes: [0, 131, 0],
}

function block(m: Builder, role: ArchMaterialRole, x: number, y: number, z: number,
  width: number, height: number, length: number, angle = 0) {
  const c = Math.cos(angle), s = Math.sin(angle)
  const corner = (i: number, j: number, k: number): Point =>
    [x + (i * width * c + k * length * s) / 2, y + height * j, z + (k * length * c - i * width * s) / 2]
  const ring = (j: number) => [corner(-1,j,-1), corner(-1,j,1), corner(1,j,1), corner(1,j,-1)]
  const a = ring(0), b = ring(1)
  m.addQuad(role, b[0], b[1], b[2], b[3])
  m.addQuad(role, a[3], a[2], a[1], a[0])
  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4
    m.addQuad(role, a[i], a[j], b[j], b[i])
  }
}

function dome(m: Builder, x: number, y: number, z: number, radius: number, rise: number) {
  const point = (i: number, j: number): Point => {
    const a = i * tau / 24, pitch = j * tau / 24
    const r = radius * Math.cos(pitch)
    return [x + r * Math.cos(a), y + rise * Math.sin(pitch), z + r * Math.sin(a)]
  }
  for (let i = 0; i < 24; i++) {
    for (let j = 0; j < 5; j++) {
      m.addQuad('shell', point(i,j), point(i,j+1), point(i+1,j+1), point(i+1,j))
    }
    m.addTri('shell', point(i,5), [x,y+rise,z], point(i+1,5))
  }
}

function glassCity(m: Builder) {
  // A chain of gardens runs between the apartment towers. The centre roof
  // rests on four feet so both avenues can continue through the hall.
  for (const [x,z,r,h] of [[-39,-38,24,22],[34,-37,29,26],[-38,37,27,26],[40,38,21,20],
    [0,58,13,11],[-61,0,13,13],[63,0,12,12],[0,-63,11,9]]) {
    m.addCylinder('deck', x, 0, z, r, r, 10, 24)
    dome(m, x, 10, z, r, h)
  }
  dome(m, 0, 13, 0, 22, 26)
  const [tx,top,tz] = landmarks.glass
  for (const [x,z,h,r] of [[tx,tz,top,8],[17,-15,78,7],[-17,15,62,6],[17,15,51,6],
    [-59,24,43,5],[53,22,58,6],[54,-23,45,5],[-51,-21,53,6]]) {
    m.addCylinder('shell', x, 0, z, r, r * 0.67, h * 0.73, 14)
    m.addCylinder('deck', x, h * 0.73, z, r * 0.67, r * 1.32, h * 0.08, 14)
    dome(m, x, h * 0.81, z, r * 1.32, h * 0.09)
    m.addCylinder('trim', x, h * 0.89, z, 1.1, 0.4, h * 0.11, 8)
  }
  for (const side of [-1, 1]) {
    block(m, 'shell', 0, 10, side * 39, 18, 3, 46)
    block(m, 'shell', side * 39, 10, 0, 46, 3, 18)
  }
}

function canyonCity(m: Builder) {
  // Recess the upper rows as they climb each bank. Bridges frame the
  // opening alternately high and low, leaving an uninterrupted street below.
  for (const side of [-1, 1]) {
    for (let j = 0; j < 6; j++) {
      const z = 50 - j * 20
      const tiers = (side > 0 ? [2,3,4,6,4,3] : [2,4,5,4,6,4])[j]
      for (let level = 0; level < tiers; level++) {
        const outer = Math.sqrt(80 ** 2 - (Math.abs(z) + 10) ** 2)
        const inner = 13 + 5 * level + (j % 2) * 3
        block(m, 'shell', side * (outer + inner) / 2, 10 * level, z, outer - inner, 10, 19.9)
        block(m, 'deck', side * (inner + 5) , 10 * level + 8, z, 14, 2, 20)
      }
    }
    for (const z of [31, -10]) {
      m.addCylinder('shell', side * 24, 0, z, 7, 6, 24, 12)
    }
  }
  for (const [z,h,width] of [[32,17,48],[-8,32,68],[-48,28,65]]) {
    block(m, 'deck', 0, h, z, width, 5, 10)
  }
  const [x,top,z] = landmarks.canyon
  for (const side of [-1, 1]) {
    block(m, 'shell', x + side * 17, 0, z, 13, top - 9, 17)
    block(m, 'deck', x + side * 19, top - 9, z, 5, 9, 9)
  }
  block(m, 'shell', x, top - 21, z, 47, 10, 17)
  dome(m, 0, 10, 0, 16, 15)
}

function spokeTown(m: Builder) {
  const [x,top,z] = landmarks.spokes
  for (let i = 0; i < 8; i++) {
    const a = (i + 0.5) * tau / 8, s = Math.sin(a), c = Math.cos(a)
    for (const [r,w,h] of [[37,10,15],[55,23,10],[73,36,7]]) {
      block(m, 'deck', r*s, 0, r*c, w, h*0.65, 14, a)
      block(m, 'shell', r*s, h*0.65, r*c, w-2, h*0.35, 10, a)
    }
    m.addBeam('shell', [24*s,0,24*c], [x,58,z], 2.1)
  }
  m.addTorusRing('shell', x, 16, z, 48, 2.5, 64, 6)
  m.addTorusRing('deck', x, 10, z, 79, 2, 80, 6)
  m.addCylinder('shell', x, 0, z, 8, 2, top, 16)
  dome(m, x, 12, z, 24, 16)
  for (const [y,r] of [[54,18],[87,13],[112,8]]) {
    m.addCylinder('deck', x, y, z, 3, r, 6, 20)
    m.addCylinder('shell', x, y+6, z, r, r*0.83, 4, 20)
  }
}

const masses = { glass: glassCity, canyon: canyonCity, spokes: spokeTown }

/** Study only. Nothing is placed in a live world by this module. */
export function colonyStudy(look: ColonyLook, ground: (x: number, z: number) => number) {
  const primitives: ArchPrimitive[] = [
    { kind: 'deck', x: 0, y: 0, z: 0, radius: 82, sides: 64, thickness: 2 },
    { kind: 'plinth', x: 0, y: -1.9, z: 0, topRadius: 81, bottomRadius: 86, depth: 15, sides: 64 },
  ]
  for (const [x,z] of [[1,0],[-1,0],[0,1],[0,-1]]) {
    const toe = Math.min(-1, ground(x*106,z*106) - 0.5)
    primitives.push({
      kind: 'ramp', halfWidth: 8, thickness: 1, terrainSeated: true, supportEvery: 0,
      points: [[106*x,toe,106*z],[82*x,0,82*z],[80*x,0,80*z]],
    })
  }
  const plan: SpaceBasePlan = {
    archetype: 'ares-railhead', title: look, subtitle: '', seed: 1409, primitives,
    palette: { ...ARES_PALETTE, shell: '#ece9e2', deck: '#9c9894', trim: '#625d56', accent: '#c1b8ab' },
    footprintRadius: 108, scaleVehiclePose: { x: 0, y: 0, z: 67, yaw: 0 },
  }
  return buildSpaceBaseGeometry(plan, 2, false, ground, m => masses[look](m))
}
