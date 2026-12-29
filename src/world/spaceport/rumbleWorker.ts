import { renderRumble } from './rumble'

const samples = renderRumble()
;(self as unknown as Worker).postMessage(samples, [samples.buffer])
