/** The score's worklets stop when their instruments are retired (#838). */
import { readdirSync, readFileSync } from 'node:fs'
import vm from 'node:vm'
import { describe, expect, it } from 'vitest'
import { ScoreSynth } from '../../src/audio/score/ScoreSynth'

const folder = new URL('../../src/audio/score/', import.meta.url)
const files = readdirSync(folder).filter(name => name.endsWith('.worklet.js'))

interface Processor { port: { onmessage: ((event: { data: unknown }) => void) | null }; process(inputs: Float32Array[][], outputs: Float32Array[][], parameters: Record<string, Float32Array>): boolean }
type Registered = { new (options?: object): Processor; parameterDescriptors?: { name: string; defaultValue: number }[] }

function load(file: string): { processor: Processor; block: () => boolean } {
  let made: Registered | undefined
  vm.runInNewContext(readFileSync(new URL(file, folder), 'utf8'), {
    AudioWorkletProcessor: class { port = { onmessage: null, postMessage() {} } },
    registerProcessor: (_name: string, ctor: Registered) => { made = ctor },
    sampleRate: 48000, currentFrame: 0, currentTime: 0,
  })
  const processor = new made!()
  const parameters = Object.fromEntries((made!.parameterDescriptors ?? []).map(d => [d.name, new Float32Array([d.defaultValue])]))
  return { processor, block: () => processor.process([[]], [[new Float32Array(128), new Float32Array(128)]], parameters) }
}

describe('retired score worklets', () => {
  // Bug caught: the full score's choir and strings still at work, unheard, after a struggling
  // machine stepped down to the lighter one. A browser runs a worklet for as
  // long as it asks to be run.
  it.each(files)('%s runs until it is told to end', file => {
    const { processor, block } = load(file)
    expect(block()).toBe(true)
    processor.port.onmessage!({ data: 'end' })
    expect(block()).toBe(false)
  })

  it('tells every one of them when the instruments are disposed', () => {
    const told: string[] = [], worklet = (name: string) => ({ port: { postMessage: (data: unknown) => { if (data === 'end') told.push(`${name}.worklet.js`) } } })
    const names = files.map(file => file.replace('.worklet.js', ''))
    const synth = Object.assign(Object.create(ScoreSynth.prototype), { sources: [], nodes: [], activeGlass: new Set(), resetDescent() {} }, Object.fromEntries(names.map(name => [name, worklet(name)])))
    synth.dispose(); synth.dispose()
    expect(told.sort()).toEqual([...files].sort())
  })
})
