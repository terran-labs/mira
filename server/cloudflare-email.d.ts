/**
 * Minimal ambient declaration for Cloudflare Workers' built-in `cloudflare:email` module (#249).
 * Matches server/worker.ts's convention of minimal runtime types without adding `@cloudflare/workers-types`.
 */
declare module 'cloudflare:email' {
  export class EmailMessage {
    readonly from: string
    readonly to: string
    constructor(from: string, to: string, raw: string | ReadableStream)
  }
}
