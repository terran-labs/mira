import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { isToastEventLine } from '../../src/ui/Scoreboard'

describe('Scoreboard event toast filtering', () => {
  it('ignores static net/host/mode/hill status headers while allowing real Tag and player events', () => {
    expect(isToastEventLine('net: room alpine.4   ping 12 ms   delay none')).toBe(false)
    expect(isToastEventLine('host: you   shared sliders open to all')).toBe(false)
    expect(isToastEventLine('mode: Tag   ram or beam whoever is it')).toBe(false)
    expect(isToastEventLine('mode: King of the Hill   first to 60')).toBe(false)
    expect(isToastEventLine('hill: held by Glimoo   55 s to win')).toBe(false)

    expect(isToastEventLine('Tag: ram or beam whoever is it')).toBe(true)
    expect(isToastEventLine('Hapiken tagged Glimoo')).toBe(true)
    expect(isToastEventLine('Glimoo is it')).toBe(true)
    expect(isToastEventLine('Alice joined')).toBe(true)
    expect(isToastEventLine('Bob left')).toBe(true)
    expect(isToastEventLine('Sliders locked by host')).toBe(true)
    expect(isToastEventLine('Sliders unlocked')).toBe(true)
    // A friend has to be told that they may build now, and that they may not any more (#542).
    expect(isToastEventLine('Alice opened building to everyone')).toBe(true)
    expect(isToastEventLine('Alice closed building to others')).toBe(true)
  })
})
