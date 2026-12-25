/** Reads and writes the kept pipeline requests off the main thread (keptPipelineStore.ts, #904). */
import { openKeptDatabase, serveKept, type KeptRequest } from './keptPipelineStore'

const scope = self as unknown as { postMessage(message: unknown): void; onmessage: ((event: MessageEvent<KeptRequest>) => void) | null }
const serve = serveKept(openKeptDatabase, reply => scope.postMessage(reply))
scope.onmessage = event => { void serve(event.data) }
