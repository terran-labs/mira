import { defineParam } from '../../../shared/params'
import { paletteFor, type Palette } from './palettes'
import { mixc, rgb, type Colours } from './monumentShapes'

type Stone = 'groundDark' | 'groundLight' | 'rockDark' | 'rockLight' | 'darkRockA' | 'darkRockB' | 'shore' | 'snow'
interface Finish {
  face: Stone
  trim: Stone
  lamp: number
  polish: number
  courseHeight: number
  rake: number
  patina: number
}

// Metres between joints, their diagonal run, and the fraction of mineral patina
// follow the way each world's local material would be cut and finished.
const finishes: readonly Finish[] = [
  { face: 'darkRockB', trim: 'rockLight', lamp: 0xff6a27, polish: 0.19, courseHeight: 4.2, rake: 0.65, patina: 0.58 }, // basalt and copper oxide
  { face: 'rockLight', trim: 'shore', lamp: 0x58bea4, polish: 0.12, courseHeight: 1.2, rake: 0, patina: 0.38 }, // dressed sandstone and turquoise
  { face: 'rockDark', trim: 'rockLight', lamp: 0xffbf78, polish: 0.30, courseHeight: 3.4, rake: 0, patina: 0.18 }, // granite slabs and bronze
  { face: 'shore', trim: 'darkRockB', lamp: 0x38d6bf, polish: 0.23, courseHeight: 2.1, rake: 0.38, patina: 0.45 }, // salt-bleached limestone
  { face: 'rockLight', trim: 'snow', lamp: 0x60bdff, polish: 0.63, courseHeight: 4.5, rake: -0.72, patina: 0.24 }, // frost over blue enamel
  { face: 'darkRockA', trim: 'rockLight', lamp: 0xff309e, polish: 0.87, courseHeight: 5.5, rake: 0.85, patina: 0.07 }, // glass plates and magenta seams
  { face: 'rockDark', trim: 'rockLight', lamp: 0xffba70, polish: 0.13, courseHeight: 0.85, rake: 0.13, patina: 0.76 }, // oxblood stone and cream bedding
  { face: 'groundLight', trim: 'darkRockA', lamp: 0xe3edff, polish: 0.38, courseHeight: 2.8, rake: 0, patina: 0.09 }, // regolith ceramic and graphite
  { face: 'darkRockB', trim: 'groundLight', lamp: 0x83ee97, polish: 0.46, courseHeight: 1.8, rake: -0.35, patina: 0.68 }, // wet bronze and olive deposits
  { face: 'rockLight', trim: 'darkRockA', lamp: 0x8fd0ff, polish: 0.16, courseHeight: 1.6, rake: 0.2, patina: 0.62 }, // rust sandstone, basalt trim and a cold blue lamp
]

export const architectureFinish = (look: number): Finish => finishes[look] ?? finishes[0]

const coloursCache: (Colours | undefined)[] = []

export function architectureColours(look: number): Colours {
  const idx = look >= 0 && look < finishes.length ? look : 0
  const cached = coloursCache[idx]
  if (cached) return cached
  const f = finishes[idx]
  const p: Palette = paletteFor(look)
  const face = rgb(p[f.face]), trim = rgb(p[f.trim]), dark = rgb(p.darkRockA)
  const result: Colours = {
    body: face, pale: trim,
    obsidian: mixc(dark, rgb(0x101219), 0.64),
    paving: mixc(face, trim, 0.29), rim: mixc(trim, dark, 0.55),
    inlay: rgb(f.lamp),
  }
  if (idx === look) coloursCache[idx] = result
  return result
}

const tuning = { group: 'Graphics', scope: 'client', min: 0, max: 2, step: 0.05, default: 1 } as const
export const structureDetail = defineParam({ ...tuning, id: 'gfx.structureDetail', label: 'Structure joints and patina' })
export const structurePolish = defineParam({ ...tuning, id: 'gfx.structurePolish', label: 'Structure polish' })
export const structureInlay = defineParam({ ...tuning, id: 'gfx.structureInlay', label: 'Structure inlay light' })
