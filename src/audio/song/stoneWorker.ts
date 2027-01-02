import { stones } from './stone'
import type { Stroke } from './sevenDrops'

self.onmessage = ({ data }: MessageEvent<Stroke[]>) => {
  const channels = stones(data)
  self.postMessage(channels, { transfer: channels.map(c => c.buffer) })
}
