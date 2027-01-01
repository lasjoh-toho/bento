// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// System-clipboard copy/paste: external objects (images, text) onto the canvas,
// and Bento elements or whole slides between decks (across tabs/windows).
//
// Bento content is written to the clipboard as JSON tagged with `__bento:"clip"`
// (plain text, so it survives the OS clipboard). Referenced assets (image data,
// fonts) travel inside the payload, so pasting into another deck brings the
// pixels and typefaces along; asset-key collisions with different content are
// remapped so nothing clobbers the target deck.

import type { BentoDoc, Slide, SlideElement, TextElement } from '../model'
import { uid, downscaleImageDataUrl } from '../model'
import { imageDownscaleParams } from './moodle'
import { fetchWebImage } from './webimage'
import { firstFamily } from '../fonts'

export interface ClipPayload {
  __bento: 'clip'
  kind: 'elements' | 'slides'
  elements?: SlideElement[]
  slides?: Slide[]
  assets?: Record<string, string>
  fonts?: BentoDoc['fonts']
}

function assetKeysOf(els: SlideElement[]): Set<string> {
  const keys = new Set<string>()
  for (const el of els) {
    // image AND media: both embed through doc.assets, so both can carry a ref
    if ((el.type === 'image' || el.type === 'media') && typeof el.src === 'string' && el.src.startsWith('asset:')) keys.add(el.src.slice(6))
    // cutout mask and the unfiltered original ride along too, or a pasted copy loses them
    if (el.type === 'image') for (const r of [el.mask, el.filterOrig]) if (typeof r === 'string' && r.startsWith('asset:')) keys.add(r.slice(6))
    const a = (el as { asset?: string }).asset
    if (typeof a === 'string') keys.add(a) // svg elements reference an asset key
  }
  return keys
}

function fontsFor(els: SlideElement[], doc: BentoDoc): NonNullable<BentoDoc['fonts']> {
  const families = new Set(
    els
      .filter((el): el is TextElement => el.type === 'text')
      .map((el) => firstFamily(el.fontFamily)),
  )
  return (doc.fonts ?? []).filter((font) => families.has(firstFamily(font.family)))
}

function collectAssets(els: SlideElement[], fonts: NonNullable<BentoDoc['fonts']>, doc: BentoDoc): Record<string, string> {
  const out: Record<string, string> = {}
  const keys = assetKeysOf(els)
  for (const font of fonts) keys.add(font.asset)
  for (const k of keys) if (doc.assets?.[k] != null) out[k] = doc.assets[k]
  return out
}

export function serializeElements(els: SlideElement[], doc: BentoDoc): string {
  const fonts = fontsFor(els, doc)
  const payload: ClipPayload = {
    __bento: 'clip', kind: 'elements',
    elements: JSON.parse(JSON.stringify(els)),
    assets: collectAssets(els, fonts, doc),
    fonts,
  }
  return JSON.stringify(payload)
}

export function serializeSlides(slides: Slide[], doc: BentoDoc): string {
  const els = slides.flatMap((s) => s.elements)
  const fonts = fontsFor(els, doc)
  const payload: ClipPayload = {
    __bento: 'clip', kind: 'slides',
    slides: JSON.parse(JSON.stringify(slides)),
    assets: collectAssets(els, fonts, doc),
    fonts,
  }
  return JSON.stringify(payload)
}

export function parseClip(text: string): ClipPayload | null {
  if (!text || text.length > 40_000_000) return null
  try { const p = JSON.parse(text); return p && p.__bento === 'clip' ? p as ClipPayload : null } catch { return null }
}

/** Merge payload assets into doc; on same-key-different-value, remap to a fresh key. */
function mergeAssets(payload: ClipPayload, doc: BentoDoc): Map<string, string> {
  const remap = new Map<string, string>()
  if (!payload.assets) return remap
  doc.assets = doc.assets ?? {}
  for (const [k, v] of Object.entries(payload.assets)) {
    if (doc.assets[k] === undefined) doc.assets[k] = v
    else if (doc.assets[k] !== v) { const nk = `${k}-${uid('a')}`; doc.assets[nk] = v; remap.set(k, nk) }
  }
  return remap
}

/** Merge embedded-font records after their asset keys have been remapped. */
function mergeFonts(payload: ClipPayload, doc: BentoDoc, remap: Map<string, string>) {
  if (!payload.fonts?.length) return
  doc.fonts = doc.fonts ?? []
  for (const source of payload.fonts) {
    if (doc.fonts.some((font) => font.family === source.family)) continue
    doc.fonts.push({ ...source, asset: remap.get(source.asset) ?? source.asset })
  }
}

function rewriteRefs(els: SlideElement[], remap: Map<string, string>) {
  if (!remap.size) return
  for (const el of els) {
    if ((el.type === 'image' || el.type === 'media') && typeof el.src === 'string' && el.src.startsWith('asset:')) {
      const k = el.src.slice(6); if (remap.has(k)) el.src = 'asset:' + remap.get(k)
    }
    if (el.type === 'image') {
      if (el.mask?.startsWith('asset:') && remap.has(el.mask.slice(6))) el.mask = 'asset:' + remap.get(el.mask.slice(6))
      if (el.filterOrig?.startsWith('asset:') && remap.has(el.filterOrig.slice(6))) el.filterOrig = 'asset:' + remap.get(el.filterOrig.slice(6))
    }
    const a = (el as { asset?: string }).asset
    if (typeof a === 'string' && remap.has(a)) (el as { asset?: string }).asset = remap.get(a)
  }
}

export interface HtmlPasteBlock {
  kind: 'text' | 'image'
  html?: string // sanitized inner HTML, text blocks only
  src?: string // a usable image src (data: URI, or a fetched-and-inlined one), image blocks only
  alt?: string // the source <img alt>, image blocks only
  from?: string // the image's own http(s) address, when it came from the web (citation)
}

const HTML_PASTE_BLOCK_TAGS = new Set(['p', 'div', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'img'])

/** Walks a parsed HTML fragment's own body in document order, collecting one
 *  entry per meaningful block-level node (or <img>) — deliberately simple
 *  compared to bentopaste.js's own version (no heading-level tracking, no
 *  empty-paragraph position-preserving safety net): this is for a handful of
 *  images/paragraphs landing on the current slide, not reconstructing a
 *  long, faithfully-ordered multi-slide document. */
function collectHtmlPasteNodes(root: HTMLElement): HTMLElement[] {
  const out: HTMLElement[] = []
  const walk = (node: Element) => {
    for (const child of Array.from(node.children)) {
      const tag = child.tagName.toLowerCase()
      if (tag === 'img') { out.push(child as HTMLElement); continue }
      if (HTML_PASTE_BLOCK_TAGS.has(tag) && (child.textContent ?? '').trim()) { out.push(child as HTMLElement); continue }
      walk(child) // not a block itself (e.g. a wrapping <span>/<article>) — look inside it instead
    }
  }
  walk(root)
  return out
}

function sanitizeInlineHtml(el: HTMLElement): string {
  // Keep only plain inline formatting a bento text element can actually
  // render — strip everything else (styles, classes, data attributes,
  // nested block structure) down to its own text content, bold/italic kept.
  const allowed = new Set(['b', 'strong', 'i', 'em', 'br'])
  const clean = (node: Node): string =>
    Array.from(node.childNodes).map((n) => {
      if (n.nodeType === Node.TEXT_NODE) return (n.textContent ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      if (n.nodeType !== Node.ELEMENT_NODE) return ''
      const tag = (n as Element).tagName.toLowerCase()
      const inner = clean(n)
      return allowed.has(tag) ? `<${tag}>${inner}</${tag}>` : inner
    }).join('')
  return clean(el).trim()
}

async function resolveImageSrc(src: string): Promise<string | null> {
  const { maxDim, quality } = imageDownscaleParams()
  if (src.startsWith('data:')) return downscaleImageDataUrl(src, maxDim, quality)
  if (!/^https?:\/\//.test(src)) return null
  // directly where CORS allows, else through the host's/Moodle's image proxy
  // (webimage.ts); without a proxy, blocked images are skipped rather than left broken
  const dataUrl = await fetchWebImage(src)
  return dataUrl ? downscaleImageDataUrl(dataUrl, maxDim, quality) : null
}

/** Parses a paste event's own text/html into a flat list of usable blocks —
 *  images resolved to a real, directly-usable src (data: URI as-is, an
 *  http(s) URL fetched and inlined where CORS allows it), everything else
 *  reduced to plain inline-formatted text. Async because image resolution
 *  is; caller is responsible for having already called ev.preventDefault()
 *  synchronously before awaiting this. */
export async function parseHtmlPaste(html: string): Promise<HtmlPasteBlock[]> {
  const doc = new DOMParser().parseFromString(html, 'text/html')
  if (!doc.body) return []
  const nodes = collectHtmlPasteNodes(doc.body)
  const blocks: HtmlPasteBlock[] = []
  for (const node of nodes) {
    if (node.tagName.toLowerCase() === 'img') {
      const src = node.getAttribute('src')
      if (!src) continue
      const resolved = await resolveImageSrc(src)
      const alt = (node.getAttribute('alt') ?? '').trim()
      if (resolved) blocks.push({ kind: 'image', src: resolved, ...(alt ? { alt } : {}), ...(/^https?:\/\//.test(src) ? { from: src } : {}) })
      continue
    }
    const inner = sanitizeInlineHtml(node)
    if (inner) blocks.push({ kind: 'text', html: inner })
  }
  return blocks
}


const MAX_PASTE_ROWS = 200
const MAX_PASTE_COLS = 30

/**
 * A copied spreadsheet range (Excel, LibreOffice Calc, Google Sheets,
 * Numbers) as rows of plain cell text — or null when the clipboard is not
 * one. Excel also puts a PICTURE of the range on the clipboard, so this has
 * to be asked BEFORE the image paste path, or every range lands as a
 * screenshot.
 *
 * The HTML <table> wins over the tab-separated plain text: it keeps empty
 * cells and merged cells (expanded by colspan) where TSV collapses quoting.
 * A web page that merely CONTAINS a table (an article with a data box) is
 * not a range: the table must carry nearly all of the pasted text.
 */
export function parseSpreadsheetPaste(html: string, text: string): string[][] | null {
  const clean = (s: string) => s.replace(/\s+/g, ' ').trim()
  const shaped = (grid: string[][]) => {
    const rows = grid.filter((r) => r.some((c) => c !== '')).slice(0, MAX_PASTE_ROWS).map((r) => r.slice(0, MAX_PASTE_COLS))
    return rows.length >= 2 && rows.some((r) => r.length >= 2) ? rows : null
  }
  if (html && /<table[\s>]/i.test(html)) {
    const doc = new DOMParser().parseFromString(html, 'text/html')
    const table = doc.querySelector('table')
    if (table) {
      const all = clean(doc.body?.textContent ?? '')
      const inTable = clean(table.textContent ?? '')
      if (all.length === 0 || inTable.length / all.length >= 0.9) {
        const grid: string[][] = []
        for (const tr of Array.from(table.querySelectorAll('tr'))) {
          const row: string[] = []
          for (const cell of Array.from(tr.querySelectorAll('td,th'))) {
            row.push(clean(cell.textContent ?? ''))
            const span = Math.min(MAX_PASTE_COLS, parseInt(cell.getAttribute('colspan') ?? '1', 10) || 1)
            for (let i = 1; i < span; i++) row.push('')
          }
          grid.push(row)
        }
        const got = shaped(grid)
        if (got) return got
      }
    }
  }
  if (text && text.includes('\t')) {
    const lines = text.replace(/\r\n?/g, '\n').replace(/\n+$/, '').split('\n')
    if (lines.length >= 2 && lines.filter((l) => l.includes('\t')).length >= Math.ceil(lines.length / 2)) {
      return shaped(lines.map((l) => l.split('\t').map((c) => clean(c.replace(/^"(.*)"$/s, '$1').replace(/""/g, '"')))))
    }
  }
  return null
}

export function insertElements(payload: ClipPayload, doc: BentoDoc, slide: Slide): SlideElement[] {
  const remap = mergeAssets(payload, doc)
  mergeFonts(payload, doc, remap)
  const els: SlideElement[] = (payload.elements ?? []).map((e) => ({
    ...(JSON.parse(JSON.stringify(e)) as SlideElement),
    id: uid(e.type[0]),
    x: (e.x ?? 0) + 20, y: (e.y ?? 0) + 20,
  }))
  rewriteRefs(els, remap)
  slide.elements.push(...els)
  return els
}

/** Insert pasted slides at `at` with fresh slide ids; merge assets + fonts. */
export function insertSlides(payload: ClipPayload, doc: BentoDoc, at: number): Slide[] {
  const remap = mergeAssets(payload, doc)
  mergeFonts(payload, doc, remap)
  const slides: Slide[] = (payload.slides ?? []).map((s) => {
    const copy = JSON.parse(JSON.stringify(s)) as Slide
    copy.id = uid('slide')
    if (copy.stateOf) delete copy.stateOf // a pasted state becomes a normal slide
    rewriteRefs(copy.elements, remap)
    return copy
  })
  doc.slides.splice(at, 0, ...slides)
  return slides
}
