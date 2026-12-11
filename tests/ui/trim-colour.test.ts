/**
 * The third vehicle colour, Trim (issue 529), in what the player keeps. Bugs these catch: a
 * saved choice, palette or resume from before the trim no longer loading; a chosen trim lost on
 * save; two palettes differing only in trim collapsed into one; a saved palette's id changing.
 */
import { describe, expect, it } from 'vitest'
import { DEFAULT_TRIM } from '../../shared/protocol'
import { sanitizeVehicleChoice, setTintFor, tintFor } from '../../src/ui/VehicleChoice'
import { PALETTE_STORAGE_KEY, loadSavedPalettes, paletteMatches, savePalettePair } from '../../src/ui/colorPaletteStore'

const memory = (value: unknown) => ({ getItem: (k: string) => k === PALETTE_STORAGE_KEY ? JSON.stringify(value) : null, setItem() {} })

describe('the trim colour in the saved choice', () => {
  it('defaults to gloss black, keeps a chosen trim, and drops junk', () => {
    const old = sanitizeVehicleChoice({ vehicleKind: 'buggy-syn3h', bodyColor: '#112233', accentColor: '#445566' })
    expect(tintFor(old).trim).toBe(DEFAULT_TRIM)
    expect(old.trimColor).toBeUndefined()
    const chosen = sanitizeVehicleChoice({ ...old, trimColor: '#AA00CC' })
    expect(tintFor(chosen)).toEqual({ body: '#112233', accent: '#445566', trim: '#aa00cc' })
    expect(sanitizeVehicleChoice({ ...old, trimColor: 'purple' }).trimColor).toBeUndefined()
  })

  it('keeps a trim per signature vehicle and resets to gloss black with it', () => {
    const c = sanitizeVehicleChoice({ vehicleKind: 'buggy-syn3h', bodyColor: '#112233', accentColor: '#445566' })
    setTintFor(c, { body: '#203040', accent: '#0c0e11', trim: '#00ff88' }, 'omega')
    expect(tintFor(c, 'omega').trim).toBe('#00ff88')
    expect(tintFor(c, 'buggy-syn3h').trim).toBe(DEFAULT_TRIM)
    expect(tintFor(sanitizeVehicleChoice(JSON.parse(JSON.stringify(c))), 'omega').trim).toBe('#00ff88')
  })
})

describe('the trim colour in saved palettes', () => {
  it('loads palettes saved before it as gloss black with their ids unchanged', () => {
    const items = loadSavedPalettes(memory({ version: 1, items: [{ id: '112233-445566', body: '#112233', accent: '#445566', label: 'Old' }] }))
    expect(items).toEqual([{ id: '112233-445566', body: '#112233', accent: '#445566', label: 'Old' }])
    expect(paletteMatches(items[0], '#112233', '#445566')).toBe(true)
    expect(paletteMatches(items[0], '#112233', '#445566', '#aa00cc')).toBe(false)
  })

  it('saves palettes that differ only in trim as two, and gloss black without a trim field', () => {
    let list = savePalettePair([], { body: '#112233', accent: '#445566', trim: DEFAULT_TRIM }).items
    expect(list[0].trim).toBeUndefined()
    list = savePalettePair(list, { body: '#112233', accent: '#445566', trim: '#AA00CC' }).items
    expect(list).toHaveLength(2)
    expect(list[0]).toMatchObject({ trim: '#aa00cc' })
    expect(list[0].id).not.toBe(list[1].id)
    // Saving the same set again updates it instead of adding a third.
    expect(savePalettePair(list, { body: '#112233', accent: '#445566', trim: '#aa00cc', label: 'Purple' }).items).toHaveLength(2)
  })
})
