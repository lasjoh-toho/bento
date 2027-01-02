// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// Boot sequence. Order matters: capture the pristine document BEFORE any DOM
// mutation — the captured copy is what gets re-serialized on save.

import { kiosk } from './kiosk' // first: marks an unattended page before anything paints
import './styles.css'
import { anim } from './anim'
import { configureApp, appConfig } from '../../kernel/src/app.ts'
import { startTheme } from '../../kernel/src/theme.ts'
import {
  capturePristine, readEmbeddedDoc, serializeFile, serializeAuto, downloadFile,
  suggestedFileName, parseEnvelope, decryptEnvelope, setEncryptionPassword,
  registerPreview,
} from './save'
import { buildSlidePreview } from './preview'
import { APP_VERSION, checkForUpdates, buildUpdatedFile, applyUpdate } from './update'
import { i18nApi, t, applyDirection } from './i18n'
import { parseDoc, type BentoDoc, type TextElement } from './model'
import { validateDoc, type ValidateOpts } from './validate'
import { measureText, measureElement, type TextMeasureSpec } from './measure'
import { starterDoc } from './starterdeck'
import { injectFonts } from './fonts'
import { Store } from './store'
import { Editor } from './editor/editor'
import { moodleConfig, takeUnsavedMoodleDoc } from './editor/moodle'
import { hostConfig } from './editor/host'
import { setMathExtensions } from './render'
import { playlistConfig } from './editor/playlist'
import { startPresentation } from './present'
import { SyncSession } from './sync/session'
import { onlineTransport, startSharing, stopSharing } from './sync/online'

// Tell the kernel who this app is — must precede any kernel module use
// (window title suffix, save-picker label, update manifest + its `app` check).
configureApp({
  appId: 'bento-slides',
  appName: 'bento/slides',
  manifestUrl: 'https://bento.page/releases/slides/manifest.json',
})

// Every save writes a static rendering of page one into the shell, so file
// managers thumbnail the deck instead of the boot splash (src/preview.ts).
// Registered before capturePristine only for tidiness — nothing serializes
// this early — but it must be registered before the first save.
registerPreview((doc) => buildSlidePreview(doc as BentoDoc))

capturePristine()

// Chemistry and structural formulas in math, when the host offers them (render.ts, loaded on first use)
setMathExtensions(hostConfig?.mathExtensions)

// Theme: after capturePristine, before the first paint.
//
// AFTER, because capturePristine clones the LIVE document and saves
// re-serialize that clone — so `data-theme` and `color-scheme` on <html> must
// not exist yet, or a viewer's preference would travel inside every file they
// save. Same rule applyDirection follows two lines below for dir/lang.
//
// BEFORE the paint, because applying it later renders the interface light and
// then flips it, which reads as a bug rather than a preference. Nothing here
// lays anything out — it sets two attributes on the root element.
startTheme()

// Chrome direction follows the VIEWER's language (Arabic/Hebrew/… get an RTL
// interface). Deliberately AFTER capturePristine: saves re-serialize the
// pristine clone, so the dir/lang attributes never reach a saved file — the
// same viewer-scoped rule as 'bento-lang' and reduced motion. The DOCUMENT
// never mirrors; styles.css pins every slide surface back to direction: ltr.
applyDirection()

// --- boot gates: password-encrypted files, read-only player files -----------

const embedded = readEmbeddedDoc()
const envelope = embedded ? parseEnvelope(embedded) : null
if (envelope) {
  void passwordGate()
} else {
  void bootNonEncrypted(embedded)
}

async function bootNonEncrypted(embedded: string | null) {
  const handoffJson = moodleConfig?.deckid ? await takeUnsavedMoodleDoc(moodleConfig.deckid) : null
  const handoffDoc = handoffJson ? parseDoc(handoffJson) : null
  if (handoffDoc) { bootWith(handoffDoc); return }
  const doc = embedded ? parseDoc(embedded) : null
  if (doc) { bootWith(doc); return }
  // A file that CARRIES a document (or any page Moodle served for a real
  // activity) must never silently become the demo deck: the person would be
  // looking at the wrong content, and one Save would overwrite their real
  // presentation with it. Say what went wrong and keep the data reachable.
  // Only a genuinely empty, standalone shell opens the demo.
  if (embedded || moodleConfig || hostConfig) { unreadableDocument(embedded ?? '', handoffJson); return }
  bootWith(starterDoc())
}

/** Why a document could not be read — the JSON error with a bit of context
 *  around its position, or which required part is missing. */
function whyUnreadable(text: string): string {
  if (!text.trim()) return t('The page arrived without any presentation data.')
  try {
    const d = JSON.parse(text)
    if (!d || typeof d !== 'object') return t('The data is not a presentation (a {type} instead of an object).', { type: typeof d })
    if (d.format !== 'bento/slides') return t('The data is not a bento/slides presentation (format: {f}).', { f: String(d.format) })
    if (!Array.isArray(d.slides) || !d.slides.length) return t('The presentation contains no slides.')
    return t('Unknown reason.')
  } catch (e) {
    const msg = (e as Error).message
    const m = /position (\d+)/.exec(msg)
    const at = m ? parseInt(m[1], 10) : -1
    const near = at >= 0 ? ' — …' + text.slice(Math.max(0, at - 40), at + 40).replace(/\s+/g, ' ') + '…' : ''
    return t('The data is not valid JSON: {msg}', { msg }) + near
  }
}

function unreadableDocument(embedded: string, handoffJson: string | null) {
  const reason = whyUnreadable(embedded)
  console.error('[bento/boot] the document could not be read — not opening the demo deck in its place.', {
    reason, embeddedLength: embedded.length, embeddedStart: embedded.slice(0, 200), moodle: !!moodleConfig,
    handoffLength: handoffJson?.length ?? 0,
  })
  document.getElementById('bento-splash')?.remove()
  const card = document.createElement('div')
  card.className = 'ed-player'
  card.innerHTML =
    `<div class="ed-playercard"><h1>${t('This presentation could not be opened')}</h1>` +
    `<p>${t('Bento could not read the presentation data, so it is not showing anything rather than the wrong content. Nothing has been changed or saved.')}</p>` +
    `<p class="ed-unreadable-why"></p>` +
    (embedded.trim() ? `<button class="ed-playgo">⤓&nbsp; ${t('Download the raw data')}</button>` : '') +
    `</div>`
  card.querySelector('.ed-unreadable-why')!.textContent = reason + ` (${embedded.length.toLocaleString()} ${t('characters')})`
  card.querySelector('.ed-playgo')?.addEventListener('click', () => {
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob([embedded], { type: 'application/json' }))
    a.download = 'bento-document-raw.json'
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 5000)
  })
  document.body.appendChild(card)
}

/** Encrypted file: ask for the password (looping on failure), then boot. */
async function passwordGate() {
  const gate = document.createElement('div')
  gate.className = 'ed-pwgate'
  gate.innerHTML =
    `<div class="ed-pwcard"><div class="ed-pwmark">🔒</div>` +
    `<h1>${t('This file is encrypted.')}</h1>` +
    `<p>${t('Enter password to open this deck')}</p>` +
    `<input type="password" autocomplete="current-password">` +
    `<button>${t('Unlock')}</button><div class="ed-pwerr"></div></div>`
  document.body.appendChild(gate)
  document.getElementById('bento-splash')?.remove()
  const input = gate.querySelector('input')!
  const button = gate.querySelector('button')!
  const err = gate.querySelector<HTMLElement>('.ed-pwerr')!
  const tryUnlock = async () => {
    const pass = input.value
    if (!pass) return
    button.setAttribute('disabled', '')
    const json = await decryptEnvelope(envelope!, pass)
    button.removeAttribute('disabled')
    if (json === null) {
      err.textContent = t('Wrong password — try again')
      input.select()
      return
    }
    const doc = parseDoc(json)
    if (!doc) {
      err.textContent = t('Wrong password — try again')
      return
    }
    setEncryptionPassword(pass) // saves + updates keep writing encrypted
    gate.remove()
    bootWith(doc)
  }
  button.addEventListener('click', () => void tryUnlock())
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') void tryUnlock()
  })
  input.focus()
}

function bootWith(doc: BentoDoc) {
  if (doc.readonly) playerMode(doc)
  else editorMode(doc)
}

/**
 * Read-only files are PLAYER files: they open straight into the show and
 * never expose the editor. Leaving the presentation lands on a minimal card.
 */
function playerMode(doc: BentoDoc) {
  document.title = `${doc.title} — ${appConfig().appName}`
  if (doc.fonts?.length) injectFonts(doc)
  document.getElementById('bento-splash')?.remove()
  // Autostart's own default depends on context — see this variable's own
  // definition below for the full reasoning (standalone file vs.
  // Moodle-embedded view). The URL options themselves: kiosk.ts.
  const explicitStartScreen = kiosk.startScreen
  const explicitAutostart = kiosk.autostart
  // A genuinely standalone file (no Moodle embedding at all — moodleConfig
  // absent) defaults to autostart: a bare .bento.html link is inherently
  // kiosk-ready. Embedded within Moodle (view.php/submission.php render
  // every regular student-facing activity view through this exact same
  // playerMode too), the existing click-to-present splash card stays the
  // default, completely unaffected by this — only an explicit
  // ?autostart/?kiosk param overrides that, for anyone who genuinely wants
  // a Moodle-hosted activity to behave like a kiosk too.
  const autostart = explicitStartScreen ? false : explicitAutostart ? true : !moodleConfig
  const loop = kiosk.loop
  const card = document.createElement('div')
  card.className = 'ed-player'
  card.innerHTML =
    `<div class="ed-playercard"><h1>${doc.title.replace(/</g, '&lt;')}</h1>` +
    `<p>${t('This is a presentation package — view and present only.')}</p>` +
    `<button class="ed-playgo">▶&nbsp; ${t('Present')}</button>` +
    `<button class="ed-playcopy">⤓&nbsp; ${t('Save a copy')}</button></div>`
  document.body.appendChild(card)
  const start = () => {
    card.style.display = 'none'
    const playlist = moodleConfig?.playlist ?? playlistConfig?.items ?? []
    let playlistPos = -1 // -1 = still on the original document itself
    let session: ReturnType<typeof startPresentation>
    const startOne = (d: BentoDoc, startIndex: number, opts: { fullscreen?: boolean } = {}) => {
      session = startPresentation(d, startIndex, () => {
        card.style.display = ''
      }, {
        fullscreen: false,
        ...opts,
        autoAdvanceMs: kiosk.intervalMs,
        loop,
        exitInsteadOfEndScreen: autostart,
        onReachedEnd: playlist.length ? () => {
          playlistPos = (playlistPos + 1) % playlist.length
          const oldSession = session
          const spinner = document.createElement('div')
          spinner.className = 'bento-playlist-loading'
          spinner.innerHTML = '<div class="bento-spinner"></div>'
          document.body.appendChild(spinner)
          fetch(playlist[playlistPos].url)
            .then((res) => res.json())
            .then((nextDoc: BentoDoc) => {
              startOne(nextDoc, 0)
              void session.fullscreenReady.then(() => oldSession.exit({ keepFullscreen: true }))
            })
            .catch((e) => {
              console.error('[bento/present] failed to load next in playlist:', e)
            })
            .finally(() => spinner.remove())
        } : undefined,
      })
    }
    startOne(doc, 0)
  }
  card.querySelector('.ed-playgo')!.addEventListener('click', start)
  card.querySelector('.ed-playcopy')!.addEventListener('click', () => {
    void serializeAuto(doc).then((html) => downloadFile(html, suggestedFileName(doc)))
  })
  ;(window as any).bento = { format: doc.format, doc, readonly: true }
  if (autostart) start()
}

function editorMode(doc: BentoDoc) {

// Inside Moodle, a document must never carry live-collab credentials it
// didn't ask for. SyncSession auto-joins a relay on open whenever the
// document it's constructed from already has collab creds (bornWithCollab —
// see sync/session.ts) — mod_bento's own documents are single-editor-at-a-
// time database rows, saved explicitly via mod_bento_save_document, and had
// been silently picking up creds the very first time any activity was ever
// opened (SyncSession mints them for any doc that doesn't already have
// some), which every save then persisted into Moodle's own database row.
// The next open — another tab, another browser, another person's session —
// reconnected to that relay and started receiving whatever unsaved edits
// were live elsewhere: the deck would show last-saved content for a moment,
// then visibly "catch up" as the relay state arrived, reading exactly like
// a broken save even though the database row itself was never touched by
// any of it. Stripped here, before the Store exists, so this is just the
// document's own starting state rather than a tracked edit (nothing to undo
// back to a "with stale collab creds" state) — this does NOT disable
// sharing itself: a teacher can still click "Share" to co-edit live with a
// colleague on purpose (see where SyncSession gets created, further down
// this function) — it only stops that from ever happening automatically
// purely because a document happened to carry old creds.
// a hosting web app (host.ts) is in the same position: its server row is the truth
if ((moodleConfig || hostConfig) && doc.collab) delete doc.collab

document.title = `${doc.title} — ${appConfig().appName}`

// Embedded fonts: register @font-face rules from the asset table so text
// elements can use bundled families in the editor, presenter and thumbnails.
if (doc.fonts?.length) injectFonts(doc)

const store = new Store(doc)
const editor = new Editor(document.getElementById('app')!, store)

// Live collaboration (bento-sync): same-machine tabs sync automatically over
// BroadcastChannel; the online relay transport joins via the Share UI.
//
// Session creation stays normal here even inside Moodle — the fix for the
// unwanted auto-reconnect bug lives entirely in the doc.collab strip right
// above, before the Store even exists. SyncSession only auto-joins a relay
// when the document it's constructed FROM already carries collab creds
// (bornWithCollab, in sync/session.ts) — since those are now always gone by
// the time this runs, that path is never taken. Explicitly clicking "Share"
// still works normally (a teacher co-editing live with a colleague is a
// real, deliberate use case) — it just never happens automatically anymore
// purely because a document was opened.
const session = new SyncSession(store)
editor.connectSync(session)

// Opening a link ending in #present starts the show immediately — no
// gate/overlay needed here anymore, since present() now defaults to a
// windowed view (no immediate requestFullscreen() call at all; the
// corner fullscreen button in present.ts's own overlay is the reliable,
// always-a-genuinely-fresh-gesture way into fullscreen, whenever the
// person actually clicks it).
if (location.hash === '#present' || kiosk.unattended) editor.present(true, false, { autoAdvanceMs: kiosk.intervalMs, loop: kiosk.loop })

// Dismiss the boot splash (inline in index.html so it paints before this
// bundle parses). Hold it briefly so the assemble animation reads as a
// brand moment instead of a flicker; the pristine capture ran before this,
// so saved files keep the splash for their own next boot.
{
  const splash = document.getElementById('bento-splash')
  if (splash) {
    const wait = Math.max(0, 1250 - performance.now())
    setTimeout(() => {
      splash.classList.add('done')
      setTimeout(() => splash.remove(), 550)
    }, wait)
  }
}

// Small scripting surface for tooling and automation: read/replace the
// document model and serialize the full .bento.html file.
;(window as any).bento = {
  format: doc.format,
  get doc() {
    return store.doc
  },
  serialize: () => {
    session.stampInto(store.doc)
    return serializeFile(store.doc)
  },
  undo: () => store.undo(),
  /** Bildfilter settings for an image element (default: the selected one); also used by a host context menu */
  openImageFilter: (elId?: string) => editor.openImageFilter(elId),
  /** Human-readable summary of an image's filter ('' if none), e.g. for a context menu entry */
  imageFilterOf: (elId: string) => {
    const el = store.element(elId)
    return el && el.type === 'image' && el.filter ? { filter: el.filter, text: window.AgBildfilter?.describe(el.filter) ?? '' } : null
  },
  redo: () => store.redo(),
  get selection() {
    return store.selection.slice()
  },
  /** animation engine, exposed for scripting/diagnostics */
  anim,
  /** i18n: t/locale/setLocale/choices — setLocale('x-pseudo') audits the sweep */
  i18n: i18nApi,
  /** live-collaboration session: actor id, connected peers, force a diff-flush */
  sync: {
    get actor() {
      return session.actor
    },
    peers: () => session.peers(),
    flush: () => session.flush(),
    transports: () => session.transportKinds,
    /** start an online session (mints doc.collab, connects the relay) */
    share: () => {
      void startSharing(session, store)
      return store.doc.collab
    },
    unshare: () => stopSharing(session, store),
    online: () => onlineTransport()?.status ?? 'off',
  },
  /**
   * AI/tooling round-trip: replace the whole document from a JSON string
   * (the contents of #bento-doc). Validates via parseDoc; returns false and
   * changes nothing on invalid input. Undoable in the editor.
   */
  loadDoc(json: string): boolean {
    const next = parseDoc(json)
    if (!next) return false
    store.replaceDoc(next)
    return true
  },
  /**
   * Report what the runtime would otherwise swallow: unknown keys, text that
   * overflows its box, elements off the canvas, effects that can never run,
   * broken links and asset refs, chart options charts-lite ignores. Read-only
   * — it never changes the document. Pass a doc to check one you have not
   * loaded; defaults to the open one.
   */
  validate(target?: BentoDoc, opts?: ValidateOpts) {
    return validateDoc(target ?? store.doc, opts)
  },
  /**
   * How tall does this text need to be? The format is absolute pixels, so
   * without a screen the height of a string is a guess — this answers it by
   * rendering through the real renderer.
   *
   * Pass an element id to measure one that exists, or a spec
   * ({html, w, fontSize, …}) to size text BEFORE creating the element, which
   * is the point: an agent can lay a slide out correctly the first time
   * instead of writing it, checking, and correcting.
   *
   * Returns {height, width, lines} — plus {fits, overflow} when you supply `h`.
   */
  measure(target: string | TextMeasureSpec, opts?: { doc?: BentoDoc }) {
    const doc = opts?.doc ?? store.doc
    if (typeof target !== 'string') return measureText(target, doc)
    for (const s of doc.slides) {
      const el = s.elements.find((e) => e.id === target && e.type === 'text')
      if (el) return measureElement(el as TextElement, doc)
    }
    return null
  },
  /**
   * Self-update surface (all user/tooling-initiated, never automatic):
   * check() fetches + signature-verifies the release manifest; build()
   * returns the updated file's html (this doc inside the new shell);
   * apply() downloads it. check(url) accepts an override for testing.
   */
  updates: {
    version: APP_VERSION,
    check: (url?: string) => checkForUpdates(url),
    build: (release: any) => {
      session.stampInto(store.doc)
      return buildUpdatedFile(release, store.doc)
    },
    apply: (release: any) => {
      session.stampInto(store.doc)
      return applyUpdate(release, store.doc)
    },
  },
  /**
   * Flat list of every review comment thread — the entry point for tooling
   * and AI agents processing the deck ("fix everything people flagged"):
   * each item carries the slide, a typed anchor (element / point / slide),
   * author, text, replies and resolved state.
   */
  comments() {
    return store.doc.slides.flatMap((s, slideIndex) =>
      (s.comments ?? []).map((c) => ({
        slideId: s.id,
        slideIndex,
        id: c.id,
        anchor: c.elementId
          ? { type: 'element' as const, elementId: c.elementId }
          : typeof c.x === 'number'
            ? { type: 'point' as const, x: c.x, y: c.y }
            : { type: 'slide' as const },
        author: c.author,
        at: c.at,
        text: c.text,
        replies: c.replies ?? [],
        resolved: !!c.resolved,
      })),
    )
  },
}

} // editorMode
