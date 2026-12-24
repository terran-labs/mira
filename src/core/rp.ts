const has = new Set((typeof location === 'undefined' ? '' : new URLSearchParams(location.search).get('rp') ?? '').split(','))
export const left = (part: string): boolean => has.has(part)
;(globalThis as any).__rpLeft = [...has]
