/**
 * Text and links dragged in from the host (Collegare: a note from "Notizen und Quellen").
 *
 * The host puts `application/x-bento-text` on the drag: { text, title?, url?, citation? }.
 * Dropped onto a text box after hovering a moment, the text lands at the caret inside it;
 * anywhere else it becomes a new text box. The citation travels along (TextElement.citation),
 * so the origin of the passage stays traceable — caption on the slide, entry in the references.
 */
import type { Citation } from '../model'

export const BENTO_TEXT_MIME = 'application/x-bento-text'

export interface DroppedText {
  text: string
  title?: string
  url?: string
  citation?: Citation
}

export const mayHoldText = (dt: DataTransfer | null) => !!dt && [...dt.types].includes(BENTO_TEXT_MIME)

export function droppedTextFrom(dt: DataTransfer): DroppedText | null {
  const raw = dt.getData(BENTO_TEXT_MIME)
  if (!raw) return null
  try {
    const d = JSON.parse(raw)
    if (!d || (typeof d.text !== 'string' && typeof d.url !== 'string')) return null
    const c = d.citation
    const citation: Citation | undefined = c && typeof c === 'object' && (c.author || c.title || c.sourceUrl)
      ? { author: c.author ? String(c.author).slice(0, 300) : undefined, title: c.title ? String(c.title).slice(0, 300) : undefined, sourceUrl: String(c.sourceUrl ?? '').slice(0, 2000), retrievedAt: String(c.retrievedAt ?? new Date().toISOString().slice(0, 10)).slice(0, 10) }
      : undefined
    return { text: String(d.text ?? '').slice(0, 4000), title: d.title ? String(d.title).slice(0, 300) : undefined, url: typeof d.url === 'string' && /^https?:\/\//i.test(d.url) ? d.url : undefined, citation }
  } catch {
    return null
  }
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/** HTML for a text box: the text, or for a bare link its title as a link */
export function droppedHtml(p: DroppedText): string {
  const body = p.text.trim()
  if (!body && p.url) return `<a href="${esc(p.url)}">${esc(p.title || p.url)}</a>`
  return esc(body).replace(/\n/g, '<br>')
}

/** caret under a client point (Chrome/Safari and Firefox spell it differently) */
export function caretAt(x: number, y: number): Range | null {
  const d = document as Document & { caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null; caretRangeFromPoint?: (x: number, y: number) => Range | null }
  if (d.caretRangeFromPoint) return d.caretRangeFromPoint(x, y)
  const p = d.caretPositionFromPoint?.(x, y)
  if (!p) return null
  const r = document.createRange()
  r.setStart(p.offsetNode, p.offset)
  r.collapse(true)
  return r
}
