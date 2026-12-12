/**
 * Styles for the motion and sound studies, injected once. They borrow the Solar Lab's own
 * variables and glass (src/dev/theLab/lab.css, read only) so a study looks like the lab's other
 * workbenches: a rounded stage with a serif title over it, a glass bar of view buttons, and a
 * bench of fieldsets beside it (below it on a phone).
 */
const CSS = `
.ufo-study { display:grid;grid-template-columns:minmax(0,1fr) minmax(250px,300px);gap:12px;align-items:start }
.ufo-stage { position:relative;overflow:hidden;border-radius:16px;background:#d9cdb8;height:min(68svh,600px);min-height:340px }
.ufo-stage > canvas:first-child { width:100%;height:100%;display:block;touch-action:none;cursor:grab;opacity:0;transition:opacity .4s ease-out }
.ufo-study.ready .ufo-stage > canvas:first-child { opacity:1 }
.ufo-title { position:absolute;left:20px;top:16px;right:20px;color:white;text-shadow:0 2px 12px rgb(8 18 28 / .65),0 1px 3px rgb(8 18 28 / .85);pointer-events:none }
.ufo-title h3 { margin:4px 0;font:400 clamp(20px,2.2vw,34px)/1.07 Georgia,serif;letter-spacing:-.04em;max-width:20em }
.ufo-title small { font-size:.78rem }
.ufo-caption { margin:4px 0 0;font-size:.86rem;max-width:34em;min-height:2.6em }
.ufo-views { position:absolute;left:12px;bottom:12px;display:flex;flex-wrap:wrap;gap:8px;padding:8px 10px;color:#fff7e9;background:var(--lab-glass,rgb(30 29 27 / .88));backdrop-filter:var(--glass-frost);border-radius:var(--halo-r,16px) }
.ufo-views button,.ufo-bench button { min-height:32px;border:1px solid #85776388;color:inherit;background:#ffffff18;border-radius:7px;padding:4px 10px;font:inherit;font-size:.78rem;cursor:pointer }
.ufo-views button[aria-pressed=true],.ufo-bench button[aria-pressed=true] { background:#f1dfbd;color:#241f19;border-color:#f1dfbd;font-weight:600 }
.ufo-diagram { position:absolute;right:12px;bottom:12px;width:min(320px,46%);aspect-ratio:320/170;pointer-events:none }
.ufo-status { position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);color:#3c3329;font-size:.9rem }
.ufo-bench { display:grid;gap:11px;padding:16px;color:#fff7e9;background:var(--lab-glass,rgb(30 29 27 / .88));backdrop-filter:var(--glass-frost);border-radius:var(--halo-r,16px);font-size:.84rem }
.ufo-bench h4 { margin:0;font-size:.95rem }
.ufo-bench fieldset { padding:10px 0 0;margin:0;border:0;border-top:1px solid #847864;display:grid;gap:7px }
.ufo-bench legend { font-size:.78rem;padding-right:8px;opacity:.85 }
.ufo-bench .ufo-choices { display:flex;flex-wrap:wrap;gap:6px }
.ufo-bench label.ufo-dial { display:grid;grid-template-columns:1fr auto;align-items:center;gap:2px 8px }
.ufo-bench label.ufo-dial input { grid-column:1/-1;width:100%;margin:0 }
.ufo-bench select,.ufo-bench input[type=number] { width:100%;min-height:32px;border:1px solid #85776388;color:inherit;background:#ffffff14;border-radius:7px;padding:4px 8px }
.ufo-bench option { color:#29251e;background:#faf5e9 }
.ufo-bench .ufo-check { display:flex;align-items:center;gap:6px;min-height:28px }
.ufo-bench .ufo-note { margin:0;font-size:.78rem;line-height:1.4;opacity:.85 }
.ufo-bench details summary { cursor:pointer;font-size:.8rem;min-height:28px }
.ufo-notes { font-size:.8rem;line-height:1.45 }
.ufo-notes h5 { margin:12px 0 4px;font-size:.84rem }
.ufo-notes p,.ufo-notes ul { margin:4px 0 }
.ufo-notes ul { padding-left:18px }
.ufo-notes table { border-collapse:collapse;width:100%;font-size:.74rem }
.ufo-notes th,.ufo-notes td { border-bottom:1px solid #84786466;padding:3px 4px;text-align:left;vertical-align:top }
.ufo-notes em.ufo-proposal { font-style:normal;font-size:.7rem;letter-spacing:.04em;text-transform:uppercase;color:#f1dfbd }
.ufo-meter { width:100%;height:56px;display:block;border-radius:8px;background:#0000002a }
@media (max-width: 760px) {
  .ufo-study { grid-template-columns:1fr }
  .ufo-stage { height:min(62svh,460px) }
  .ufo-diagram { width:min(240px,62%);bottom:auto;top:12px;right:12px }
  .ufo-title { right:auto;max-width:38% }
  .ufo-caption { display:none }
}
@media (prefers-reduced-motion: reduce) { .ufo-stage > canvas:first-child { transition:none } }
`

let injected = false
export function injectStudyStyles(): void {
  if (injected || typeof document === 'undefined') return
  injected = true
  const style = document.createElement('style')
  style.dataset.ufoStudies = ''
  style.textContent = CSS
  document.head.append(style)
}
