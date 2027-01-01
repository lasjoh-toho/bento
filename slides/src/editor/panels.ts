// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
// Right-hand properties panel. Shows slide properties when nothing is
// selected, element properties otherwise. Bursts of 'input' events collapse
// into a single undo checkpoint.

import type { Store } from '../store'
import type { SlideCanvas } from './canvas'
import { bakeImagePermanent } from './imagemask'
import { MEDIA_EMBED_BUDGET, applyChartPalette, chartOptionFromTable, dataUriByteSize, defaultChart, defaultText, formatBytesMB, internAsset, isWebUrl, morphKey, tableStyleFor, uid, type ChartElement, type Citation, type GradientFill, type ImageElement, type LineEnding, type LongReadBlock, type MediaElement, type ShapeElement, type ShapeKind, type Slide, type SlideElement, type TableElement, type TextElement, type TransitionKind } from '../model'
import { resolveAsset } from '../render'
import { measureElement, fitFontSizeToBox } from '../measure'
import { isMacOS } from '../screens'
import { CHART_PRESETS } from '../charts'
import { FONT_CHOICES, firstFamily, injectFonts } from '../fonts'
import { DATE_PRESETS, TIME_PRESETS, OTHER_FIELDS, formatDate } from '../datefmt'
import { applyShrunk, assetEntries, deleteAsset, downloadAsset, isFontMime, isImageMime, openMediaLightbox, shrinkPreview } from './medialightbox'
import { ICONS } from '../icons'
import { openMorphView } from './morphview'
import { FormatPainter } from './formatpainter'
import { t } from '../i18n'
import { lsJson, lsSet } from '../../../kernel/src/storage.ts'

// Hover help for panel rows, keyed by the RAW English label (translated at
// render). A missing entry means no tooltip — better silence than an echo.
// i18n NOTE: both the keys (row labels) and the values here reach t() as
// VARIABLES — literal-extraction sweeps must treat this table as in-use
// catalog keys, never prune them.
/**
 * Sentinel <option> value for "clear the morph override". Safe against
 * collision with a real morph key by construction: setMorphId strips anything
 * outside [A-Za-z0-9._-], so no stored morphId can ever contain '#'.
 */
const UNPAIR = '#unpair'

const ROW_TIPS: Record<string, string> = {
  'Autoplay': 'Runs only while presenting; browsers require "muted" for video to autoplay.',
  'Rand verschieben (px)': 'Weicher Übergang am Rand statt hartem Ausschnitt — wirkt erst beim Übernehmen, die Vorschau beim Malen bleibt scharf. Legt fest, wo dieser Übergang ansetzt: positiv erweitert die freigestellte Fläche zuerst (schützt feine Details am Motivrand, kann einen schmalen Saum des alten Hintergrunds mit einschließen), negativ verkleinert sie zuerst (entfernt einen Hintergrundsaum sicher, kann feine Motivkanten kappen).',
  'Schriftfarbe für alle Texte': 'Wirkt nur auf Textelemente (nicht Formen/Bilder); ein bestehender Farbverlauf im Text wird dabei entfernt.',
  'Auf Abschlussfolie zeigen': 'Zeigt die automatisch gesammelten Quellenangaben (siehe oben) auf dem „Ende der Präsentation"-Bildschirm — unabhängig davon, ob „Quellenverzeichnis aktualisieren" je geklickt wurde.',
  'Anwenden auf': 'Bei "next": wird auf jede Folie angewendet, die du jetzt auswählst — so lange, bis du "Anwenden auf" wieder änderst.',
  'Anmerkungsoptionen': 'Zeigt im Präsentationsmodus einen Stift-Umschalter — zum Anschreiben auf einem Touch-/Stylus-Display. Striche und Begriffe lassen sich dort auch dauerhaft speichern (siehe Speichern-Symbol in der Werkzeugleiste).',
  'Folie ausblenden': 'Wird beim Präsentieren übersprungen (zählt auch nicht mit) — bleibt hier zum Bearbeiten normal erreichbar.',
  'Page size': 'Deck-wide slide size. Elements keep their positions — changing size reframes the canvas, never rescales your art.',
  'Width': 'Custom slide width in pixels',
  'Height': 'Custom slide height in pixels',
  'Slide number': 'Deck-wide. Show the slide counter to the audience while presenting.',
  'Progress bar': 'Deck-wide. Show the thin progress bar along the bottom while presenting.',
  'Corner arrows': 'Deck-wide. Reveal’s own navigation arrows. Off by default — links and keys already navigate.',
  'Background': 'This slide’s background colour',
  'Transition': 'How this slide enters. Morph animates elements that appear on both this slide and the previous one (copy a slide, then move things around).',
  'Name': 'A friendly name for this slide — shown in link pickers and state badges',
  'Hover': 'What hovering does while presenting: reveal swaps content sets; focus-group dims the other groups',
  'Hover dim': 'How strongly the non-hovered groups fade (focus-group mode)',
  'Default set': 'The hover set everyone sees before any hover happens',
  'Preview set': 'Which hover set to show on the canvas while you edit. While presenting, hovering an element whose group matches a set name shows that set.',
  'Role': 'What this text IS in a layout (title, body…) — applying a layout matches elements by role',
  'Shadow': 'Drop-shadow presets — the shadow follows the element’s real shape, corners and transparency',
  'Color': 'Colour with opacity — pick with the swatch, the % field is how opaque it is',
  'Enter': 'Entrance animation when the slide appears (plays on non-morph entries; equal order = together)',
  'Enter secs': 'How long the entrance takes, in seconds',
  'Schritt': 'Versteckt bis zum n-ten Weiter-Klick auf dieser Folie (0 = erscheint mit der Folie). Die eigene Eintritts-Animation läuft dann, sonst eine einfache Einblendung.',
  'Count up': 'Numbers in this text count up from zero when the slide enters',
  'Ambient': 'Continuous motion while the slide is on screen — Ken Burns drift or zoom',
  'Zoom': 'Ken Burns direction — drift, settle out, or settle in',
  'Zoom %': 'How far the Ken Burns zoom travels',
  'Zoom secs': 'How long one Ken Burns pass takes',
  // 'Loop animation' — NOT 'Loop': the media panel's playback toggle owns that
  // word, and one key cannot mean both (a language must pick one and be wrong
  // in the other place).
  'Loop animation': 'A repeating animation: marching dashes along strokes, or motion along a drawn path',
  'Loop secs': 'Seconds per lap of the loop',
  'Path': 'The motion path — edit it as draggable points on the canvas',
  'Lap easing': 'Tempo across one lap — ease-in-out dwells at the ends, linear is constant',
  'Show on hover': 'Puts this element in a hover set — visible only while that set is active',
  'Group': 'Presentation group — with focus-group hover, the other groups dim',
  'Link to': 'Clicking this element during the show jumps to the chosen slide',
  'Web-Link': 'Klick auf dieses Element während der Präsentation öffnet diese Webseite in einem neuen Tab (nur https://)',
  'Font': 'Typeface for this text',
  'Size (pt)': 'Font size in points',
  'Weight': 'Font weight — 400 regular, 700 bold',
  'Align': 'Horizontal text alignment',
  '↕ Ausrichtung': 'Vertical alignment inside the box',
  'Line height': 'Line spacing as a multiple of the font size',
  'Laufweite': 'Letter spacing, in pixels — applies to the selection if you\'ve highlighted characters, otherwise the whole text box',
  'Fill style': 'Solid colour or a linear gradient',
  'Fill': 'Fill colour with opacity — for lines this IS the line colour',
  'Grad. angle': 'Gradient direction in degrees (CSS convention: 0° points up)',
  'Stroke': 'Outline colour',
  'Stroke width': 'Outline thickness in pixels',
  'Line style': 'Solid, dashed or dotted stroke',
  'Start tip': 'Decoration at the line’s start — arrow, dot or bar',
  'End tip': 'Decoration at the line’s end — arrow, dot or bar',
  'Corner radius': 'How rounded the corners are, in pixels',
  'Type': 'Chart type — switching bar⇄pie animates the data across',
  'Legend': 'Show the series legend above the chart',
  'Second axis': 'Adds a right-hand value axis — assign series to it in the list below',
  'Header row': 'Style the first row as a header',
  'Preset': 'Quick table looks — Lined, Zebra, Boxed, Minimal',
  'Header fill': 'Header row background colour',
  'Header text': 'Header row text colour',
  'Text': 'Table text colour',
  'Grid lines': 'Colour of the lines between cells',
  'Fit': 'How the media fills its box — cover crops to fill, contain letterboxes. Ignored while a crop is set — reset the crop to use it again.',
  'URL': 'Link a hosted file instead of embedding — keeps the deck small',
  'Poster': 'Preview image shown before the video plays',
  'State of': 'Makes this slide a hidden state of another — reached by clicked links, skipped by arrow keys',
}

/**
 * Fill-style options: the stored model words are 'solid'/'gradient', only the
 * LABEL is localised. 'solid' here is a solid COLOUR, which in many languages
 * is a different word from the 'solid' LINE style further down (Swedish:
 * enfärgad vs heldragen) — so it gets its own catalog key rather than sharing
 * one that must be wrong in one of the two places.
 *
 * A function, not a const: t() in a module-level const freezes the English at
 * import time.
 */
const fillStyles = (): Array<[string, string]> =>
  [['solid', t('solid colour')], ['gradient', t('gradient')]]

export class PropsPanel {
  private burst = false

  /** Starts collapsed — the layer list can get long and isn't what most
   *  editing sessions need open by default; the user's own expand/collapse
   *  choice persists for the rest of this panel's lifetime (i.e. until the
   *  file is reopened), same as the crop/mask "what's currently shown"
   *  flags below. */
  private layersCollapsed = true
  /** The anchor for Shift-click range-select in the Ebenen list — the
   *  last row clicked with no modifier key held. */
  private layersRangeAnchorId: string | null = null

  /** Which image element currently shows the Cancel/Apply crop controls in
   *  this panel (the interactive geometry itself — drag to pan, slider to
   *  zoom — lives on the canvas now; see canvas.ts's startCrop/commitCrop/
   *  cancelCrop and imagecrop.ts). Purely a "what does this panel render"
   *  flag; not doc state. */
  private cropElId: string | null = null
  private painter!: FormatPainter
  /** Same idea as cropElId, for the "Freistellen…" (cutout/erase) mode. */
  private maskElId: string | null = null
  private maskTool: 'wand' | 'eraser' | 'box' | 'ellipse' = 'eraser'
  private maskBrushSize = 40
  private maskTolerance = 2
  private maskFeather = 0
  private maskExpand = 0
  /** "Farben" section scope selector — which slide(s) the next color pick
   *  applies to. 'next' is one-shot: applied to whichever slide the user
   *  switches to next, then reset to 'slide'. */
  private colorScope: 'slide' | 'all' | 'next' | 'selected' = 'slide'
  private pendingColor: { color?: string; background?: string; backgroundGradient?: GradientFill | null } | null = null

  constructor(
    private host: HTMLElement,
    private store: Store,
    private canvas: SlideCanvas,
    /** Slide ids currently marked in the sidebar (Editor.multiSelectedIds)
     *  — a live getter rather than a value passed once, since the panel
     *  doesn't rebuild every time that selection changes on its own; the
     *  Farben section's "ausgewählte Folien" scope and the bulk Übergang/
     *  Layout controls read this fresh each time they're used. */
    private getMultiSelectedIds: () => Set<string> = () => new Set(),
    /** Opens the sidebar's layout picker in "apply to every selected
     *  slide" mode — that machinery lives in editor.ts, not here. */
    private onOpenLayoutPickerForSelected: (anchor: HTMLElement) => void = () => {},
    /** Opens the current slide's own longRead/Zusatztext editor (where
     *  footnotes actually live — a slide-wide surface, not something this
     *  per-element panel can host directly) — also lives in editor.ts. */
    private onOpenLongReadEditor: () => void = () => {},
    /** "Remove unused media…" — the same action already reachable from the
     *  ⋯ menu, exposed here too since the Assets section (bottom of this
     *  panel) is exactly where someone seeing a large total would look for
     *  it. Actual removal logic lives in editor.ts (removeUnusedMedia()),
     *  not here — same reasoning as onOpenLongReadEditor above. */
    private onRemoveUnusedMedia: () => void = () => {},
  ) {
    // Selection/slide switches always rebuild — the user acted outside the
    // panel, so whatever input was focused is obsolete. Doc mutations respect
    // a focused input (skip + mark stale) and catch up when focus leaves.
    store.on('selection', () => {
      // Acting on something else while crop mode was open abandons it —
      // mirrors clicking away from any other in-progress on-canvas editor.
      if (this.cropElId && !this.store.selection.includes(this.cropElId)) {
        this.canvas.cancelCrop()
        this.cropElId = null
      }
      if (this.maskElId && !this.store.selection.includes(this.maskElId)) {
        this.canvas.cancelMask()
        this.maskElId = null
      }
      this.rebuild(true)
    })
    // after the rebuild listener above: a selection made while the painter is
    // open receives the copied format, and the panel then shows the result
    this.painter = new FormatPainter(store, host)
    store.on('current', () => {
      // Sticky, not one-shot: stays active — reapplying to whichever slide
      // is now current — for as long as the scope stays 'next', so picking
      // through several slides in a row all pick up the same colors. Switch
      // the scope away from 'next' (see the Farben section) to stop.
      if (this.pendingColor && this.colorScope === 'next') {
        const p = this.pendingColor
        this.store.commit(() => {
          const s = this.store.slide
          if (p.color !== undefined) {
            for (const el of s.elements) {
              if (el.type === 'text') { el.color = p.color!; delete el.colorGradient }
            }
          }
          if (p.background !== undefined) s.background = p.background
          if (p.backgroundGradient !== undefined) {
            if (p.backgroundGradient) s.backgroundGradient = p.backgroundGradient
            else delete s.backgroundGradient
          }
        })
      }
      this.rebuild(true)
    })
    store.on('doc', () => this.rebuild())
    this.host.addEventListener('focusout', () => {
      setTimeout(() => {
        if (this.stale && !this.host.matches(':focus-within')) this.rebuild()
      }, 0)
    })
    this.rebuild()
  }

  /** "Quellenverzeichnis aktualisieren" — also the ribbon's Review › Update References */
  updateReferences() {
    const lines: string[] = []
    for (const s of this.store.doc.slides) {
      for (const e of s.elements) {
        if (e.type !== 'image' && e.type !== 'text') continue
        if (!e.citation?.sourceUrl || e.citation.collectInReferences === false) continue
        const parts = [[e.citation.author?.trim(), e.citation.title?.trim()].filter(Boolean).join(', '), e.citation.sourceUrl, e.citation.retrievedAt ? t('abgerufen am {date}', { date: e.citation.retrievedAt }) : '']
        lines.push(parts.filter(Boolean).join(', '))
      }
    }
    if (!lines.length) {
      window.alert(t('Keine Bilder oder Texte mit Quellenangabe im Deck gefunden.'))
      return
    }
    this.edit(() => {
      const slides = this.store.doc.slides
      const last = slides[slides.length - 1]
      if (!last.longRead) last.longRead = { blocks: [] }
      // A stable id (not a fresh uid() each time) marks this as the
      // auto-generated block specifically, so running this again UPDATES
      // it in place rather than appending a second, stale copy.
      const AUTO_ID = 'lr-auto-citations'
      const idx = last.longRead.blocks.findIndex((b) => b.id === AUTO_ID)
      const block: LongReadBlock = { id: AUTO_ID, type: 'references', text: lines.join('\n') }
      if (idx >= 0) last.longRead.blocks[idx] = block
      else last.longRead.blocks.push(block)
    }, true)
    this.rebuild(true)
    window.alert(t('{n} Quellenangabe(n) in den Quellennachweise-Block der letzten Folie übernommen.', { n: String(lines.length) }))
  }

  /** dynamic table of contents on the current slide; `hidden` = the variant before slide 1 */
  insertToc(hidden: boolean) {
    this.edit(() => {
      this.store.slide.elements.push(defaultText({
        x: 300, y: 160, w: 680, h: 400,
        fontSize: 26, align: 'left', valign: 'top', lineHeight: 1.7,
        toc: hidden ? 0 : true, html: '', placeholder: t('Inhaltsverzeichnis (noch keine benannten Folien)'),
      }))
    }, true)
    this.rebuild(true)
  }

  /** ribbon: format painter from the selected element; false = nothing to copy */
  paintFormat(): boolean {
    if (this.painter.active) return this.painter.toggle('')
    const el = this.store.selectedElements[0]
    return !!el && this.painter.toggle(el.id)
  }

  get painting(): boolean {
    return this.painter.active
  }

  private stale = false
  private suppressNextRebuild = false

  /**
   * True only while the user is mid-edit in a control a rebuild would
   * disrupt: typing in text/number fields, or the native color popup.
   * Discrete controls (selects, checkboxes, buttons) commit atomically, so
   * the panel rebuilds the moment they change — structural rows (shadow
   * color, fx options) appear immediately instead of after focus leaves.
   */
  private isActiveEditFocus(): boolean {
    const a = document.activeElement as HTMLElement | null
    if (!a || !this.host.contains(a)) return false
    if (a.tagName === 'TEXTAREA' || a.tagName === 'SELECT' || a.isContentEditable) return true
    if (a.tagName === 'INPUT') {
      const t = (a as HTMLInputElement).type
      return t !== 'checkbox' && t !== 'radio' && t !== 'button'
    }
    return false
  }

  /** checkpoint once per burst of continuous input, commit on change. */
  private edit(mutate: () => void, final: boolean) {
    if (!this.burst) {
      this.store.checkpoint()
      this.burst = true
    }
    mutate()
    this.store.touch()
    if (final) this.burst = false
  }

  rebuild(force = false) {
    if (this.suppressNextRebuild) {
      this.suppressNextRebuild = false
      return
    }
    if (!force && this.isActiveEditFocus()) {
      this.stale = true // don't rip the field out from under the user; catch up on focusout
      return
    }
    this.stale = false
    this.burst = false
    this.host.innerHTML = ''
    this.buildLayersSection()
    // always built; applyAccordion files it with Übergang and Morph (Jo, 17.11.2026)
    this.buildAnimSteps()
    const els = this.store.selectedElements
    if (els.length === 0) this.buildSlidePanel()
    else if (els.length === 1) this.buildElementPanel(els[0])
    else this.buildMultiPanel(els)
    this.applyAccordion()
    this.painter?.afterRebuild()
  }

  /**
   * Ribbon tab the panel follows (Collegare, Wunsch Jo): with the ribbon on, the
   * sections that belong to the active tab come first and open, the rest fold —
   * Animations shows the slide's animation steps, Transitions the slide's
   * transition and Morph, and so on. Folding here is temporary (not persisted).
   */
  private context: string | null = null
  private static CONTEXT: Record<string, string[]> = {
    home: ['Typography', 'Fill & stroke', 'Arrange'],
    insert: ['Source & playback', 'Chart', 'Data', 'Style'],
    design: ['Slide', 'Farben', 'Layout'],
    // Übergänge, Morph und Animationsschritte gehören zusammen (Jo, 17.11.2026):
    // both tabs show all of them, in the same order; the tab's own ones open
    transitions: ['Übergang', 'Morph', '-Animationsschritte', '-Presenting'],
    animations: ['-Übergang', 'Morph', 'Animationsschritte', 'Presenting'],
    show: ['Slideshow', 'Speaker notes'],
    review: ['Speaker notes', 'Referenzen'],
  }

  /**
   * Families of sections (Jo, 17.11.2026: similar sections sit together):
   * the panel is sorted by these ranks, stably, so within a family the build
   * order stays. A section not listed joins the family of the one before it.
   */
  private static RANK: Record<string, number> = {
    'Text': 1, 'Shape': 1, 'Image': 1, 'Diagram': 1, 'Chart': 1, 'Table': 1, 'Audio': 1, 'Video': 1, 'Kamera': 1, 'Position & size': 1, 'Arrange': 1,
    'Typography': 2, 'Fill & stroke': 2, 'Alt text': 2, 'Fit & corners': 2, 'Ausschneiden und Freistellen': 2, 'Bildfilter': 2, 'Series': 2, 'Data': 2, 'Slices': 2,
    'Advanced (JSON)': 2, 'Style': 2, 'Camera': 2, 'Bildausschnitt': 2, 'Auf andere Folie kopieren': 2, 'Source & playback': 2,
    'Slide': 3, 'Farben': 3, 'Layout': 3, 'Effects': 3,
    'Übergang': 4, 'Morph': 4.1, 'Animationsschritte': 4.2, 'Presenting': 4.3,
    'Slideshow': 5, 'Interactivity': 5,
    'Speaker notes': 6, 'Referenzen': 6,
    'Folie exportieren/importieren': 7, 'Medien': 7, 'Oberfläche': 8,
  }

  /** with the ribbon on: show only the active tab's sections (toggle in the panel, remembered) */
  private focusOnly = lsJson<boolean>('bento-panel-focus', true)
  setContext(tab: string | null) {
    if (tab === this.context) return
    this.context = tab
    this.rebuild(true)
  }

  /** Kontextmenü „Zu den Einstellungen“: show, open and scroll to one section,
   *  also when the ribbon tab's focus has hidden it. */
  revealSection(title: string) {
    const h = [...this.host.querySelectorAll<HTMLElement>(':scope > .ed-section')].find((x) => x.textContent === t(title))
    if (!h) return false
    const body = h.nextElementSibling as HTMLElement | null
    h.style.display = ''
    delete h.dataset.focusHidden
    h.classList.remove('closed')
    if (body?.classList.contains('ed-section-body')) body.style.display = ''
    h.scrollIntoView({ block: 'start', behavior: 'smooth' })
    h.classList.add('ed-sec-flash')
    setTimeout(() => h.classList.remove('ed-sec-flash'), 1200)
    return true
  }

  /** Animations tab: everything that moves on this slide, in show order. */
  private buildAnimSteps() {
    const slide = this.store.slide
    this.section(t('Animationsschritte'), 'Alles, was sich auf dieser Folie bewegt, in der Reihenfolge der Präsentation: Schritt 0 erscheint mit der Folie, Schritt 1 beim ersten Klick und so weiter.')
    const moving = slide.elements
      .map((e, i) => ({ e, i }))
      .filter(({ e }) => e.fx && (e.fx.enter || e.fx.step || e.fx.countUp || e.fx.loop || e.fx.ambient))
      .sort((a, b) => (a.e.fx!.step ?? 0) - (b.e.fx!.step ?? 0) || (a.e.fx!.order ?? 0) - (b.e.fx!.order ?? 0) || a.i - b.i)
    if (!moving.length) {
      const p = document.createElement('p')
      p.className = 'ed-hint'
      p.textContent = t('Noch nichts animiert. Element wählen, dann oben unter „Animationen“ einen Effekt.')
      this.host.appendChild(p)
      return
    }
    const list = document.createElement('div')
    list.className = 'ed-anim-steps'
    // same names as the ribbon's Entrance gallery (PowerPoint terms)
    const enterNames: Record<string, string> = { fade: 'Fade', 'fade-up': 'Float In', 'fade-down': 'Float Down', 'slide-left': 'Fly In (right)', 'slide-right': 'Fly In (left)', 'slide-up': 'Fly In (bottom)', 'slide-down': 'Fly In (top)' }
    for (const { e } of moving) {
      const fx = e.fx!
      const row = document.createElement('div')
      row.className = 'ed-anim-step' + (this.store.selection.includes(e.id) ? ' active' : '')
      const no = document.createElement('span')
      no.className = 'ed-anim-no'
      no.textContent = String(fx.step ?? 0)
      no.title = fx.step ? t('Beim {n}. Klick', { n: String(fx.step) }) : t('Mit der Folie')
      const label = document.createElement('span')
      label.className = 'ed-anim-label'
      label.textContent = this.layerLabel(e)
      const what = document.createElement('span')
      what.className = 'ed-anim-what'
      what.textContent = [fx.enter ? t(enterNames[fx.enter] ?? fx.enter) : '', fx.countUp ? t('Count up') : '', fx.loop ? t('Loop') : '', fx.ambient ? t('Ambient') : ''].filter(Boolean).join(' · ') || t('Fade')
      const stepBtn = (dir: 1 | -1, glyph: string, tip: string) => {
        const b = document.createElement('button')
        b.type = 'button'
        b.className = 'ed-anim-btn'
        b.textContent = glyph
        b.title = t(tip)
        b.disabled = dir < 0 && !fx.step
        b.addEventListener('click', (ev) => {
          ev.stopPropagation()
          const next = Math.max(0, (fx.step ?? 0) + dir)
          this.mutate(e.id, (x) => {
            const f = { ...(x.fx ?? {}), step: next || undefined }
            if (!f.step) delete f.step
            x.fx = f
          }, true)
        })
        return b
      }
      const text = document.createElement('span')
      text.className = 'ed-anim-text'
      text.append(label, what)
      row.append(no, text, stepBtn(-1, '−', 'Früher'), stepBtn(1, '+', 'Später'))
      row.addEventListener('click', () => this.store.select([e.id]))
      list.appendChild(row)
    }
    this.host.appendChild(list)
  }

  /** Collapsed by default until the user opens them (persisted per title). */
  private static CLOSED_BY_DEFAULT = new Set(['Slideshow', 'Presenting', 'Interactivity', 'Layout', 'Advanced (JSON)', 'Referenzen', 'Morph', 'Position & size', 'Medien', 'Animationsschritte'])

  /**
   * Retrofit the flat panel into an accordion: every .ed-section header
   * gathers its following siblings into a collapsible body. Open state is
   * remembered per section title — everything stays discoverable (headers
   * always visible) while rarely-used sections stop costing space.
   */
  private applyAccordion() {
    let openState: Record<string, boolean> = {}
    openState = lsJson<Record<string, boolean>>('bento-panel-open', {})
    const headers = [...this.host.querySelectorAll<HTMLElement>(':scope > .ed-section')]
    // context entries: 'Name' = shown and open, '-Name' = shown but folded
    const ctx = this.context ? PropsPanel.CONTEXT[this.context] : undefined
    let wanted = ctx?.map((k) => t(k.replace(/^-/, '')))
    const wantOpen = new Set(ctx?.filter((k) => !k.startsWith('-')).map((k) => t(k)) ?? [])
    // nothing of this tab in the current panel (e.g. Home with no selection): keep the usual folding
    if (wanted && !headers.some((h) => wanted!.includes(h.textContent ?? ''))) wanted = undefined
    const rankOf = new Map(Object.entries(PropsPanel.RANK).map(([k, r]) => [t(k), r]))
    const front: HTMLElement[] = []
    const items: Array<{ h: HTMLElement; body: HTMLElement; rank: number; i: number }> = []
    let lastRank = 0
    let hidden = 0
    headers.forEach((h, i) => {
      const key = h.textContent ?? ''
      const body = document.createElement('div')
      body.className = 'ed-section-body'
      let n: ChildNode | null = h.nextSibling
      while (n && !(n instanceof HTMLElement && n.classList.contains('ed-section'))) {
        const next: ChildNode | null = n.nextSibling
        body.appendChild(n)
        n = next
      }
      h.after(body)
      // dynamic titles ("Ebenen (4)", "Für Auswahl (2 Folien)", "3 elements") keep their place in front
      const rank = h.classList.contains('ed-section-collapsible') ? 0 : (rankOf.get(key) ?? lastRank)
      lastRank = rank
      items.push({ h, body, rank, i })
      if (h.classList.contains('ed-section-collapsible')) return // Ebenen folds itself
      const ctxIdx = wanted ? wanted.indexOf(key) : -1
      if (ctxIdx >= 0) front[ctxIdx] = h
      const isOpen = wanted ? ctxIdx >= 0 && wantOpen.has(key) : (openState[key] ?? !PropsPanel.CLOSED_BY_DEFAULT.has(key))
      h.classList.add('ed-sec-toggle')
      if (ctxIdx >= 0) h.classList.add('ed-sec-context')
      if (!isOpen) {
        h.classList.add('closed')
        body.style.display = 'none'
      }
      // with the ribbon showing a tab, sections of other tabs can be hidden altogether
      if (wanted && ctxIdx < 0 && this.focusOnly) {
        h.style.display = 'none'
        body.style.display = 'none'
        h.dataset.focusHidden = '1'
        hidden++
      }
      h.addEventListener('click', () => {
        const nowClosed = h.classList.toggle('closed')
        body.style.display = nowClosed ? 'none' : ''
        if (wanted) return // folding that follows the ribbon tab is not remembered
        openState[key] = !nowClosed
        lsSet('bento-panel-open', JSON.stringify(openState))
      })
    })
    // similar sections together: stable sort by family
    items.sort((a, b) => a.rank - b.rank || a.i - b.i)
    for (const it of items) this.host.append(it.h, it.body)
    // the active tab's sections first, in the order the tab lists them
    for (const h of front.filter(Boolean).reverse()) {
      const body = h.nextElementSibling
      this.host.prepend(h)
      if (body) h.after(body)
    }
    // the Ebenen list stays on top
    const layers = items.find((it) => it.rank === 0 && it.h.classList.contains('ed-section-collapsible'))
    if (layers) {
      this.host.prepend(layers.h)
      layers.h.after(layers.body)
    }
    if (wanted && (hidden || !this.focusOnly)) {
      const bar = document.createElement('div')
      bar.className = 'ed-focusbar'
      const label = document.createElement('span')
      label.textContent = this.focusOnly ? t('{n} weitere Bereiche ausgeblendet', { n: String(hidden) }) : t('Alle Bereiche sichtbar')
      const toggle = document.createElement('button')
      toggle.type = 'button'
      toggle.textContent = this.focusOnly ? t('Alle zeigen') : t('Nur passende')
      toggle.title = t('Bereiche, die nicht zur gewählten Registerkarte des Menübands gehören, aus- oder einblenden')
      toggle.addEventListener('click', () => {
        this.focusOnly = !this.focusOnly
        lsSet('bento-panel-focus', JSON.stringify(this.focusOnly))
        this.rebuild(true)
      })
      bar.append(label, toggle)
      this.host.prepend(bar)
    }
  }

  // --- builders ---------------------------------------------------------------

  private static readonly PAGE_PRESETS: Record<string, { w: number; h: number }> = {
    'Widescreen 16:9': { w: 1280, h: 720 },
    'Classic 4:3': { w: 960, h: 720 },
    'Square 1:1': { w: 1080, h: 1080 },
    'Portrait 9:16': { w: 1080, h: 1920 },
    'A4 landscape': { w: 1123, h: 794 },
    'A4 portrait': { w: 794, h: 1123 },
  }


  private buildSlidePanel() {
    const slide = this.store.slide
    this.section(t('Slide'))
    if (!slide.stateOf) {
      this.row(t('Folie ausblenden'), this.toggle(!!slide.hidden, (on) => {
        this.edit(() => {
          if (on) this.store.slide.hidden = true
          else delete this.store.slide.hidden
        }, true)
      }))
    }

    // deck-wide page size: presets + custom. Elements keep their absolute
    // positions — a size change reframes the canvas, it never rescales art.
    const { width: dw, height: dh } = this.store.doc.size
    const presetKey =
      Object.entries(PropsPanel.PAGE_PRESETS).find(([, s]) => s.w === dw && s.h === dh)?.[0] ?? 'Custom…'
    this.row('Page size', this.select(
      [...Object.keys(PropsPanel.PAGE_PRESETS), 'Custom…'],
      presetKey,
      (v) => {
        const s = PropsPanel.PAGE_PRESETS[v]
        if (s) this.edit(() => { this.store.doc.size = { width: s.w, height: s.h } }, true)
        else this.rebuild(true) // custom: just reveal the W/H inputs
      },
    ))
    if (presetKey === 'Custom…') {
      this.row('Width', this.number(dw, 10, (v, fin) =>
        this.edit(() => { this.store.doc.size.width = Math.max(320, Math.min(4000, Math.round(v))) }, fin)))
      this.row('Height', this.number(dh, 10, (v, fin) =>
        this.edit(() => { this.store.doc.size.height = Math.max(320, Math.min(4000, Math.round(v))) }, fin)))
    }
    this.row('Background', this.color(slide.background, (v, fin) =>
      this.edit(() => { this.store.slide.background = v }, fin), undefined, true))

    // Übergang, Morph und Animationsschritte stehen zusammen (Jo, 17.11.2026)
    this.section(t('Übergang'))
    this.row('Transition', this.select(
      ['none', 'fade', 'slide', 'zoom', 'morph'],
      slide.transition,
      (v) => this.edit(() => { this.store.slide.transition = v as TransitionKind }, true),
    ))
    const allTr = document.createElement('button')
    allTr.className = 'ed-btn ed-btn-block'
    allTr.textContent = t('Auf alle Folien anwenden')
    allTr.addEventListener('click', () => {
      const v = this.store.slide.transition
      this.store.commit(() => { for (const s of this.store.doc.slides) s.transition = v })
    })
    this.host.appendChild(allTr)
    this.buildSlideMorph()

    // Deck-wide slideshow chrome, in its own section: these are not properties
    // of THIS slide (the section above) but of how the whole deck presents, and
    // mixing them in beside Background and Transition read as per-slide.
    //
    // "Slideshow" is what the UI already calls present mode on the button, and
    // it avoids colliding with the element panel's own "Presenting" section.
    this.section(t('Slideshow'))
    // These live in doc.present because they are AUDIENCE-facing: what the
    // author designs is what a recipient's audience sees. Contrast reduce-motion
    // and locale, which are viewer preferences and deliberately never enter the
    // document.
    //
    // Each writes `undefined` at its default rather than the default value, so a
    // deck that never touches these carries no `present` block at all.
    const pres = this.store.doc.present ?? {}
    const setPresent = (k: 'slideNumber' | 'progress' | 'controls', v: boolean, dflt: boolean) =>
      this.edit(() => {
        const d = this.store.doc
        const cur = { ...(d.present ?? {}) }
        if (v === dflt) delete cur[k]
        else cur[k] = v
        if (Object.keys(cur).length) d.present = cur
        else delete d.present
      }, true)
    this.row('Slide number', this.toggle(pres.slideNumber ?? true,
      (v) => setPresent('slideNumber', v, true)))
    this.row('Progress bar', this.toggle(pres.progress ?? true,
      (v) => setPresent('progress', v, true)))
    this.row('Corner arrows', this.toggle(pres.controls ?? false,
      (v) => setPresent('controls', v, false)))

    this.row(t('Anmerkungsoptionen'), this.toggle(!!slide.annotate,
      (v) => this.edit(() => {
        if (v) this.store.slide.annotate = true
        else delete this.store.slide.annotate
      }, true),
    ))


    // interactivity: naming, state-of, hover focus
    this.section(t('Interactivity'))
    const name = document.createElement('input')
    name.type = 'text'
    name.placeholder = t('unnamed')
    name.value = slide.name ?? ''
    name.addEventListener('change', () =>
      this.edit(() => { this.store.slide.name = name.value || undefined }, true))
    this.row('Name', name)

    const stateSel = document.createElement('select')
    const optNone = document.createElement('option')
    optNone.value = ''
    optNone.textContent = t('no — normal slide')
    stateSel.appendChild(optNone)
    this.store.doc.slides.forEach((s, i) => {
      if (s.stateOf || s.id === slide.id) return
      const o = document.createElement('option')
      o.value = s.id
      o.textContent = this.slideLabel(s, i)
      if (slide.stateOf === s.id) o.selected = true
      stateSel.appendChild(o)
    })
    stateSel.addEventListener('change', () =>
      this.edit(() => {
        this.store.slide.stateOf = stateSel.value || undefined
        this.store.emit('slides')
      }, true))
    stateSel.title = t('A state is hidden from arrow-key flow — viewers reach it by clicking a linked element. Shared element ids morph between states.')
    this.row('State of', stateSel)

    if (slide.stateOf) {
      const sync = document.createElement('button')
      sync.className = 'ed-btn ed-btn-block'
      sync.innerHTML = `${ICONS.sync}<span>${t('Sync from parent slide')}</span>`
      sync.title = t('Pull elements added to the parent into this state and adopt its ordering — your changes to shared elements are kept')
      sync.addEventListener('click', () => this.syncStateFromParent())
      this.host.appendChild(sync)
    }

    this.row('Hover', this.select(
      ['none', 'focus-group', 'reveal'],
      slide.hover?.type ?? 'none',
      (v) => this.edit(() => {
        this.store.slide.hover = v === 'none'
          ? undefined
          : { ...(this.store.slide.hover ?? {}), type: v as 'focus-group' | 'reveal' }
      }, true)))
    if (slide.hover?.type === 'focus-group') {
      this.row('Hover dim', this.number(slide.hover.dim ?? 0.15, 0.01, (v, fin) =>
        this.edit(() => { if (this.store.slide.hover) this.store.slide.hover.dim = Math.min(Math.max(v, 0), 1) }, fin)))
    }
    if (slide.hover?.type === 'reveal') {
      const sets = [...new Set(slide.elements.map((e) => e.showOnHover).filter(Boolean))] as string[]
      const defIn = document.createElement('input')
      defIn.type = 'text'
      defIn.placeholder = sets[0] ?? 'set name'
      defIn.value = slide.hover.default ?? ''
      defIn.addEventListener('change', () =>
        this.edit(() => { if (this.store.slide.hover) this.store.slide.hover.default = defIn.value || undefined }, true))
      this.row('Default set', defIn)
      if (sets.length) {
        this.row('Preview set', this.select(sets, this.store.hoverPreview ?? slide.hover.default ?? sets[0], (v) => {
          this.store.hoverPreview = v
          this.store.emit('current') // re-render canvas without touching the doc
        }))
      }
    }

    this.section(t('Layout'))
    const applyLy = document.createElement('button')
    applyLy.className = 'ed-btn ed-btn-block'
    applyLy.textContent = t('⧉ Apply layout…')
    applyLy.title = t('Re-arrange this slide onto a layout — content moves by matching id, then role; extra elements are kept')
    applyLy.addEventListener('click', () =>
      document.dispatchEvent(new CustomEvent('bento:apply-layout', { detail: { anchor: applyLy } })))
    this.host.appendChild(applyLy)

    const saveLy = document.createElement('button')
    saveLy.className = 'ed-btn ed-btn-block'
    saveLy.textContent = t('＋ Save slide as layout…')
    saveLy.title = "Add this slide to the document's layout picker (New slide button)"
    saveLy.addEventListener('click', () => {
      const name = window.prompt('Layout name', this.store.slide.name ?? 'My layout')
      if (!name) return
      this.edit(() => {
        const doc = this.store.doc
        const copy: Slide = JSON.parse(JSON.stringify(this.store.slide))
        doc.layouts = [...(doc.layouts ?? []), { ...copy, id: uid('layout'), name, stateOf: undefined, notes: '' }]
      }, true)
    })
    this.host.appendChild(saveLy)

    this.section(t('Farben'))
    const multiIds = this.getMultiSelectedIds()
    const scopeOptions: Array<[string, string]> = [
      ['slide', t('diese Folie')],
      ['all', t('alle Folien')],
      ['next', t('auch auf nächste gewählte Folie anwenden')],
    ]
    if (multiIds.size > 0) {
      scopeOptions.push(['selected', t('ausgewählte Folien ({n})', { n: String(multiIds.size) })])
    } else if (this.colorScope === 'selected') {
      this.colorScope = 'slide' // the sidebar selection was cleared elsewhere — fall back rather than apply to nothing
    }
    this.row(t('Anwenden auf'), this.labeledSelect(scopeOptions, this.colorScope, (v) => {
      this.colorScope = v as typeof this.colorScope
      if (this.colorScope === 'next') {
        // Carries over the CURRENT slide's existing look as the starting
        // point — so choosing this doesn't require re-picking a color that
        // was already set before switching scope; picking a new one from
        // here still refines it further (see applyToSlides below).
        const s = this.store.slide
        this.pendingColor = {
          color: s.elements.find((e): e is TextElement => e.type === 'text')?.color,
          background: s.background,
          backgroundGradient: s.backgroundGradient ?? null,
        }
      } else {
        this.pendingColor = null // leaving 'next' stops it
      }
      this.rebuild(true)
    }))

    const applyToSlides = (fn: (s: Slide) => void, patch: NonNullable<typeof this.pendingColor>) => {
      if (this.colorScope === 'next') {
        this.pendingColor = { ...this.pendingColor, ...patch }
        this.rebuild(true)
        return
      }
      const slides = this.colorScope === 'all' ? this.store.doc.slides
        : this.colorScope === 'selected' ? this.store.doc.slides.filter((s) => multiIds.has(s.id))
        : [this.store.slide]
      this.store.commit(() => { for (const s of slides) fn(s) })
    }
    const applyTextColor = (color: string) =>
      applyToSlides((s) => {
        for (const el of s.elements) if (el.type === 'text') { el.color = color; delete el.colorGradient }
      }, { color })
    const applyBackground = (patch: { background?: string; backgroundGradient?: GradientFill | null }) =>
      applyToSlides((s) => {
        if (patch.background !== undefined) s.background = patch.background
        if (patch.backgroundGradient !== undefined) {
          if (patch.backgroundGradient) s.backgroundGradient = patch.backgroundGradient
          else delete s.backgroundGradient
        }
      }, patch)

    const firstTextColor = slide.elements.find((e): e is TextElement => e.type === 'text')?.color ?? '#000000'
    this.row(t('Schriftfarbe für alle Texte'), this.colorHex(firstTextColor, (v, fin) => { if (fin) applyTextColor(v) }))
    const bgGrad = slide.backgroundGradient
    this.row(t('Hintergrund-Stil'), this.labeledSelect(fillStyles(), bgGrad ? 'gradient' : 'solid', (v) => {
      if (v === 'gradient') {
        const base = parseColor(slide.background)
        applyBackground({
          backgroundGradient: {
            angle: 180,
            stops: [
              { at: 0, color: combineColor(base.hex, Math.max(base.a, 1)) },
              { at: 1, color: combineColor(base.hex, 0) },
            ],
          },
        })
      } else {
        applyBackground({ backgroundGradient: null })
      }
    }))
    if (!bgGrad) {
      this.row(t('Hintergrund'), this.colorHex(slide.background, (v, fin) => { if (fin) applyBackground({ background: v }) }))
    } else {
      this.row(t('Grad. Winkel'), this.number(bgGrad.angle, 1, (v, fin) => {
        if (!fin) return
        applyBackground({ backgroundGradient: { ...bgGrad, angle: v } })
      }))
      bgGrad.stops.forEach((stop, i) => {
        this.row(i === 0 ? t('Farbe 1') : t('Farbe 2'), this.colorHex(stop.color, (v, fin) => {
          if (!fin) return
          const stops = bgGrad.stops.map((s, j) => (j === i ? { ...s, color: v } : s))
          applyBackground({ backgroundGradient: { ...bgGrad, stops } })
        }))
      })
    }
    if (multiIds.size > 0) {
      this.section(t('Für Auswahl ({n} Folien)', { n: String(multiIds.size) }))
      this.row(t('Übergang'), this.select(
        ['none', 'fade', 'slide', 'zoom', 'morph'],
        slide.transition,
        (v) => {
          this.store.commit(() => {
            for (const s of this.store.doc.slides) if (multiIds.has(s.id)) s.transition = v as TransitionKind
          })
        },
      ))
      const layoutBtn = document.createElement('button')
      layoutBtn.className = 'ed-btn ed-btn-block'
      layoutBtn.textContent = t('Layout auf Auswahl anwenden…')
      layoutBtn.addEventListener('click', () => this.onOpenLayoutPickerForSelected(layoutBtn))
      this.hintOn(layoutBtn, 'Layout ersetzt die Inhalte jeder ausgewählten Folie durch die des gewählten Layouts (wie beim Anwenden auf eine einzelne Folie) — Übergang ändert nur die eine Einstellung, ohne sonst etwas an den Folien zu verändern.')
      this.host.appendChild(layoutBtn)
    }

    this.section(t('Folie exportieren/importieren'))
    const exportBtn = document.createElement('button')
    exportBtn.className = 'ed-btn ed-btn-block'
    exportBtn.textContent = multiIds.size > 0 ? t('Nur diese eine Folie exportieren…') : t('Diese Folie exportieren…')
    exportBtn.addEventListener('click', () => this.exportCurrentSlide())
    if (multiIds.size > 0) {
      exportBtn.dataset.tooltip = t('Für alle {n} ausgewählten Folien zusammen: „Exportieren" in der Leiste oben in der Folienliste benutzen, nicht diesen Knopf hier.', { n: String(multiIds.size) })
    }
    this.host.appendChild(exportBtn)
    const importBtn = document.createElement('button')
    importBtn.className = 'ed-btn ed-btn-block'
    importBtn.textContent = t('Folie(n) importieren…')
    importBtn.addEventListener('click', () => this.importSlidesFromFile())
    this.hintOn(importBtn, 'Export erzeugt eine eigenständige bento/slides-Datei mit genau dieser Folie (nur die von ihr genutzten Bilder/Assets, nicht das ganze Deck) — lässt sich später wieder importieren oder im Konverter-Tool mit anderen Decks verbinden. Import fügt die Folie(n) direkt nach der aktuellen ein.')
    this.host.appendChild(importBtn)

    this.section(t('Speaker notes'))
    const notes = document.createElement('textarea')
    notes.className = 'ed-notes'
    notes.placeholder = t('Notes for presenter view (press S while presenting)…')
    notes.value = slide.notes
    notes.addEventListener('input', () => this.edit(() => { this.store.slide.notes = notes.value }, false))
    notes.addEventListener('change', () => this.edit(() => { this.store.slide.notes = notes.value }, true))
    notes.title = t('Shown in the speaker view (Slideshow menu, or S while presenting).') +
      (isMacOS() ? ' ' + t('On macOS, open the speaker view before going fullscreen.') : '')
    this.host.appendChild(notes)

    this.section(t('Referenzen'))
    const citeBtn = document.createElement('button')
    citeBtn.className = 'ed-btn ed-btn-block'
    citeBtn.textContent = t('Quellenverzeichnis aktualisieren')
    citeBtn.title = t('Sammelt die Quellenangaben aller Bilder im gesamten Deck (Quelle + Abrufdatum, unabhängig davon, ob Autor/Ort gesetzt sind) in einem Quellennachweise-Block auf der letzten Folie. Erneutes Ausführen ersetzt die zuvor gesammelte Liste, statt sie zu verdoppeln.')
    citeBtn.addEventListener('click', () => this.updateReferences())
    this.host.appendChild(citeBtn)
    this.row(t('Auf Abschlussfolie zeigen'), this.toggle(this.store.doc.showEndScreenReferences !== false, (v) =>
      this.edit(() => { this.store.doc.showEndScreenReferences = v }, true)))
    const tocBtn = document.createElement('button')
    tocBtn.className = 'ed-btn ed-btn-block'
    tocBtn.textContent = t('Inhaltsverzeichnis einfügen')
    tocBtn.title = t('Fügt ein dynamisches Inhaltsverzeichnis ein, das alle Folien mit Titel aufführt — bleibt automatisch aktuell, auch wenn Folien später hinzukommen, umbenannt oder entfernt werden.')
    tocBtn.addEventListener('click', () => this.insertToc(false))
    this.host.appendChild(tocBtn)

    const tocHiddenBtn = document.createElement('button')
    tocHiddenBtn.className = 'ed-btn ed-btn-block'
    tocHiddenBtn.textContent = t('Verstecktes Inhaltsverzeichnis einfügen (vor Folie 1)')
    tocHiddenBtn.title = t('Wie oben, aber diese Folie wird dabei automatisch aus dem normalen Weiter/Zurück-Durchlauf ausgeblendet — erreichbar nur über Zurück direkt an Folie 1, oder den unsichtbaren Knopf oben in der Mitte jeder anderen Folie.')
    tocHiddenBtn.addEventListener('click', () => this.insertToc(true))
    this.host.appendChild(tocHiddenBtn)

    const footnoteBtn = document.createElement('button')
    footnoteBtn.className = 'ed-btn ed-btn-block'
    footnoteBtn.textContent = t('Fußnoten & Zusatztext bearbeiten…')
    footnoteBtn.title = t('Öffnet den Zusatztext-Editor dieser Folie — dort lässt sich markierter Text als Fußnote einfügen, unter anderem.')
    footnoteBtn.addEventListener('click', () => this.onOpenLongReadEditor())
    this.host.appendChild(footnoteBtn)

    this.buildAssetsSection()

    this.section(t('Oberfläche'))
    this.row(t('Tooltips ausblenden'), this.toggle(lsJson<boolean>('bento-tooltips-hidden', false), (v) => {
      lsSet('bento-tooltips-hidden', JSON.stringify(v))
      document.body.classList.toggle('ed-tooltips-hidden', v)
    }))
  }

  /** Every embedded image/video/font (doc.assets, plus doc.fonts for the
   *  family label) with its own real decoded size — largest first, so the
   *  one thing actually worth doing something about is always on top.
   *  Exists because doc.assets is the single biggest contributor to a
   *  large saved file (see internAsset()'s own comment: "the ONE place
   *  binary content lives"), and up to now there was no way to see WHICH
   *  embed was large, or how large, short of exporting the whole document
   *  and inspecting the raw JSON by hand. */
  private buildAssetsSection() {
    const header = this.section(t('Medien'), 'Jedes eingebettete Bild, Video und jede Schriftart in dieser Datei — der größte Faktor für ihre Speichergröße. Größte zuerst.')
    const placeholder = document.createElement('div')
    this.host.appendChild(placeholder)
    // Deferred: this section sits at the very bottom and is closed by
    // default (CLOSED_BY_DEFAULT above) — rebuild() runs on every 'doc'
    // store event throughout the WHOLE document, so computing sizes/
    // thumbnails/used-status here unconditionally would redo real work on
    // every edit anywhere, even while this section stays collapsed the
    // entire time. Populated once, the first time it's actually open —
    // either already open on this very rebuild, or on its first click —
    // never recomputed again until the next full rebuild() clears it.
    const populateOnce = () => {
      if (placeholder.dataset.populated) return
      placeholder.dataset.populated = '1'
      this.populateAssetsBody(placeholder)
    }
    const openState = lsJson<Record<string, boolean>>('bento-panel-open', {})
    const isOpen = openState['Medien'] ?? !PropsPanel.CLOSED_BY_DEFAULT.has('Medien')
    if (isOpen) populateOnce()
    header.addEventListener('click', populateOnce)
  }

  private populateAssetsBody(container: HTMLElement) {
    const sized = assetEntries(this.store.doc)
    if (sized.length === 0) {
      const empty = document.createElement('p')
      empty.className = 'ed-hint'
      empty.textContent = t('Keine eingebetteten Bilder, Videos oder Schriftarten.')
      container.appendChild(empty)
      return
    }
    const totalBytes = sized.reduce((sum, e) => sum + e.bytes, 0)

    const total = document.createElement('div')
    total.className = 'ed-assets-total'
    total.textContent = t('{count} Element(e), {size} insgesamt', { count: String(sized.length), size: formatBytesMB(totalBytes) })
    container.appendChild(total)

    const list = document.createElement('div')
    list.className = 'ed-assets-list'
    for (const entry of sized) {
      const { key, value, mime, bytes, unused } = entry
      const row = document.createElement('div')
      row.className = 'ed-assets-row' + (unused ? ' ed-assets-row-unused' : '')
      // thumbnail + label open the lightbox, which steps through every file
      const open = document.createElement('button')
      open.type = 'button'
      open.className = 'ed-assets-open'
      open.dataset.tooltip = t('Groß ansehen — ←/→ blättert durch alle Dateien')
      open.addEventListener('click', () => openMediaLightbox(this.store, key))
      if (isImageMime(mime)) {
        const thumb = document.createElement('img')
        thumb.className = 'ed-assets-thumb'
        thumb.src = value
        thumb.loading = 'lazy'
        thumb.alt = ''
        open.appendChild(thumb)
      } else {
        const icon = document.createElement('span')
        icon.className = 'ed-assets-thumb ed-assets-thumb-icon'
        icon.textContent = mime.startsWith('video/') ? '▶' : mime.startsWith('audio/') ? '♪' : isFontMime(mime, entry) ? 'Aa' : '?'
        open.appendChild(icon)
      }
      const text = document.createElement('span')
      text.className = 'ed-assets-text'
      const label = document.createElement('span')
      label.className = 'ed-assets-label'
      label.textContent = entry.font ? t('Schriftart: {name}', { name: entry.font }) : mime
      text.appendChild(label)
      open.appendChild(text)
      if (unused) {
        const badge = document.createElement('span')
        badge.className = 'ed-assets-badge'
        badge.textContent = t('nicht mehr verwendet')
        text.appendChild(badge)
        open.dataset.tooltip = t('Kein Element im Dokument verweist mehr hierauf — beim Speichern wird es ohnehin weggelassen; der Papierkorb entfernt es sofort.')
      }
      row.appendChild(open)
      if (isImageMime(mime)) {
        const sizeBtn = document.createElement('button')
        sizeBtn.type = 'button'
        sizeBtn.className = 'ed-assets-size ed-assets-size-btn'
        sizeBtn.textContent = formatBytesMB(bytes)
        let preview: Promise<string | null> | null = null
        const getPreview = () => (preview ??= shrinkPreview(entry))
        sizeBtn.addEventListener('mouseenter', () => {
          void getPreview().then((shrunk) => {
            sizeBtn.dataset.tooltip = shrunk
              ? t('Verkleinern auf {size}', { size: formatBytesMB(dataUriByteSize(shrunk)) })
              : t('Bereits optimal — Verkleinern würde nichts sparen')
          })
        })
        sizeBtn.addEventListener('click', () => {
          sizeBtn.disabled = true
          void getPreview().then((shrunk) => {
            if (shrunk) applyShrunk(this.store, key, shrunk)
            else sizeBtn.disabled = false
          })
        })
        row.appendChild(sizeBtn)
      } else {
        const size = document.createElement('span')
        size.className = 'ed-assets-size'
        size.textContent = formatBytesMB(bytes)
        row.appendChild(size)
      }
      const dl = document.createElement('button')
      dl.type = 'button'
      dl.className = 'ed-assets-act'
      dl.innerHTML = ICONS.download
      dl.setAttribute('aria-label', t('Herunterladen'))
      dl.dataset.tooltip = t('Herunterladen')
      dl.addEventListener('click', () => void downloadAsset(entry))
      row.appendChild(dl)
      if (unused) {
        const del = document.createElement('button')
        del.type = 'button'
        del.className = 'ed-assets-act ed-assets-del'
        del.innerHTML = ICONS.trash
        del.setAttribute('aria-label', t('Löschen'))
        del.dataset.tooltip = t('Löschen — ⌘Z holt die Datei zurück')
        del.addEventListener('click', () => deleteAsset(this.store, key))
        row.appendChild(del)
      }
      list.appendChild(row)
    }
    container.appendChild(list)

    const cleanupBtn = document.createElement('button')
    cleanupBtn.className = 'ed-btn ed-btn-block'
    cleanupBtn.textContent = t('Nicht verwendete Medien entfernen…')
    cleanupBtn.dataset.tooltip = t('Gibt den Speicherplatz von Bildern, Videos oder Schriftarten frei, die kein Element mehr verwendet (bleibt zurück, wenn eins entfernt oder ersetzt wurde) — ⌘Z macht es rückgängig.')
    cleanupBtn.addEventListener('click', () => this.onRemoveUnusedMedia())
    container.appendChild(cleanupBtn)
  }

  private buildMultiPanel(els: SlideElement[]) {
    // Separate singular key rather than plural machinery — same shape as the
    // 'Pasted 1 item' / 'Pasted {n} items' pair in editor.ts.
    this.section(els.length === 1 ? t('1 element') : t('{n} elements', { n: els.length }))
    this.opsRow(els)
    const texts = els.filter((e): e is TextElement => e.type === 'text')
    if (texts.length) this.buildMultiTextProps(texts)
    this.section(t('Arrange'))
    this.arrangeRows(els)
  }

  /**
   * Typography for several text boxes at once. Choices (font, weight,
   * colour, alignment) set every box; a box that differs shows "mixed".
   * Number fields work RELATIVE with their arrows (and arrow keys / wheel):
   * each step moves every box by that amount from ITS OWN value — 18 pt and
   * 24 pt become 19 pt and 25 pt — while a value typed in is set on all.
   * Inline runs sized/spaced differently inside a box shift along by the
   * same step, so a box's internal proportions survive.
   */
  private buildMultiTextProps(texts: TextElement[]) {
    this.section(t('Typography'), 'Applies to every selected text box. Arrows on a number step each box from its own value (18 and 24 pt → 19 and 25 pt); a typed value is set on all.')
    const all = (fn: (te: TextElement) => void, final: boolean) =>
      this.edit(() => { for (const te of texts) { const cur = this.store.element(te.id); if (cur?.type === 'text') fn(cur) } }, final)
    // shift every inline `prop: <n>px` inside a box by delta px
    const shiftCss = (html: string, prop: string, delta: number, min: number) =>
      html.replace(new RegExp('(' + prop + '\\s*:\\s*)(-?[\\d.]+)px', 'g'), (_m, pre: string, n: string) =>
        pre + String(Math.round(Math.max(min, parseFloat(n) + delta) * 100) / 100) + 'px')

    this.row('Font', this.multiSelect(
      [['', t('theme default')], ...(this.store.doc.fonts ?? []).map((f): [string, string] => [f.family, `${f.family} (embedded)`]),
        ...FONT_CHOICES.map((c): [string, string] => [c.stack, c.label])],
      texts.map((te) => te.fontFamily ?? ''),
      (v) => all((te) => { te.fontFamily = v; te.html = this.clearCssPropFromHtml(te.html, 'font-family') }, true),
      (v, value) => firstFamily(v) === firstFamily(value)))
    this.row('Size (pt)', this.multiNumber(texts.map((te) => te.fontSize * 0.75), 1, 1,
      (d) => all((te) => {
        // step in whole points (the unit shown), so repeated steps never drift
        const pt = Math.max(3, Math.round(te.fontSize * 0.75 * 10) / 10 + d)
        const next = Math.round(pt * (4 / 3) * 100) / 100
        te.html = shiftCss(te.html, 'font-size', next - te.fontSize, 4)
        te.fontSize = next
      }, true),
      (v) => all((te) => {
        te.fontSize = Math.round(Math.max(v, 3) * (4 / 3) * 100) / 100
        te.html = this.clearCssPropFromHtml(te.html, 'font-size')
      }, true)))
    const WEIGHTS: Array<[string, string]> = [['100', 'Thin'], ['200', 'Extra light'], ['300', 'Light'], ['400', 'Regular'],
      ['500', 'Medium'], ['600', 'Semibold'], ['700', 'Bold'], ['800', 'Extra bold'], ['900', 'Black']]
    this.row('Weight', this.multiSelect(WEIGHTS.map(([n, name]) => [n, t(name)]), texts.map((te) => String(te.fontWeight ?? 400)),
      (v) => all((te) => { te.fontWeight = parseInt(v, 10); te.html = this.clearCssPropFromHtml(te.html, 'font-weight') }, true)))
    const colors = texts.map((te) => te.color)
    this.row('Color', this.color(colors.every((c) => c === colors[0]) ? colors[0] : '#808080', (v, fin) =>
      all((te) => { te.color = v; delete te.colorGradient; te.html = this.clearCssPropFromHtml(te.html, 'color') }, fin)))
    this.row('Align', this.multiSelect(['left', 'center', 'right', 'justify'].map((a): [string, string] => [a, t(a)]), texts.map((te) => te.align),
      (v) => all((te) => { te.align = v as TextElement['align'] }, true)))
    this.row('↕ Ausrichtung', this.multiSelect(['top', 'middle', 'bottom'].map((a): [string, string] => [a, t(a)]), texts.map((te) => te.valign),
      (v) => all((te) => { te.valign = v as TextElement['valign'] }, true)))
    this.row('Line height', this.multiNumber(texts.map((te) => te.lineHeight), 0.05, 2,
      (d) => all((te) => { te.lineHeight = Math.round(Math.max(0.5, te.lineHeight + d) * 100) / 100 }, true),
      (v) => all((te) => { te.lineHeight = Math.max(v, 0.5) }, true)))
    this.row('Laufweite', this.multiNumber(texts.map((te) => te.letterSpacing ?? 0), 0.5, 1,
      (d) => all((te) => {
        te.letterSpacing = Math.round(((te.letterSpacing ?? 0) + d) * 100) / 100
        te.html = shiftCss(te.html, 'letter-spacing', d, -1000)
      }, true),
      (v) => all((te) => { te.letterSpacing = v; te.html = this.clearCssPropFromHtml(te.html, 'letter-spacing') }, true)))
  }

  /** A number field over several values. Stepping (spinner arrows, ↑/↓,
   *  wheel) reports a DELTA; a typed value reports an absolute one. When the
   *  values differ the field stays empty ("mixed") and each step is simply
   *  ±step — the browser steps an empty field from 0. */
  private multiNumber(values: number[], step: number, decimals: number, onDelta: (d: number) => void, onAbs: (v: number) => void): HTMLInputElement {
    const f = 10 ** decimals
    const round = (v: number) => Math.round(v * f) / f
    const input = document.createElement('input')
    input.type = 'number'
    input.step = String(step)
    let base: number | null = values.every((v) => round(v) === round(values[0])) ? round(values[0]) : null
    input.value = base == null ? '' : String(base)
    if (base == null) input.placeholder = t('mixed')
    let typed = false
    input.addEventListener('input', (ev) => {
      // typing is an InputEvent with an inputType; a spin/arrow step is not
      if ((ev as InputEvent).inputType) { typed = true; return }
      const v = parseFloat(input.value)
      if (Number.isNaN(v)) return
      const delta = round(base == null ? v : v - base)
      if (base == null) input.value = ''
      else base = v
      typed = false
      if (delta) onDelta(delta)
    })
    input.addEventListener('change', () => {
      if (!typed) return
      typed = false
      const v = parseFloat(input.value)
      if (Number.isNaN(v)) return
      base = v
      input.placeholder = ''
      onAbs(v)
    })
    return input
  }

  /** A select over several values: shows the shared value, or "mixed". */
  private multiSelect(pairs: Array<[string, string]>, values: string[], onChange: (v: string) => void,
    same: (a: string, b: string) => boolean = (a, b) => a === b): HTMLSelectElement {
    const sel = document.createElement('select')
    const shared = values.every((v) => same(v, values[0])) ? values[0] : null
    if (shared == null) {
      const o = document.createElement('option')
      o.value = '\u0000'
      o.textContent = '— ' + t('mixed') + ' —'
      o.disabled = true
      o.selected = true
      sel.appendChild(o)
    }
    let hit = false
    for (const [value, label] of pairs) {
      const o = document.createElement('option')
      o.value = value
      o.textContent = label
      if (shared != null && !hit && same(value, shared)) { o.selected = true; hit = true }
      sel.appendChild(o)
    }
    if (shared != null && !hit) {
      const o = document.createElement('option')
      o.value = shared
      o.textContent = firstFamily(shared) || shared
      o.selected = true
      sel.appendChild(o)
    }
    sel.addEventListener('change', () => onChange(sel.value))
    return sel
  }

  /**
   * Always-visible per-slide overview — every element in the current slide,
   * front-most first (mirrors the actual stacking order: `slide.elements`
   * is back-to-front, so this list is that array reversed). Click a row to
   * select it; drag rows to restack (this IS `slide.elements`' order, so a
   * drop writes straight into it). Rendered at the top of every rebuild
   * regardless of what's selected — deliberately not folded into
   * buildSlidePanel/buildElementPanel below, so it doesn't disappear the
   * moment something gets selected.
   */
  /** Collects every `asset:<key>` reference found anywhere inside a value
   *  (a slide, in practice) — used so a single-slide export only carries the
   *  assets that slide actually uses, not the whole deck's. */
  static collectAssetRefs(node: unknown, out: Set<string>) {
    if (typeof node === 'string') {
      const m = /^asset:(.+)$/.exec(node)
      if (m) out.add(m[1])
      return
    }
    if (Array.isArray(node)) { for (const v of node) PropsPanel.collectAssetRefs(v, out); return }
    if (node && typeof node === 'object') { for (const k in node as Record<string, unknown>) PropsPanel.collectAssetRefs((node as Record<string, unknown>)[k], out) }
  }

  /** Deep-remaps every `asset:<key>` string reference found inside a value
   *  through keyMap — used when importing/merging so an incoming slide's
   *  refs follow wherever its asset actually landed (renamed or not, on a
   *  collision with something already in doc.assets). */
  private static remapAssetRefs(node: unknown, keyMap: Record<string, string>): unknown {
    if (typeof node === 'string') {
      const m = /^asset:(.+)$/.exec(node)
      return m && keyMap[m[1]] ? 'asset:' + keyMap[m[1]] : node
    }
    if (Array.isArray(node)) return node.map((v) => PropsPanel.remapAssetRefs(v, keyMap))
    if (node && typeof node === 'object') {
      const out: Record<string, unknown> = {}
      for (const k in node as Record<string, unknown>) out[k] = PropsPanel.remapAssetRefs((node as Record<string, unknown>)[k], keyMap)
      return out
    }
    return node
  }

  /** Downloads the current slide as a standalone bento/slides file — a
   *  complete, tiny deck of exactly one slide, carrying only the assets it
   *  uses (not the rest of the doc's). Valid input for "Folie(n)
   *  importieren…" below, and for the pptx-to-bento converter tool's own
   *  "drop a bento.json, connect with ✚" flow — the two are deliberately the
   *  same file shape. */
  private exportCurrentSlide() {
    const slide = this.store.slide
    const refs = new Set<string>()
    PropsPanel.collectAssetRefs(slide, refs)
    const assets: Record<string, string> = {}
    for (const key of refs) {
      const val = this.store.doc.assets?.[key]
      if (val !== undefined) assets[key] = val
    }
    const exportDoc: Record<string, unknown> = {
      format: 'bento/slides',
      version: 1,
      docId: uid('doc'),
      title: `${this.store.doc.title} — ${slide.id}`,
      size: { ...this.store.doc.size },
      theme: { ...this.store.doc.theme },
      slides: [JSON.parse(JSON.stringify(slide))],
      modified: new Date().toISOString(),
    }
    if (Object.keys(assets).length) exportDoc.assets = assets
    const blob = new Blob([JSON.stringify(exportDoc, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `slide-${slide.id}.bento.json`
    document.body.appendChild(a)
    a.click()
    a.remove()
    setTimeout(() => URL.revokeObjectURL(url), 4000)
  }

  /** Opens a file picker for a bento/slides JSON (a single exported slide,
   *  or a whole deck) and inserts ALL of its slides right after the current
   *  one — renaming any slide id or asset key that would otherwise collide
   *  with something already in this doc, and following the same references
   *  through wherever they landed (mirrors the converter tool's mergeDocs). */
  private importSlidesFromFile() {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = '.json,application/json'
    input.addEventListener('change', async () => {
      const file = input.files?.[0]
      if (!file) return
      try {
        const text = await file.text()
        const parsed = JSON.parse(text)
        if (parsed?.format !== 'bento/slides' || !Array.isArray(parsed.slides) || !parsed.slides.length) {
          throw new Error(t('Keine gültige bento/slides-Datei (Feld "format" fehlt oder falsch, oder keine Folien enthalten).'))
        }
        this.store.commit(() => {
          const doc = this.store.doc
          doc.assets = doc.assets || {}
          // Reverse index (content -> existing key) so a content match
          // reuses the SAME key regardless of what the incoming file
          // happened to call it — mirrors mergeDocs' own dedup step in
          // the converter tool (bentoconvert.js) exactly; the collision
          // loop below only ever renames on a key clash with a DIFFERENT
          // value, it wouldn't on its own notice a same-content asset
          // already sitting under some unrelated key.
          const valueToKey: Record<string, string> = {}
          for (const [k, v] of Object.entries(doc.assets)) valueToKey[v as string] = k
          const keyMap: Record<string, string> = {}
          for (const [key, val] of Object.entries((parsed.assets ?? {}) as Record<string, string>)) {
            if (Object.prototype.hasOwnProperty.call(valueToKey, val)) {
              if (valueToKey[val] !== key) keyMap[key] = valueToKey[val]
              continue
            }
            let newKey = key
            if (Object.prototype.hasOwnProperty.call(doc.assets, newKey)) {
              let i = 1
              while (Object.prototype.hasOwnProperty.call(doc.assets, key + '_' + i)) i++
              newKey = key + '_' + i
            }
            doc.assets[newKey] = val
            valueToKey[val] = newKey
            if (newKey !== key) keyMap[key] = newKey
          }
          const usedIds = new Set(doc.slides.map((s) => s.id))
          const incoming = JSON.parse(JSON.stringify(parsed.slides)) as Slide[]
          const idMap: Record<string, string> = {}
          for (const s of incoming) {
            let newId = s.id
            let i = 1
            while (usedIds.has(newId)) newId = s.id + '_' + i++
            usedIds.add(newId)
            idMap[s.id] = newId
          }
          for (const s of incoming) {
            s.id = idMap[s.id] || s.id
            if (s.stateOf && idMap[s.stateOf]) s.stateOf = idMap[s.stateOf]
          }
          const remapped = incoming.map((s) => PropsPanel.remapAssetRefs(s, keyMap) as Slide)
          doc.slides.splice(this.store.currentIndex + 1, 0, ...remapped)
        })
      } catch (e) {
        alert(t('Import fehlgeschlagen: ') + ((e as Error).message || String(e)))
      }
    })
    input.click()
  }

  private buildLayersSection() {
    const elements = this.store.slide.elements
    if (!elements.length) return
    const header = document.createElement('h3')
    header.className = 'ed-section ed-section-collapsible'
    header.textContent = `${t('Ebenen')} (${elements.length})`
    const chevron = document.createElement('span')
    chevron.className = 'ed-section-chevron' + (this.layersCollapsed ? '' : ' ed-section-chevron-open')
    chevron.textContent = '▸'
    header.appendChild(chevron)
    header.addEventListener('click', () => {
      this.layersCollapsed = !this.layersCollapsed
      this.rebuild(true)
    })
    this.host.appendChild(header)
    if (this.layersCollapsed) return
    const list = document.createElement('div')
    list.className = 'ed-layers'
    for (let i = elements.length - 1; i >= 0; i--) {
      const el = elements[i]
      const row = document.createElement('div')
      row.className = 'ed-layer-row' + (this.store.selection.includes(el.id) ? ' active' : '')
      row.draggable = true
      const icon = document.createElement('span')
      icon.className = 'ed-layer-icon'
      icon.innerHTML = this.layerIcon(el)
      row.dataset.tooltip = t('Doppelklick zum Umbenennen')
      const label = document.createElement('span')
      label.className = 'ed-layer-label'
      label.textContent = this.layerLabel(el)
      label.addEventListener('dblclick', (ev) => {
        ev.stopPropagation()
        const input = document.createElement('input')
        input.type = 'text'
        input.className = 'ed-layer-rename'
        input.value = el.name?.trim() || this.layerLabel(el)
        input.spellcheck = false
        row.draggable = false
        row.replaceChild(input, label)
        input.focus()
        input.select()
        const commit = (save: boolean) => {
          if (save) {
            const next = input.value.trim()
            this.mutate(el.id, (e) => { e.name = next || undefined }, true)
          }
          row.draggable = true
          this.rebuild(true)
        }
        input.addEventListener('keydown', (kev) => {
          if (kev.key === 'Enter') { kev.preventDefault(); commit(true) }
          else if (kev.key === 'Escape') { kev.preventDefault(); commit(false) }
        })
        input.addEventListener('blur', () => commit(true))
      })
      row.append(icon, label)
      row.addEventListener('click', (ev) => {
        if (ev.ctrlKey || ev.metaKey) {
          const sel = this.store.selection
          this.store.select(sel.includes(el.id) ? sel.filter((id) => id !== el.id) : [...sel, el.id])
          return
        }
        if (ev.shiftKey && this.layersRangeAnchorId) {
          const anchorIdx = elements.findIndex((e) => e.id === this.layersRangeAnchorId)
          if (anchorIdx >= 0) {
            const [lo, hi] = anchorIdx < i ? [anchorIdx, i] : [i, anchorIdx]
            this.store.select(elements.slice(lo, hi + 1).map((e) => e.id))
            return
          }
        }
        this.store.select([el.id])
        this.layersRangeAnchorId = el.id
      })
      row.addEventListener('dragstart', (e) => {
        e.dataTransfer?.setData('text/plain', el.id)
        row.classList.add('dragging')
      })
      row.addEventListener('dragend', () => row.classList.remove('dragging'))
      row.addEventListener('dragover', (e) => { e.preventDefault(); e.stopPropagation() })
      row.addEventListener('drop', (e) => {
        e.preventDefault()
        e.stopPropagation()
        const draggedId = e.dataTransfer?.getData('text/plain')
        if (!draggedId || draggedId === el.id) return
        const rect = row.getBoundingClientRect()
        const above = e.clientY - rect.top < rect.height / 2
        this.moveLayer(draggedId, el.id, above)
      })
      list.appendChild(row)
    }
    this.host.appendChild(list)
  }

  private layerIcon(el: SlideElement): string {
    const key = ({ text: 'text', shape: 'shapes', image: 'image', svg: 'code', chart: 'chart', table: 'table', media: 'media' } as const)[el.type]
    return (key && (ICONS as Record<string, string>)[key]) || ''
  }

  private layerLabel(el: SlideElement): string {
    if (el.name?.trim()) return el.name.trim()
    if (el.type === 'text') {
      const plain = el.html.replace(/<[^>]+>/g, '').trim()
      return plain || t('(leerer Text)')
    }
    if (el.type === 'shape') return t('Form') + (el.shape ? ` (${el.shape})` : '')
    if (el.type === 'image') return t('Bild')
    if (el.type === 'svg') return t('Diagramm')
    if (el.type === 'chart') return t('Chart')
    if (el.type === 'table') return t('Tabelle')
    if (el.type === 'media') return el.kind === 'audio' ? t('Audio') : el.kind === 'camera' ? t('Kamera') : t('Video')
    return ''
  }

  /** Move `draggedId` to sit just above (`above=true`) or below `targetId` in
   *  stacking order — "above" here means visually above in this front-first
   *  list, i.e. AFTER targetId in the underlying (back-to-front) array. */
  private moveLayer(draggedId: string, targetId: string, above: boolean) {
    this.store.commit(() => {
      const arr = this.store.slide.elements
      const fromIdx = arr.findIndex((e) => e.id === draggedId)
      if (fromIdx < 0) return
      const [moved] = arr.splice(fromIdx, 1)
      const targetIdx = arr.findIndex((e) => e.id === targetId)
      if (targetIdx < 0) { arr.splice(fromIdx, 0, moved); return }
      arr.splice(above ? targetIdx + 1 : targetIdx, 0, moved)
    })
  }

  private buildElementPanel(el: SlideElement) {
    this.section(t({ text: 'Text', shape: 'Shape', image: 'Image', svg: 'Diagram', chart: 'Chart', table: 'Table', media: el.type === 'media' && el.kind === 'audio' ? 'Audio' : el.type === 'media' && el.kind === 'camera' ? 'Kamera' : 'Video' }[el.type]))
    this.opsRow([el])

    this.section(t('Position & size'))
    const geo = document.createElement('div')
    geo.className = 'ed-grid2'
    geo.append(
      this.mini(t('X'), el.x, (v) => this.setNum(el.id, 'x', v)),
      this.mini(t('Y'), el.y, (v) => this.setNum(el.id, 'y', v)),
      this.mini(t('W'), el.w, (v) => this.setNum(el.id, 'w', Math.max(v, 1))),
      this.mini(t('H'), el.h, (v) => this.setNum(el.id, 'h', Math.max(v, 1))),
      this.mini(t('Angle'), el.rotation, (v) => this.setNum(el.id, 'rotation', v)),
      this.mini(t('Opacity'), Math.round(el.opacity * 100), (v) =>
        this.setNum(el.id, 'opacity', Math.min(Math.max(v / 100, 0), 1))),
    )
    this.host.appendChild(geo)
    this.arrangeRows([el])

    // Lead with the element's OWN controls — the reason it was selected —
    // then effects, arrange, and finally present-time behaviour.
    if (el.type === 'text') this.buildTextProps(el)
    if (el.type === 'shape') this.buildShapeProps(el)
    if (el.type === 'image') this.buildImageProps(el)
    if (el.type === 'chart') this.buildChartProps(el)
    if (el.type === 'table') this.buildTableProps(el)
    if (el.type === 'media') this.buildMediaProps(el)

    this.section(t('Effects'))
    const current = Object.entries(SHADOW_PRESETS).find(([, p]) => JSON.stringify(p) === JSON.stringify(el.shadow))?.[0]
      ?? (el.shadow ? 'custom' : 'none')
    this.row('Shadow', this.select(
      [...(current === 'custom' ? ['custom'] : []), 'none', ...Object.keys(SHADOW_PRESETS)],
      current,
      (v) => this.mutate(el.id, (e) => {
        if (v === 'none') delete e.shadow
        else if (v !== 'custom') e.shadow = { ...SHADOW_PRESETS[v] }
      }, true)))
    // Always show the concrete values (per layer when stacked) — editing any
    // of them turns a preset into 'custom' on the next rebuild, which is fine.
    const shadows = Array.isArray(el.shadow) ? el.shadow : el.shadow ? [el.shadow] : []
    const setShadow = (i: number, patch: Record<string, unknown>, fin = true) =>
      this.mutate(el.id, (e) => {
        const arr = Array.isArray(e.shadow) ? [...e.shadow] : e.shadow ? [e.shadow] : []
        arr[i] = { ...arr[i], ...patch }
        e.shadow = Array.isArray(e.shadow) ? arr : arr[0]
      }, fin)
    shadows.forEach((sh, i) => {
      if (shadows.length > 1) {
        const cap = document.createElement('div')
        cap.className = 'ed-shadow-cap'
        cap.textContent = `Layer ${i + 1}`
        this.host.appendChild(cap)
      }
      const grid = document.createElement('div')
      grid.className = 'ed-grid2'
      grid.append(
        this.mini(t('X'), sh.x ?? 0, (v) => setShadow(i, { x: v })),
        this.mini(t('Y'), sh.y ?? 0, (v) => setShadow(i, { y: v })),
        this.mini(t('Blur'), sh.blur, (v) => setShadow(i, { blur: Math.max(v, 0) })),
      )
      this.host.appendChild(grid)
      this.row('Color', this.colorAlpha(sh.color, (v, fin) => setShadow(i, { color: v }, fin)))
    })

    // Blur (on the element) / frosted-glass backdrop (behind it) / blend mode —
    // available on any element. 0 clears blur/backdrop; 'normal' clears blend.
    const fxGrid = document.createElement('div')
    fxGrid.className = 'ed-grid2'
    fxGrid.append(
      this.mini(t('Blur'), el.blur ?? 0, (v) => this.mutate(el.id, (e) => {
        if (v > 0) e.blur = v
        else delete e.blur
      }, true)),
      this.mini(t('Backdrop'), el.backdropFilter ?? 0, (v) => this.mutate(el.id, (e) => {
        if (v > 0) e.backdropFilter = v
        else delete e.backdropFilter
      }, true)),
    )
    this.host.appendChild(fxGrid)
    this.row('Blend', this.select(
      ['normal', 'multiply', 'screen', 'overlay', 'darken', 'lighten', 'difference', 'exclusion'],
      el.blend || 'normal',
      (v) => this.mutate(el.id, (e) => {
        if (v === 'normal') delete e.blend
        else e.blend = v
      }, true)))

    this.buildPresentingProps(el)
    this.buildMorphProps(el)

    if (el.type === 'image' || el.type === 'text') this.buildCitationProps(el)
  }

  /**
   * Morph section. The morph key is `morphId ?? id`: by default an element
   * morphs with same-id elements on adjacent slides (the duplicate-a-slide
   * idiom), but setting a `morphId` re-targets the pairing WITHOUT mutating
   * `id` (which stays the stable identity used by selection, connectors,
   * comments and the CRDT). The text field edits the key directly; the picker
   * adopts another slide element's key. Writing the element's own id clears
   * the override.
   */
  private buildMorphProps(el: SlideElement) {
    this.section(t('Morph'))
    this.host.appendChild(this.morphViewButton())
    const effective = morphKey(el)

    const warn = document.createElement('p')
    warn.className = 'ed-hint ed-morph-warn'
    warn.style.display = 'none'

    const input = document.createElement('input')
    input.type = 'text'
    input.value = effective
    input.spellcheck = false
    input.dataset.tooltip = el.morphId
      ? t('Morphs as {id}, overriding its own id. Set it back to {own} to clear.', { id: effective, own: el.id })
      : t('Elements sharing a morph id morph into each other across slides. Change this (or pick below) to pair with an element on another slide.')
    input.addEventListener('change', () => {
      const err = this.setMorphId(el, input.value)
      if (err) { warn.textContent = err; warn.style.display = ''; input.value = effective }
    })
    this.row('Morph id', input)

    const targets = this.morphTargets(el)
    // `|| el.morphId`: a paired element with no OTHER slide to pair with still
    // needs the picker — otherwise there is nowhere to unpair from.
    if (targets.length || el.morphId) {
      const sel = document.createElement('select')
      const none = document.createElement('option')
      none.value = ''
      none.textContent = t('(pick an element)')
      sel.appendChild(none)
      // Clearing an override had no affordance: the documented way is to retype
      // the element's own id into the field above, which means knowing what it
      // was (issue #54). Offer it as a choice instead.
      if (el.morphId) {
        const un = document.createElement('option')
        un.value = UNPAIR
        un.textContent = t('Don’t pair — use its own id')
        sel.appendChild(un)
      }
      for (const tgt of targets) {
        const o = document.createElement('option')
        o.value = tgt.key
        o.textContent = tgt.label
        if (tgt.key === effective) o.selected = true
        sel.appendChild(o)
      }
      sel.addEventListener('change', () => {
        if (!sel.value) return
        // writing the element's OWN id is what clears the override
        const err = this.setMorphId(el, sel.value === UNPAIR ? el.id : sel.value)
        if (err) { warn.textContent = err; warn.style.display = '' }
      })
      this.row('Pair with', sel)
    }

    this.host.appendChild(warn)
  }

  /** "Morph-Ansicht…": both neighbour slides side by side, pairs joined by dotted lines (editor/morphview.ts) */
  private morphViewButton(): HTMLButtonElement {
    const b = document.createElement('button')
    b.className = 'ed-btn ed-btn-block'
    b.textContent = t('Morph-Ansicht…')
    this.hintOn(b, 'Zeigt diese und die nächste Folie nebeneinander; was ineinander morpht, ist mit gepunkteten Linien verbunden. Paare entstehen per Klick links und rechts, ohne Namen einzugeben.')
    b.addEventListener('click', () => {
      const i = this.store.currentIndex
      openMorphView(this.store, i >= this.store.doc.slides.length - 1 ? i - 1 : i)
    })
    return b
  }

  /** Slide panel: how this slide morphs with its neighbours, plus the morph view. */
  private buildSlideMorph() {
    const slides = this.store.doc.slides
    const i = this.store.currentIndex
    const keys = (k: number) => new Set((slides[k]?.elements ?? []).map(morphKey))
    const here = keys(i)
    const count = (k: number) => [...keys(k)].filter((x) => here.has(x)).length
    const pairsWith = (k: number) => {
      const n = count(k)
      return n === 1 ? t('1 Paar mit Folie {s}', { s: String(k + 1) }) : t('{n} Paare mit Folie {s}', { n: String(n), s: String(k + 1) })
    }
    this.section(t('Morph'))
    const p = document.createElement('p')
    p.className = 'ed-hint'
    const parts: string[] = []
    if (i > 0) parts.push(pairsWith(i - 1))
    if (i < slides.length - 1) parts.push(pairsWith(i + 1))
    p.textContent = parts.join(' · ') || t('Nur eine Folie')
    this.host.appendChild(p)
    if (slides.length > 1) this.host.appendChild(this.morphViewButton())
  }

  /** Set or clear an element's morph-key override. Writing the element's own
   *  id clears it. Returns an inline error message, or null on success. */
  private setMorphId(el: SlideElement, raw: string): string | null {
    const clean = raw.trim().replace(/[^A-Za-z0-9._-]/g, '')
    if (!clean) return t('Morph id can’t be empty.')
    const next = clean === el.id ? undefined : clean
    const effective = next ?? el.id
    const clash = this.store.slide.elements.some(
      (e) => e.id !== el.id && morphKey(e) === effective)
    if (clash) return t('Another element on this slide already uses that morph id.')
    this.mutate(el.id, (e) => {
      if (next === undefined) delete e.morphId
      else e.morphId = next
    }, true)
    return null
  }

  /** Distinct morph keys present on OTHER slides, each with a readable label,
   *  for the "Pair with" picker. Skips keys that already sit on this slide
   *  (they'd collide) and our own default key. */
  private morphTargets(el: SlideElement): Array<{ key: string; label: string }> {
    const here = new Set(
      this.store.slide.elements.filter((e) => e.id !== el.id).map(morphKey))
    const seen = new Map<string, string>()
    this.store.doc.slides.forEach((s, i) => {
      if (s.id === this.store.slide.id) return
      for (const e of s.elements) {
        const key = morphKey(e)
        if (key === el.id || here.has(key) || seen.has(key)) continue
        seen.set(key, `${t('Slide')} ${i + 1} · ${this.morphElDesc(e)}`)
      }
    })
    return [...seen].map(([key, label]) => ({ key, label }))
  }

  /** Short human label for an element in the morph picker. */
  private morphElDesc(e: SlideElement): string {
    if (e.type === 'text') {
      const txt = (e as TextElement).html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()
      if (txt) return `"${txt.slice(0, 24)}"`
    }
    // Capitalize to hit the existing insert-menu catalog keys (Text/Image/…).
    return t(e.type.charAt(0).toUpperCase() + e.type.slice(1))
  }

  /** fx + link — how the element behaves while presenting. */
  private buildPresentingProps(el: SlideElement) {
    this.section(t('Presenting'))
    const setFx = (patch: Partial<NonNullable<SlideElement['fx']>>) =>
      this.mutate(el.id, (e) => {
        const fx = { ...(e.fx ?? {}), ...patch }
        if (!fx.enter && !fx.countUp && !fx.ambient && !fx.loop && !fx.step) delete e.fx
        else e.fx = fx
      }, true)

    this.row('Enter', this.select(
      ['none', 'fade', 'fade-up', 'fade-down', 'slide-left', 'slide-right', 'slide-up', 'slide-down'],
      el.fx?.enter ?? 'none',
      (v) => setFx(v === 'none'
        ? { enter: undefined, enterDur: undefined }
        : { enter: v as NonNullable<typeof el.fx>['enter'] })))
    if (el.fx?.enter) {
      // per-kind default (slide-* 0.75s, fade-* 0.55s); lower = snappier
      this.row('Enter secs', this.number(
        el.fx.enterDur ?? (el.fx.enter.startsWith('slide-') ? 0.75 : 0.55), 0.05,
        (v, fin) => { if (fin) setFx({ enterDur: Math.max(v, 0.05) }) }))
    }
    // "Animate on click": hidden until the n-th → on this slide (0 = with the
    // slide). The element's own Enter plays when its step comes, or a plain fade.
    this.row('Schritt', this.number(el.fx?.step ?? 0, 1,
      (v, fin) => { if (fin) setFx({ step: v >= 1 ? Math.floor(v) : undefined }) }))
    if (el.fx?.step) {
      const hint = document.createElement('p')
      hint.className = 'ed-hint'
      hint.textContent = t('Versteckt, bis in der Präsentation → zum {n}. Mal auf dieser Folie gedrückt wird.', { n: String(el.fx.step) })
      this.host.appendChild(hint)
    }
    this.row('Count up', this.select(
      ['off', 'on'], el.fx?.countUp ? 'on' : 'off',
      (v) => setFx({ countUp: v === 'on' ? true : undefined, countFrom: v === 'on' ? el.fx?.countFrom : undefined })))
    if (el.fx?.countUp) {
      this.row('von:', this.number(
        el.fx.countFrom ?? 0, 1,
        (v) => setFx({ countFrom: v })))
      this.row('Sekunden', this.number(
        el.fx.countDuration ?? 1.15, 0.05,
        (v, fin) => { if (fin) setFx({ countDuration: Math.max(v, 0.05) }) }))
    }
    this.row('Ambient', this.select(
      ['none', 'kenburns'], el.fx?.ambient ?? 'none',
      (v) => setFx(v === 'none' ? { ambient: undefined, ken: undefined } : { ambient: 'kenburns' })))
    if (el.fx?.ambient === 'kenburns') {
      const ken = el.fx.ken ?? {}
      const dir = ken.dir ?? 'drift'
      const setKen = (patch: Partial<NonNullable<NonNullable<SlideElement['fx']>['ken']>>) =>
        setFx({ ken: { ...ken, ...patch } })
      this.row('Zoom', this.select(
        ['drift', 'zoom-out', 'zoom-in'],
        dir === 'out' ? 'zoom-out' : dir === 'in' ? 'zoom-in' : 'drift',
        (v) => {
          const d = v === 'zoom-out' ? 'out' : v === 'zoom-in' ? 'in' : 'drift'
          // give each style its natural pace when switching
          setFx({ ken: d === 'drift' ? undefined : { dir: d, scale: 1.06, duration: 2.5 } })
        }))
      this.row('Zoom %', this.number(
        Math.round(((ken.scale ?? (dir === 'drift' ? 1.1 : 1.06)) - 1) * 100), 1,
        (v, fin) => { if (fin) setKen({ scale: 1 + Math.min(Math.max(v, 0), 100) / 100 }) }))
      this.row('Zoom secs', this.number(
        ken.duration ?? (dir === 'drift' ? 26 : 2.5), 0.1,
        (v, fin) => { if (fin) setKen({ duration: Math.max(v, 0.1) }) }))
    }

    // continuous loop animation
    const loop = el.fx?.loop
    this.row('Loop animation', this.select(
      ['none', 'dash-march', 'motion-path'],
      loop?.type ?? 'none',
      (v) => setFx({
        loop: v === 'none' ? undefined
          : v === 'dash-march' ? { type: 'dash-march', distance: 18, duration: (loop as any)?.duration ?? 1.4 }
          : { type: 'motion-path', path: (loop as any)?.path ?? 'M 0 0 L 100 0', duration: (loop as any)?.duration ?? 3 },
      })))
    if (loop) {
      this.row('Loop secs', this.number(loop.duration ?? 2, 0.1, (v, fin) =>
        this.mutate(el.id, (e) => { if (e.fx?.loop) e.fx.loop.duration = Math.max(v, 0.1) }, fin)))
      if (loop.type === 'motion-path') {
        const path = document.createElement('input')
        path.type = 'text'
        path.value = loop.path
        path.title = t('SVG path the element travels along, relative to its position')
        path.addEventListener('change', () =>
          this.mutate(el.id, (e) => { if (e.fx?.loop?.type === 'motion-path') e.fx.loop.path = path.value }, true))
        this.row('Path', path)

        // lap easing — the tempo of a whole lap (per-anchor speed is edited on canvas)
        this.row('Lap easing', this.labeledSelect(
          [['none', t('Constant')], ['sine.inOut', t('Ease in-out')], ['power2.in', t('Ease in')], ['power2.out', t('Ease out')]],
          (loop as { ease?: string }).ease ?? 'none',
          (v) => this.mutate(el.id, (e) => {
            const lp = e.fx?.loop
            if (lp?.type !== 'motion-path') return
            if (v === 'none') delete lp.ease; else lp.ease = v
          }, true)))

        const editPath = document.createElement('button')
        editPath.className = 'ed-btn ed-btn-block'
        editPath.textContent = t('✎ Edit path on canvas')
        editPath.dataset.tooltip = t('Drag points to reshape · double-click to add/remove · scroll a point to change its speed. Tip: on the canvas, scroll a point to make the element dwell there or rush past it.')
        editPath.addEventListener('click', () =>
          document.dispatchEvent(new CustomEvent('bento:edit-path', { detail: { id: el.id } })))
        this.host.appendChild(editPath)
      }
    }

    // hover-reveal set membership
    const soh = document.createElement('input')
    soh.type = 'text'
    soh.placeholder = t('always visible')
    soh.value = el.showOnHover ?? ''
    soh.title = "Only visible while an element with this group is hovered (slide hover: 'reveal')"
    soh.addEventListener('change', () => {
      this.mutate(el.id, (e) => {
        if (soh.value) e.showOnHover = soh.value
        else delete e.showOnHover
      }, true)
      // follow the element into its new set so it stays visible/editable
      this.store.hoverPreview = soh.value || null
      this.store.emit('current')
    })
    this.row('Show on hover', soh)

    // group tag (hover focus & interaction targeting)
    const group = document.createElement('input')
    group.type = 'text'
    group.placeholder = t('none')
    group.value = el.group ?? ''
    group.addEventListener('change', () =>
      this.mutate(el.id, (e) => {
        if (group.value) e.group = group.value
        else delete e.group
      }, true))
    this.row('Group', group)

    // link → slide picker
    const sel = document.createElement('select')
    const none = document.createElement('option')
    none.value = ''
    none.textContent = t('none')
    sel.appendChild(none)
    this.store.doc.slides.forEach((s, i) => {
      const o = document.createElement('option')
      o.value = s.id
      o.textContent = this.slideLabel(s, i)
      if (el.link === s.id) o.selected = true
      sel.appendChild(o)
    })
    if (isWebUrl(el.link)) {
      const web = document.createElement('option')
      web.value = el.link
      web.textContent = t('Webseite (unten)')
      web.selected = true
      sel.appendChild(web)
    }
    sel.addEventListener('change', () =>
      this.mutate(el.id, (e) => {
        if (sel.value) e.link = sel.value
        else delete e.link
      }, true))
    this.row('Link to', sel)
    // Oder eine Webseite: öffnet während der Präsentation in einem neuen Tab.
    const url = document.createElement('input')
    url.type = 'url'
    url.placeholder = 'https://…'
    url.value = isWebUrl(el.link) ? el.link : ''
    url.addEventListener('change', () => {
      const v = url.value.trim()
      if (v && !isWebUrl(v)) {
        this.toast(t('Das sieht nicht wie eine Webadresse aus — sie sollte mit https:// beginnen'))
        url.value = isWebUrl(el.link) ? el.link : ''
        return
      }
      this.mutate(el.id, (e) => {
        if (v) e.link = v
        else if (isWebUrl(e.link)) delete e.link
      }, true)
    })
    this.row('Web-Link', url)

    // one-click interactivity: duplicate this slide as a hidden state
    // (element ids preserved ⇒ it morphs) and link this element to it
    const makeState = document.createElement('button')
    makeState.className = 'ed-btn ed-btn-block'
    makeState.textContent = t('＋ New state linked from this element')
    makeState.title = t('Duplicates this slide as a hidden interactive state and links the selected element to it')
    makeState.addEventListener('click', () => this.createLinkedState(el))
    this.host.appendChild(makeState)
  }

  /**
   * Re-sync an interactive state with its parent: parent elements missing
   * here (added since the state was created) come in, ordering follows the
   * parent, and this state's own versions of shared elements — its whole
   * point — stay untouched. Elements unique to this state stay on top.
   */
  private syncStateFromParent() {
    const state = this.store.slide
    const parent = this.store.doc.slides.find((s) => s.id === state.stateOf)
    if (!parent) return
    const own = new Map(state.elements.map((e) => [e.id, e]))
    // sync only makes sense for states that share lineage with the parent —
    // otherwise "merging" would just stack two full copies of everything
    const shared = parent.elements.filter((pe) => own.has(pe.id)).length
    if (state.elements.length && !shared) {
      this.toast('This state shares no element ids with its parent — nothing to sync against')
      return
    }
    let added = 0
    const merged: SlideElement[] = parent.elements.map((pe) => {
      const mine = own.get(pe.id)
      if (mine) {
        own.delete(pe.id)
        return mine
      }
      added++
      return JSON.parse(JSON.stringify(pe))
    })
    const extras = [...own.values()] // this state's additions, kept on top
    this.store.commit(() => {
      this.store.slide.elements = [...merged, ...extras]
    })
    this.store.select([])
    const bits = [added ? `${added} new element${added > 1 ? 's' : ''} pulled in` : 'nothing new in the parent']
    if (extras.length) bits.push(`${extras.length} state-only element${extras.length > 1 ? 's' : ''} kept`)
    this.toast(`Synced — ${bits.join('; ')}`)
  }

  private toast(message: string) {
    document.querySelector('.ed-toast')?.remove()
    const t = document.createElement('div')
    t.className = 'ed-toast'
    t.textContent = message
    document.body.appendChild(t)
    setTimeout(() => t.classList.add('show'))
    setTimeout(() => {
      t.classList.remove('show')
      setTimeout(() => t.remove(), 300)
    }, 2600)
  }

  /** Duplicate the current slide as a hidden state and link `el` to it. */
  private createLinkedState(el: SlideElement) {
    const src = this.store.slide
    const clone = JSON.parse(JSON.stringify(src)) as typeof src
    clone.id = uid('slide')
    clone.stateOf = src.stateOf ?? src.id // states of a state share one parent
    clone.name = `${src.name ?? 'state'} ${this.store.doc.slides.filter((s) => s.stateOf === clone.stateOf).length + 2}`
    clone.transition = 'morph'
    delete (clone as any).hover // inherit nothing implicit; user can re-enable
    if (src.hover) clone.hover = { ...src.hover }
    // insert right after the parent and its existing states, keeping the
    // family together in the slide list
    const parentIdx = this.store.doc.slides.findIndex((s) => s.id === clone.stateOf)
    let insertAt = parentIdx + 1
    while (this.store.doc.slides[insertAt]?.stateOf === clone.stateOf) insertAt++
    this.store.commit(() => {
      this.store.doc.slides.splice(insertAt, 0, clone)
      const live = this.store.element(el.id)
      if (live) live.link = clone.id
    }, 'slides')
    this.store.goTo(insertAt)
  }

  /** Human label for a slide in pickers. */
  private slideLabel(s: { id: string; name?: string; stateOf?: string }, i: number): string {
    const linear = this.store.doc.slides.slice(0, i + 1).filter((x) => !x.stateOf).length
    if (s.stateOf) {
      const p = this.store.doc.slides.findIndex((x) => x.id === s.stateOf)
      const pn = this.store.doc.slides.slice(0, p + 1).filter((x) => !x.stateOf).length
      return `state of ${pn}${s.name ? ` — ${s.name}` : ''}`
    }
    return `slide ${linear}${s.name ? ` — ${s.name}` : ''}`
  }

  /**
   * "Fit height to text" — set `h` to exactly what the content needs.
   *
   * A box that is too short lets its text spill over whatever sits below, and
   * one that is too tall throws off vertical alignment against its neighbours;
   * neither is visible in the numbers. The button reports the delta so it is
   * obvious whether anything was wrong before you press it.
   */
  private buildFitHeight(el: TextElement) {
    if (!el.html?.trim()) return // nothing to measure yet
    const m = measureElement(el, this.store.doc)
    const delta = m.height - el.h
    const fit = document.createElement('button')
    fit.className = 'ed-btn ed-btn-block'
    fit.textContent = t('Fit height to text')
    fit.title = t('The text needs {need}px and the box is {have}px',
      { need: String(m.height), have: String(el.h) })
    if (delta === 0) fit.setAttribute('disabled', '')
    fit.addEventListener('click', () => {
      // measure again at click time — the text may have been edited since the
      // panel was built, and a stale height is worse than no button
      const fresh = measureElement(this.store.element(el.id) as TextElement, this.store.doc)
      this.mutate(el.id, (e) => { e.h = fresh.height }, true)
    })
    this.host.appendChild(fit)
  }

  /** Binary search over fontSize for the largest size whose wrapped text
   *  still fits the box's current width and height — same principle as
   *  https://pretextjs.dev/fit-text-to-container, using measureText's own
   *  fits:boolean at each candidate size rather than DOM measurement of a
   *  live element (this editor already has the former, not the latter). */
  private buildFitFontSize(el: TextElement) {
    if (!el.html?.trim()) return
    const fitBtn = document.createElement('button')
    fitBtn.className = 'ed-btn ed-btn-block'
    fitBtn.textContent = t('Schrift an Rahmen anpassen')
    fitBtn.dataset.tooltip = t('Findet die größtmögliche Schriftgröße, bei der der Text noch in die Box passt (Breite und Höhe).')
    fitBtn.addEventListener('click', () => {
      const fresh = this.store.element(el.id) as TextElement
      const size = fitFontSizeToBox({
        html: fresh.html, w: fresh.w, h: fresh.h,
        fontFamily: fresh.fontFamily, fontWeight: fresh.fontWeight,
        lineHeight: fresh.lineHeight, letterSpacing: fresh.letterSpacing,
      }, this.store.doc)
      this.mutate(el.id, (e) => { (e as TextElement).fontSize = size }, true)
    })
    this.host.appendChild(fitBtn)
    this.row(t('Automatisch anpassen'), this.toggle(!!el.autoFitFontSize, (v) =>
      this.mutate(el.id, (e) => {
        if (v) (e as TextElement).autoFitFontSize = true
        else delete (e as TextElement).autoFitFontSize
      }, true)))
  }

  /** "Feld einfügen": drops a {{token}} at the end of the text (discussion
   *  #381 — the tokens resolved since long before this, but nothing in the
   *  editor said so). Date and time offer presets whose labels show TODAY in
   *  that shape, so the choice is made by eye; the pattern is in the token
   *  for anyone who wants to edit it. Appends rather than inserts at a caret:
   *  choosing from the panel blurs the text box and commits the edit, so
   *  there is no caret to honour — the token lands at the end, inside the
   *  last block, and the author moves it like any other text. */
  private buildFieldPicker(el: TextElement) {
    const now = new Date()
    const fmt = (token: string) => { const m = /^\{\{(?:date|time):(.*)\}\}$/.exec(token); return m ? formatDate(now, m[1]) : '' }
    const pairs: Array<[string, string]> = [['', t('Feld einfügen…')]]
    for (const p of DATE_PRESETS) pairs.push([p.token, p.token === '{{date}}' ? t(p.label) : `${t('Datum')} — ${fmt(p.token)}`])
    for (const p of TIME_PRESETS) pairs.push([p.token, p.token === '{{time}}' ? t(p.label) : `${t('Uhrzeit')} — ${fmt(p.token)}`])
    for (const p of OTHER_FIELDS) pairs.push([p.token, t(p.label)])
    const sel = this.labeledSelect(pairs, '', (token) => {
      if (!token) return
      this.mutate(el.id, (e) => {
        const tx = e as TextElement
        const html = tx.html ?? ''
        // inside the last block if there is one, so the token joins the last
        // line rather than starting a stray one after </p>
        const m = /<\/(p|div|li)>\s*$/i.exec(html)
        const at = m ? m.index : html.length
        const sep = at > 0 && !/[\s>]$/.test(html.slice(0, at)) ? ' ' : ''
        tx.html = html.slice(0, at) + sep + token + html.slice(at)
      }, true)
      sel.value = ''
    })
    sel.title = t('Seitenzahl, Datum, Uhrzeit, Titel und Dokumenteigenschaften — werden beim Anzeigen der Folie aufgelöst. Datum und Uhrzeit können ein Format festlegen: {{date:M/D/YY}}; im Text direkt bearbeitbar.')
    this.row('Feld', sel)
  }

  private buildTextProps(el: TextElement) {
    this.painter.attach(this.section(t('Typography'), 'While editing: ⌘B/⌘I/⌘U · markdown auto-converts — **bold** *italic* `code` ~~strike~~ and "- " bullets; pasting markdown converts too. Escape with \\ or press ⌘Z right after to keep the literal characters.'), el)
    this.row('Role', this.select(
      ['none', 'title', 'subtitle', 'body', 'kicker'],
      el.role ?? 'none',
      (v) => this.mutate(el.id, (e) => {
        if (v === 'none') delete e.role
        else e.role = v
      }, true)))
    this.buildFitHeight(el)
    this.buildFieldPicker(el)
    this.buildFitFontSize(el)
    this.row('Font', this.fontSelect(el))
    // Shown in POINTS (the unit office users know); the model stores slide-space
    // px. 1pt = 4/3 px at the slide's 96dpi space, so 32px = 24pt exactly.
    this.row('Size (pt)', this.number(Math.round(el.fontSize * 0.75 * 10) / 10, 1, (v, fin) =>
      this.mutate(el.id, (e) => {
        const te = e as TextElement
        te.fontSize = Math.round(Math.max(v, 3) * (4 / 3) * 100) / 100
        te.html = this.clearCssPropFromHtml(te.html, 'font-size')
      }, fin),
      { prop: 'font-size', toCss: (v) => `${Math.round(Math.max(v, 3) * (4 / 3) * 100) / 100}px` }))
    this.row('Weight', this.weightSelect(el))
    // Text fill: a solid colour, or a multi-stop gradient painted into the glyphs.
    const tgrad = el.colorGradient
    this.row('Fill style', this.labeledSelect(fillStyles(), tgrad ? 'gradient' : 'solid', (v) =>
      this.mutate(el.id, (e) => {
        const tx = e as TextElement
        if (v === 'gradient') {
          const base = parseColor(tx.color)
          tx.colorGradient ??= {
            angle: 90,
            stops: [
              { at: 0, color: combineColor(base.hex, Math.max(base.a, 1)) },
              { at: 1, color: '#5B8DEF' },
            ],
          }
        } else {
          delete tx.colorGradient
        }
      }, true)))
    if (!tgrad) {
      this.row('Color', this.color(el.color, (v, fin) =>
        this.mutate(el.id, (e) => {
          const te = e as TextElement
          te.color = v
          te.html = this.clearCssPropFromHtml(te.html, 'color')
        }, fin),
        'color'))
    } else {
      this.row('Grad. angle', this.number(tgrad.angle, 1, (v, fin) =>
        this.mutate(el.id, (e) => {
          const g = (e as TextElement).colorGradient
          if (g) g.angle = v
        }, fin)))
      tgrad.stops.forEach((stop, i) => {
        const wrap = document.createElement('div')
        wrap.className = 'ed-gradstop'
        const at = this.number(Math.round(stop.at * 100), 1, (v, fin) =>
          this.mutate(el.id, (e) => {
            const g = (e as TextElement).colorGradient
            if (g?.stops[i]) g.stops[i].at = Math.min(Math.max(v / 100, 0), 1)
          }, fin))
        at.title = t('Position %')
        const color = this.colorAlpha(stop.color, (v, fin) =>
          this.mutate(el.id, (e) => {
            const g = (e as TextElement).colorGradient
            if (g?.stops[i]) g.stops[i].color = v
          }, fin))
        wrap.append(at, color)
        if (tgrad.stops.length > 2) {
          const del = document.createElement('button')
          del.className = 'ed-btn ed-btn-icon'
          del.textContent = '✕'
          del.title = t('Remove stop')
          del.addEventListener('click', () =>
            this.mutate(el.id, (e) => {
              const g = (e as TextElement).colorGradient
              if (g && g.stops.length > 2) g.stops.splice(i, 1)
            }, true))
          wrap.appendChild(del)
        }
        this.row(`Stop ${i + 1}`, wrap)
      })
      const addStop = document.createElement('button')
      addStop.className = 'ed-btn ed-btn-block'
      addStop.textContent = t('＋ Add stop')
      addStop.addEventListener('click', () =>
        this.mutate(el.id, (e) => {
          const g = (e as TextElement).colorGradient
          if (!g) return
          const mid = g.stops[Math.floor(g.stops.length / 2)]
          g.stops.push({ at: 0.5, color: mid?.color ?? '#808080' })
          g.stops.sort((a, b) => a.at - b.at)
        }, true))
      this.host.appendChild(addStop)
    }
    this.row('Align', this.select(['left', 'center', 'right', 'justify'], el.align, (v) =>
      this.mutate(el.id, (e) => { (e as TextElement).align = v as TextElement['align'] }, true), 'ed-select-narrow'))
    this.row('↕ Ausrichtung', this.select(['top', 'middle', 'bottom'], el.valign, (v) =>
      this.mutate(el.id, (e) => { (e as TextElement).valign = v as TextElement['valign'] }, true), 'ed-select-narrow'))
    this.row('Line height', this.number(el.lineHeight, 0.05, (v, fin) =>
      this.mutate(el.id, (e) => { (e as TextElement).lineHeight = Math.max(v, 0.5) }, fin)))
    this.row('Laufweite', this.number(el.letterSpacing ?? 0, 0.5, (v, fin) =>
      this.mutate(el.id, (e) => {
        const te = e as TextElement
        te.letterSpacing = v
        te.html = this.clearCssPropFromHtml(te.html, 'letter-spacing')
      }, fin),
      { prop: 'letter-spacing', toCss: (v) => `${v}px` }))

    // Outline / hollow glyphs via -webkit-text-stroke. Width 0 = off; 'hollow'
    // makes the glyph interior transparent (the classic outlined section word).
    const ts = el.textStroke
    this.row('Outline', this.number(ts?.width ?? 0, 0.5, (v, fin) =>
      this.mutate(el.id, (e) => {
        const tx = e as TextElement
        if (v > 0) tx.textStroke = { color: '#1E2A3A', ...(tx.textStroke ?? {}), width: v }
        else delete tx.textStroke
      }, fin)))
    if (ts && ts.width) {
      this.row('Outline color', this.colorAlpha(ts.color, (v, fin) =>
        this.mutate(el.id, (e) => {
          const g = (e as TextElement).textStroke
          if (g) g.color = v
        }, fin)))
      this.row('Interior', this.select(['filled', 'hollow'], ts.fill === 'none' ? 'hollow' : 'filled', (v) =>
        this.mutate(el.id, (e) => {
          const g = (e as TextElement).textStroke
          if (g) { if (v === 'hollow') g.fill = 'none'; else delete g.fill }
        }, true)))
    }

    const embed = document.createElement('button')
    embed.className = 'ed-btn ed-btn-block'
    embed.textContent = t('＋ Embed font file…')
    embed.title = t('Bundle a .woff2/.woff/.ttf/.otf into this file and use it here')
    embed.addEventListener('click', () => this.embedFont(el))
    this.host.appendChild(embed)
  }

  /**
   * Font picker: theme default, curated system stacks, fonts embedded in the
   * document, and (if unmatched) the element's current custom stack. Options
   * render in their own face so the menu previews itself.
   */
  private fontSelect(el: TextElement): HTMLElement {
    const sel = document.createElement('select')
    const current = el.fontFamily ?? ''
    const add = (label: string, value: string, selected: boolean) => {
      const o = document.createElement('option')
      o.value = value
      o.textContent = label
      o.style.fontFamily = value || 'inherit'
      o.selected = selected
      sel.appendChild(o)
      return o
    }
    const curFirst = firstFamily(current)
    let matched = false
    add('theme default', '', current === '')
    for (const f of this.store.doc.fonts ?? []) {
      const hit = !matched && (current === f.family || curFirst === firstFamily(f.family))
      if (hit) matched = true
      add(`${f.family} (embedded)`, f.family, hit)
    }
    for (const c of FONT_CHOICES) {
      const hit = !matched && current !== '' && curFirst === firstFamily(c.stack)
      if (hit) matched = true
      add(c.label, c.stack, hit)
    }
    if (current && !matched) add(curFirst || 'custom', current, true)
    let session: ReturnType<PropsPanel['startSelectionEditSession']> = null
    sel.addEventListener('pointerdown', () => {
      if (!session) session = this.startSelectionEditSession('font-family')
    })
    sel.addEventListener('blur', () => { session?.end(); session = null })
    sel.addEventListener('change', () => {
      if (session) { session.apply(sel.value || 'inherit'); return }
      this.mutate(el.id, (e) => {
        const te = e as TextElement
        te.fontFamily = sel.value
        te.html = this.clearCssPropFromHtml(te.html, 'font-family')
      }, true)
    })
    return sel
  }

  /** Bundle a font file into the document and apply it to this element. */
  embedFont(el?: TextElement) {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = '.woff2,.woff,.ttf,.otf'
    input.addEventListener('change', () => {
      const file = input.files?.[0]
      if (!file) return
      const reader = new FileReader()
      reader.onload = () => {
        const family = file.name.replace(/\.[a-z0-9]+$/i, '').replace(/[-_]+/g, ' ').trim() || 'Embedded font'
        const asset = `font_${family.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`
        this.store.commit(() => {
          const doc = this.store.doc
          doc.assets = { ...(doc.assets ?? {}), [asset]: String(reader.result) }
          doc.fonts = [...(doc.fonts ?? []).filter((f) => f.family !== family), { family, asset }]
          // from the ribbon: every selected text box gets the new font
          const ids = el ? [el.id] : this.store.selectedElements.filter((x) => x.type === 'text').map((x) => x.id)
          for (const id of ids) {
            const live = this.store.element(id)
            if (live && live.type === 'text') live.fontFamily = family
          }
        })
        injectFonts(this.store.doc)
        this.toast(`"${family}" embedded into this file`)
      }
      reader.readAsDataURL(file)
    })
    input.click()
  }

  private buildShapeProps(el: ShapeElement) {
    this.painter.attach(this.section(t('Fill & stroke')), el)
    const grad = el.fillGradient
    this.row('Fill style', this.labeledSelect(fillStyles(), grad ? 'gradient' : 'solid', (v) =>
      this.mutate(el.id, (e) => {
        const s = e as ShapeElement
        if (v === 'gradient') {
          const base = parseColor(s.fill)
          s.fillGradient ??= {
            angle: 180,
            stops: [
              { at: 0, color: combineColor(base.hex, Math.max(base.a, 0.85)) },
              { at: 1, color: combineColor(base.hex, 0) },
            ],
          }
        } else {
          delete s.fillGradient
        }
      }, true)))

    if (!grad) {
      this.row('Fill', this.colorAlpha(el.fill, (v, fin) =>
        this.mutate(el.id, (e) => { (e as ShapeElement).fill = v }, fin)))
    } else {
      this.row('Grad. angle', this.number(grad.angle, 1, (v, fin) =>
        this.mutate(el.id, (e) => {
          const g = (e as ShapeElement).fillGradient
          if (g) g.angle = v
        }, fin)))
      grad.stops.forEach((stop, i) => {
        const wrap = document.createElement('div')
        wrap.className = 'ed-gradstop'
        const at = this.number(Math.round(stop.at * 100), 1, (v, fin) =>
          this.mutate(el.id, (e) => {
            const g = (e as ShapeElement).fillGradient
            if (g?.stops[i]) g.stops[i].at = Math.min(Math.max(v / 100, 0), 1)
          }, fin))
        at.title = t('Position %')
        const color = this.colorAlpha(stop.color, (v, fin) =>
          this.mutate(el.id, (e) => {
            const g = (e as ShapeElement).fillGradient
            if (g?.stops[i]) g.stops[i].color = v
          }, fin))
        wrap.append(at, color)
        if (grad.stops.length > 2) {
          const del = document.createElement('button')
          del.className = 'ed-btn ed-btn-icon'
          del.textContent = '✕'
          del.title = t('Remove stop')
          del.addEventListener('click', () =>
            this.mutate(el.id, (e) => {
              const g = (e as ShapeElement).fillGradient
              if (g && g.stops.length > 2) g.stops.splice(i, 1)
            }, true))
          wrap.appendChild(del)
        }
        this.row(`Stop ${i + 1}`, wrap)
      })
      const add = document.createElement('button')
      add.className = 'ed-btn ed-btn-block'
      add.textContent = t('＋ Add stop')
      add.addEventListener('click', () =>
        this.mutate(el.id, (e) => {
          const g = (e as ShapeElement).fillGradient
          if (!g) return
          const mid = g.stops[Math.floor(g.stops.length / 2)]
          g.stops.push({ at: 0.5, color: mid?.color ?? '#808080' })
          g.stops.sort((a, b) => a.at - b.at)
        }, true))
      this.host.appendChild(add)
    }

    const SHAPE_KINDS: ShapeKind[] = ['rect', 'ellipse', 'triangle', 'arrow', 'polygon', 'line']
    this.row('Shape', this.select(SHAPE_KINDS, el.shape, (v) =>
      this.mutate(el.id, (e) => { (e as ShapeElement).shape = v as ShapeKind }, true)))
    this.row('Stroke', this.colorAlpha(el.stroke === 'transparent' ? 'rgba(30, 42, 58, 0)' : el.stroke, (v, fin) =>
      this.mutate(el.id, (e) => { (e as ShapeElement).stroke = v }, fin)))
    this.row('Stroke width', this.number(el.strokeWidth, 0.5, (v, fin) =>
      this.mutate(el.id, (e) => { (e as ShapeElement).strokeWidth = Math.max(v, 0) }, fin)))
    this.row('Line style', this.select(
      ['solid', 'dashed', 'dotted'],
      el.strokeStyle ?? (el.strokeDash ? 'dashed' : 'solid'),
      (v) => this.mutate(el.id, (e) => {
        const s = e as ShapeElement
        s.strokeStyle = v === 'solid' ? undefined : (v as 'dashed' | 'dotted')
        if (v === 'solid') delete s.strokeDash // clear the legacy dash too
      }, true)))
    if (el.shape === 'line') {
      const ENDINGS = ['none', 'arrow', 'dot', 'bar']
      this.row('Start tip', this.select(ENDINGS, el.lineStart ?? 'none', (v) =>
        this.mutate(el.id, (e) => { (e as ShapeElement).lineStart = v === 'none' ? undefined : (v as LineEnding) }, true)))
      this.row('End tip', this.select(ENDINGS, el.lineEnd ?? 'none', (v) =>
        this.mutate(el.id, (e) => { (e as ShapeElement).lineEnd = v === 'none' ? undefined : (v as LineEnding) }, true)))
    }
    if (el.shape === 'rect') {
      this.row('Corner radius', this.number(el.radius, 1, (v, fin) =>
        this.mutate(el.id, (e) => { (e as ShapeElement).radius = Math.max(v, 0) }, fin)))
    }
    if (el.shape === 'polygon') {
      this.row('Sides', this.number(el.sides ?? 6, 1, (v, fin) =>
        this.mutate(el.id, (e) => { (e as ShapeElement).sides = Math.max(3, Math.min(12, Math.round(v))) }, fin)))
    }
  }

  /** Edit the live chart option in place; final=false while typing. */
  private editOption(id: string, fn: (o: Record<string, any>) => void, final = true) {
    this.mutate(id, (e) => { fn((e as ChartElement).option as Record<string, any>) }, final)
  }

  /** Native <select> with distinct value/label pairs (for model-word values). */
  private labeledSelect(pairs: Array<[string, string]>, value: string, onChange: (v: string) => void): HTMLSelectElement {
    const sel = document.createElement('select')
    for (const [v, label] of pairs) {
      const o = document.createElement('option')
      o.value = v; o.textContent = label
      if (v === value) o.selected = true
      sel.appendChild(o)
    }
    sel.addEventListener('change', () => onChange(sel.value))
    return sel
  }

  private buildChartProps(el: ChartElement) {
    const opt = el.option as Record<string, any>
    const series: any[] = Array.isArray(opt.series) ? opt.series : opt.series ? [opt.series] : []
    const isPie = series.some((s) => s?.type === 'pie')
    const isScatter = series.some((s) => s?.type === 'scatter')

    this.section(t('Chart'))
    // live table binding banner (if this chart tracks a table)
    if (el.source?.tableId) {
      const linkRow = document.createElement('div')
      linkRow.className = 'ed-chart-link'
      const label = document.createElement('span')
      const stillThere = this.store.slide.elements.some((e) => e.id === el.source!.tableId && e.type === 'table')
      label.textContent = stillThere ? t('🔗 Live-linked to a table') : t('🔗 Linked table not on this slide')
      const unlink = document.createElement('button')
      unlink.className = 'ed-btn'
      unlink.textContent = t('Unlink')
      unlink.title = t('Stop tracking the table; the chart keeps its current data')
      unlink.addEventListener('click', () => this.mutate(el.id, (e) => { delete (e as ChartElement).source }, true))
      linkRow.append(label, unlink)
      this.host.appendChild(linkRow)
    }
    this.row('Type', this.select(Object.keys(CHART_PRESETS), el.preset ?? 'bar', (v) =>
      this.mutate(el.id, (e) => {
        const c = e as ChartElement
        c.preset = v
        c.option = applyChartPalette(CHART_PRESETS[v](), this.store.doc.theme)
      }, true)))

    if (!isPie && !isScatter) this.buildChartCartesian(el, opt, series)
    else if (isPie) this.buildChartPie(el, series)

    // The escape hatch: the full option as JSON, for anything the UI omits.
    this.section(t('Advanced (JSON)'), 'The full chart option as JSON (pure data — use template-string formatters like {b}: {c}, never functions). Tooltips and zoom run while presenting.')
    const ta = document.createElement('textarea')
    ta.className = 'ed-chart-json'
    ta.rows = 12
    ta.spellcheck = false
    ta.value = JSON.stringify(el.option, null, 2)
    ta.addEventListener('change', () => {
      try {
        const parsed = JSON.parse(ta.value)
        ta.classList.remove('ed-invalid')
        this.mutate(el.id, (e) => { (e as ChartElement).option = parsed }, true)
      } catch { ta.classList.add('ed-invalid') }
    })
    this.host.appendChild(ta)
  }

  private static seriesColor(s: any, palette: string[] | undefined, i: number): string {
    const c = s?.type === 'line' ? s?.lineStyle?.color : s?.itemStyle?.color
    if (typeof c === 'string') return c
    const p = palette && palette.length ? palette : ['#5470c6', '#91cc75', '#fac858', '#ee6666']
    return p[i % p.length]
  }

  private static setSeriesColor(s: any, v: string) {
    if (s?.type === 'line') s.lineStyle = { ...(s.lineStyle ?? {}), color: v }
    else s.itemStyle = { ...(s.itemStyle ?? {}), color: v }
  }

  private buildChartCartesian(el: ChartElement, opt: Record<string, any>, series: any[]) {
    const yAxis: any[] = Array.isArray(opt.yAxis) ? opt.yAxis : opt.yAxis ? [opt.yAxis] : [{ type: 'value' }]
    const twoAxes = yAxis.length > 1

    this.row('Legend', this.toggle(!!opt.legend, (on) =>
      this.editOption(el.id, (o) => { if (on) o.legend = { bottom: 0 }; else delete o.legend })))

    this.row('Second axis', this.toggle(twoAxes, (on) => this.editOption(el.id, (o) => {
      const ss: any[] = Array.isArray(o.series) ? o.series : o.series ? [o.series] : []
      if (on) {
        const first = Array.isArray(o.yAxis) ? (o.yAxis[0] ?? {}) : (o.yAxis ?? {})
        o.yAxis = [{ type: 'value', ...first }, { type: 'value', name: t('Axis {n}', { n: 2 }) }]
        ss.forEach((s, i) => { if (s) s.yAxisIndex = i === 0 ? 0 : 1 })
      } else {
        o.yAxis = { type: 'value', ...(Array.isArray(o.yAxis) ? o.yAxis[0] : o.yAxis) }
        ss.forEach((s) => { if (s) delete s.yAxisIndex })
      }
    })))

    // --- series list --------------------------------------------------------
    this.section(t('Series'))
    const palette: string[] | undefined = Array.isArray(opt.color) ? opt.color : undefined
    series.forEach((s, i) => {
      const row = document.createElement('div')
      row.className = 'ed-series-row'
      const name = document.createElement('input')
      name.type = 'text'; name.className = 'ed-series-name'; name.value = s?.name ?? ''
      name.placeholder = t('Series {n}', { n: i + 1 })
      name.addEventListener('input', () => this.editOption(el.id, (o) => { o.series[i].name = name.value }, false))
      name.addEventListener('change', () => this.editOption(el.id, (o) => { o.series[i].name = name.value }, true))
      const type = this.labeledSelect([['bar', t('Bar')], ['line', t('Line')]], s?.type === 'line' ? 'line' : 'bar',
        (v) => this.editOption(el.id, (o) => { o.series[i].type = v }))
      row.append(name, type)
      if (twoAxes) {
        row.append(this.labeledSelect([['0', t('Left')], ['1', t('Right')]], String(Math.round(s?.yAxisIndex ?? 0)),
          (v) => this.editOption(el.id, (o) => { o.series[i].yAxisIndex = parseInt(v) })))
      }
      row.append(this.color(PropsPanel.seriesColor(s, palette, i), (v, final) =>
        this.editOption(el.id, (o) => PropsPanel.setSeriesColor(o.series[i], v), final)))
      const rm = this.opBtn('✕', t('Remove'), () => this.editOption(el.id, (o) => {
        o.series.splice(i, 1)
        if (o.series.length <= 1) { o.series.forEach((x: any) => x && delete x.yAxisIndex); if (Array.isArray(o.yAxis)) o.yAxis = o.yAxis[0] ?? { type: 'value' } }
      }))
      rm.classList.add('ed-series-rm')
      row.append(rm)
      this.host.appendChild(row)
    })
    const addRow = document.createElement('div')
    addRow.className = 'ed-chart-add'
    const addBtn = document.createElement('button')
    addBtn.className = 'ed-btn'
    addBtn.textContent = t('＋ Add series')
    addBtn.addEventListener('click', () => this.editOption(el.id, (o) => {
      const ss: any[] = Array.isArray(o.series) ? o.series : o.series ? [o.series] : []
      const n = (o.xAxis?.data?.length) || 4
      ss.push({ type: 'bar', name: t('Series {n}', { n: ss.length + 1 }), data: Array(n).fill(0) })
      o.series = ss
    }))
    addRow.appendChild(addBtn)
    this.host.appendChild(addRow)

    // --- per-axis min/max ---------------------------------------------------
    yAxis.forEach((ax, ai) => {
      const label = twoAxes ? (ai === 0 ? t('Left axis') : t('Right axis')) : t('Y axis')
      const wrap = document.createElement('div')
      wrap.className = 'ed-axis-range'
      const mk = (key: 'min' | 'max', ph: string) => {
        const inp = document.createElement('input')
        inp.type = 'number'; inp.placeholder = ph
        inp.value = typeof ax?.[key] === 'number' ? String(ax[key]) : ''
        const commit = (final: boolean) => this.editOption(el.id, (o) => {
          const a = Array.isArray(o.yAxis) ? o.yAxis[ai] : o.yAxis
          const raw = inp.value.trim()
          if (raw === '' || Number.isNaN(parseFloat(raw))) delete a[key]
          else a[key] = parseFloat(raw)
        }, final)
        inp.addEventListener('input', () => commit(false))
        inp.addEventListener('change', () => commit(true))
        return inp
      }
      wrap.append(mk('min', t('min')), mk('max', t('max')))
      this.row(label, wrap)
    })

    // --- data grid ----------------------------------------------------------
    this.buildChartGrid(el, opt, series)
  }

  /** Editable categories × series grid. Adding/removing rows keeps every
   *  series data array and the x-axis categories in lockstep. */
  private buildChartGrid(el: ChartElement, opt: Record<string, any>, series: any[]) {
    const cats: any[] = opt.xAxis?.data ?? []
    this.section(t('Data'))
    const dataHeading = this.host.lastElementChild
    if (dataHeading instanceof HTMLElement) this.hintOn(dataHeading, 'Tip: copy a range of cells in Excel or Calc (labels in the first column, one column per series), select this chart and press Ctrl+V / ⌘V to replace its data.')
    const scroll = document.createElement('div')
    scroll.className = 'ed-chart-grid-wrap'
    const table = document.createElement('table')
    table.className = 'ed-chart-grid'
    const thead = document.createElement('tr')
    const corner = document.createElement('th'); corner.textContent = ''
    thead.appendChild(corner)
    series.forEach((s, i) => {
      const th = document.createElement('th')
      th.textContent = s?.name || t('Series {n}', { n: i + 1 })
      thead.appendChild(th)
    })
    thead.appendChild(document.createElement('th'))
    table.appendChild(thead)

    const cellInput = (value: string, onCommit: (v: string, final: boolean) => void, numeric: boolean) => {
      const inp = document.createElement('input')
      inp.type = numeric ? 'number' : 'text'
      inp.value = value
      inp.addEventListener('input', () => onCommit(inp.value, false))
      inp.addEventListener('change', () => onCommit(inp.value, true))
      return inp
    }

    const rowCount = Math.max(cats.length, ...series.map((s) => (s?.data?.length ?? 0)))
    for (let r = 0; r < rowCount; r++) {
      const tr = document.createElement('tr')
      const cat = document.createElement('td')
      cat.appendChild(cellInput(String(cats[r] ?? ''), (v, final) => this.editOption(el.id, (o) => {
        if (!Array.isArray(o.xAxis?.data)) { o.xAxis = { ...(o.xAxis ?? { type: 'category' }), data: [] } }
        o.xAxis.data[r] = v
      }, final), false))
      tr.appendChild(cat)
      series.forEach((s, i) => {
        const td = document.createElement('td')
        td.appendChild(cellInput(String(s?.data?.[r] ?? ''), (v, final) => this.editOption(el.id, (o) => {
          const arr = o.series[i].data ?? (o.series[i].data = [])
          const n = parseFloat(v)
          arr[r] = Number.isNaN(n) ? 0 : n
        }, final), true))
        tr.appendChild(td)
      })
      const rmTd = document.createElement('td')
      rmTd.appendChild(this.opBtn('✕', t('Remove row'), () => this.editOption(el.id, (o) => {
        if (Array.isArray(o.xAxis?.data)) o.xAxis.data.splice(r, 1)
        o.series.forEach((s: any) => { if (Array.isArray(s?.data)) s.data.splice(r, 1) })
      })))
      tr.appendChild(rmTd)
      table.appendChild(tr)
    }
    scroll.appendChild(table)
    this.host.appendChild(scroll)

    const addRow = document.createElement('div')
    addRow.className = 'ed-chart-add'
    const addBtn = document.createElement('button')
    addBtn.className = 'ed-btn'
    addBtn.textContent = t('＋ Add row')
    addBtn.addEventListener('click', () => this.editOption(el.id, (o) => {
      if (!Array.isArray(o.xAxis?.data)) o.xAxis = { ...(o.xAxis ?? { type: 'category' }), data: [] }
      o.xAxis.data.push(t('Item {n}', { n: o.xAxis.data.length + 1 }))
      const ss: any[] = Array.isArray(o.series) ? o.series : [o.series]
      ss.forEach((s) => { if (s) (s.data ?? (s.data = [])).push(0) })
    }))
    addRow.appendChild(addBtn)
    this.host.appendChild(addRow)
  }

  /** Pie: one row per slice (name · value · colour · remove) + add. */
  private buildChartPie(el: ChartElement, series: any[]) {
    const s = series.find((x) => x?.type === 'pie') ?? series[0]
    const data: any[] = s?.data ?? []
    const palette: string[] | undefined = Array.isArray((el.option as any).color) ? (el.option as any).color : undefined
    this.section(t('Slices'))
    data.forEach((d, i) => {
      const row = document.createElement('div')
      row.className = 'ed-series-row'
      const name = document.createElement('input')
      name.type = 'text'; name.className = 'ed-series-name'; name.value = d?.name ?? ''
      name.addEventListener('input', () => this.editPieDatum(el.id, i, (x) => { x.name = name.value }, false))
      name.addEventListener('change', () => this.editPieDatum(el.id, i, (x) => { x.name = name.value }, true))
      const val = document.createElement('input')
      val.type = 'number'; val.className = 'ed-pie-val'; val.value = String(d?.value ?? 0)
      const commitVal = (final: boolean) => this.editPieDatum(el.id, i, (x) => { const n = parseFloat(val.value); x.value = Number.isNaN(n) ? 0 : n }, final)
      val.addEventListener('input', () => commitVal(false))
      val.addEventListener('change', () => commitVal(true))
      const swatch = this.color((palette && palette[i]) || PropsPanel.seriesColor({ type: 'pie' }, palette, i), (v, final) =>
        this.editOption(el.id, (o) => { if (!Array.isArray(o.color)) o.color = []; o.color[i] = v }, final))
      const rm = this.opBtn('✕', t('Remove'), () => this.editPieDatum(el.id, i, null, true))
      rm.classList.add('ed-series-rm')
      row.append(name, val, swatch, rm)
      this.host.appendChild(row)
    })
    const addRow = document.createElement('div')
    addRow.className = 'ed-chart-add'
    const addBtn = document.createElement('button')
    addBtn.className = 'ed-btn'
    addBtn.textContent = t('＋ Add slice')
    addBtn.addEventListener('click', () => this.editOption(el.id, (o) => {
      const ps = (Array.isArray(o.series) ? o.series : [o.series]).find((x: any) => x?.type === 'pie') ?? o.series[0]
      ps.data = ps.data ?? []
      ps.data.push({ name: t('Item {n}', { n: ps.data.length + 1 }), value: 0 })
    }))
    addRow.appendChild(addBtn)
    this.host.appendChild(addRow)
  }

  private editPieDatum(id: string, i: number, fn: ((d: any) => void) | null, final: boolean) {
    this.editOption(id, (o) => {
      const ps = (Array.isArray(o.series) ? o.series : [o.series]).find((x: any) => x?.type === 'pie') ?? o.series[0]
      if (!ps?.data) return
      if (fn === null) ps.data.splice(i, 1)
      else fn(ps.data[i])
    }, final)
  }

  private buildTableProps(el: TableElement) {
    const stepper = (label: string, count: number, onDelta: (d: number) => void) => {
      const wrap = document.createElement('div')
      wrap.className = 'ed-stepper'
      const minus = this.opBtn('−', t('Remove'), () => onDelta(-1))
      const val = document.createElement('span')
      val.className = 'ed-stepper-val'
      val.textContent = String(count)
      const plus = this.opBtn('+', t('Add'), () => onDelta(1))
      wrap.append(minus, val, plus)
      this.row(label, wrap)
    }
    const cols = el.columns.length
    const rows = el.rows.length
    stepper(t('Columns'), cols, (d) => this.mutate(el.id, (e) => {
      const tb = e as TableElement
      if (d > 0) { tb.columns.push({ w: 1 }); tb.rows.forEach((r) => r.cells.push({ html: '' })) }
      else if (tb.columns.length > 1) { tb.columns.pop(); tb.rows.forEach((r) => r.cells.pop()) }
    }, true))
    stepper(t('Rows'), rows, (d) => this.mutate(el.id, (e) => {
      const tb = e as TableElement
      const minRows = tb.header ? 2 : 1
      if (d > 0) tb.rows.push({ cells: tb.columns.map(() => ({ html: '' })) })
      else if (tb.rows.length > minRows) tb.rows.pop()
    }, true))

    this.row('Header row', this.toggle(el.header, (v) => this.mutate(el.id, (e) => {
      (e as TableElement).header = v
    }, true)))

    // one-tap looks that all work within the fixed-grid renderer
    const st = el.style
    const preset = st.borderWidth && st.zebra ? 'Boxed'
      : st.borderWidth ? 'Lined'
      : st.zebra ? 'Zebra'
      : 'Minimal'
    const themed = tableStyleFor(this.store.doc.theme)
    this.section(t('Style'))
    this.row('Preset', this.select(['Lined', 'Zebra', 'Boxed', 'Minimal'], preset, (v) =>
      this.mutate(el.id, (e) => {
        const s = (e as TableElement).style
        s.borderWidth = v === 'Lined' || v === 'Boxed' ? Math.max(themed.borderWidth, 1) : 0
        s.zebra = v === 'Zebra' || v === 'Boxed' ? themed.zebra ?? 'rgba(30,42,58,0.05)' : undefined
        if (v === 'Minimal') { s.headerBg = 'transparent'; s.headerColor = s.color }
        else if (s.headerBg === 'transparent') {
          s.headerBg = themed.headerBg
          s.headerColor = themed.headerColor
        }
      }, true)))

    this.row('Header fill', this.colorAlpha(st.headerBg, (v, fin) =>
      this.mutate(el.id, (e) => { (e as TableElement).style.headerBg = v }, fin)))
    this.row('Header text', this.colorAlpha(st.headerColor, (v, fin) =>
      this.mutate(el.id, (e) => { (e as TableElement).style.headerColor = v }, fin)))
    this.row('Text', this.colorAlpha(st.color, (v, fin) =>
      this.mutate(el.id, (e) => { (e as TableElement).style.color = v }, fin)))
    this.row('Grid lines', this.colorAlpha(st.borderColor, (v, fin) =>
      this.mutate(el.id, (e) => { (e as TableElement).style.borderColor = v }, fin)))

    const grid = document.createElement('div')
    grid.className = 'ed-grid2'
    grid.append(
      this.mini(t('Font'), st.fontSize, (v) => this.mutate(el.id, (e) =>
        { (e as TableElement).style.fontSize = Math.max(v, 6) }, true)),
      this.mini(t('Radius'), st.radius, (v) => this.mutate(el.id, (e) =>
        { (e as TableElement).style.radius = Math.max(v, 0) }, true)),
      this.mini(t('Pad X'), st.cellPadX, (v) => this.mutate(el.id, (e) =>
        { (e as TableElement).style.cellPadX = Math.max(v, 0) }, true)),
      this.mini(t('Pad Y'), st.cellPadY, (v) => this.mutate(el.id, (e) =>
        { (e as TableElement).style.cellPadY = Math.max(v, 0) }, true)),
    )
    this.hintOn(grid, 'Double-click a cell to edit. Tab moves across, Enter down.')
    this.host.appendChild(grid)

    const toChart = document.createElement('button')
    toChart.className = 'ed-btn ed-btn-block'
    toChart.textContent = t('Make a chart from this table →')
    toChart.title = t('Create a bar chart from the numbers in this table (first column = labels)')
    toChart.addEventListener('click', () => this.tableToChart(el))
    this.host.appendChild(toChart)
  }

  /** Bridge: build a bar chart from a table's numeric columns and insert it. */
  private tableToChart(el: TableElement) {
    const option = chartOptionFromTable(el, this.store.doc.theme)
    if (!option) { this.toast(t('No numeric column found to chart')); return }
    const chart = defaultChart(option, {
      x: el.x, y: Math.min(el.y + el.h + 24, 480), w: Math.max(el.w, 640), h: 300, preset: 'bar',
      // live binding: edits to the table flow into this chart
      source: { tableId: el.id },
    })
    this.store.commit(() => this.store.slide.elements.push(chart))
    this.store.select([chart.id])
    this.toast(t('Chart created — it updates live with the table'))
  }

  /** Snaps the element's own on-slide box to exactly the bounds `fit:
   *  contain` is already showing (letterboxed — smaller than the full
   *  box whenever the image's own aspect doesn't match the box's) BEFORE
   *  entering crop or mask mode. Both tools always fill their frame
   *  completely (crop stretches a chosen source rectangle to fill it;
   *  mask paints directly onto the rendered pixels) — starting from the
   *  box as-is would jump to a view that looks nothing like what's
   *  currently on screen. Snapping first means there's nothing left to
   *  reconcile: the tool's own frame already matches the visible image
   *  exactly. No-op for 'fill' (already fills the whole box, nothing
   *  smaller to snap to) or if the probe image fails to load. */
  private async snapFrameToContainBounds(elId: string, img: ImageElement) {
    if (img.fit !== 'contain') return
    const el = this.store.element(elId) as ImageElement | undefined
    if (!el) return
    const probe = await new Promise<HTMLImageElement | null>((resolve) => {
      const im = new Image()
      im.onload = () => resolve(im)
      im.onerror = () => resolve(null)
      im.src = resolveAsset(this.store.doc, img.src)
    })
    if (!probe || !probe.naturalWidth || !probe.naturalHeight) return
    const scale = Math.min(el.w / probe.naturalWidth, el.h / probe.naturalHeight)
    const w = probe.naturalWidth * scale
    const h = probe.naturalHeight * scale
    this.mutate(elId, (e) => {
      const ie = e as ImageElement
      ie.x = el.x + (el.w - w) / 2
      ie.y = el.y + (el.h - h) / 2
      ie.w = w
      ie.h = h
    }, true)
  }

  private buildImageProps(el: SlideElement) {
    const img = el as ImageElement
    this.section(t('Alt text'))
    const alt = document.createElement('textarea')
    alt.className = 'ed-notes ed-alt-text'
    alt.rows = 2
    alt.placeholder = t('Describe the picture for screen readers — leave empty if it is purely decorative')
    alt.value = img.alt ?? ''
    const setAlt = (final: boolean) => this.mutate(el.id, (e) => {
      const v = alt.value.trim()
      if (v) (e as ImageElement).alt = alt.value
      else delete (e as ImageElement).alt
    }, final)
    alt.addEventListener('input', () => setAlt(false))
    alt.addEventListener('change', () => setAlt(true))
    this.host.appendChild(alt)

    this.section(t('Fit & corners'))
    this.row('Fit', this.select(['contain', 'cover', 'fill'], img.fit, (v) =>
      this.mutate(el.id, (e) => { (e as ImageElement).fit = v as ImageElement['fit'] }, true)))
    this.row('Corner radius', this.number(img.radius, 1, (v, fin) =>
      this.mutate(el.id, (e) => { (e as ImageElement).radius = Math.max(v, 0) }, fin)))

    this.section(t('Ausschneiden und Freistellen'))
    if (this.cropElId === el.id) {
      const cropHeading = this.host.lastElementChild
      if (cropHeading instanceof HTMLElement) {
        this.hintOn(cropHeading, 'Rahmen an den Ecken/Kanten ziehen, um den Ausschnitt zu ändern (das Bild bleibt dabei gleich groß) — oder innerhalb des Rahmens ziehen, um den Bildausschnitt zu verschieben.')
      }
      const actions = document.createElement('div')
      actions.className = 'ed-crop-actions'
      actions.innerHTML =
        `<button class="ed-crop-cancel ed-btn">${t('Cancel')}</button>` +
        `<button class="ed-crop-apply ed-btn ed-btn-primary">${t('Ausschnitt übernehmen')}</button>`
      this.host.appendChild(actions)
      actions.querySelector('.ed-crop-cancel')!.addEventListener('click', () => {
        this.canvas.cancelCrop()
        this.cropElId = null
        this.rebuild(true)
      })
      actions.querySelector('.ed-crop-apply')!.addEventListener('click', () => {
        this.canvas.commitCrop()
        this.cropElId = null
        // commitCrop() writes to the doc, which already triggers a rebuild via
        // the 'doc' listener — but only if something actually changed. Force
        // one regardless so the panel reliably drops back to the button.
        this.rebuild(true)
      })
    } else if (this.maskElId === el.id) {
      const maskHeading = this.host.lastElementChild
      if (maskHeading instanceof HTMLElement) {
        this.hintOn(maskHeading, 'Zauberstab: Klick auf einen Bereich wählt ihn per Farbähnlichkeit aus. Radiergummi: klicken und ziehen. Box/Ellipse: aufziehen.')
      }

      const tools: Array<{ id: 'wand' | 'eraser' | 'box' | 'ellipse'; label: string }> = [
        { id: 'wand', label: t('Zauberstab') },
        { id: 'eraser', label: t('Radiergummi') },
        { id: 'box', label: t('Box') },
        { id: 'ellipse', label: t('Ellipse') },
      ]
      const toolRow = document.createElement('div')
      toolRow.className = 'ed-grid2'
      for (const tool of tools) {
        const btn = document.createElement('button')
        btn.className = 'ed-btn' + (this.maskTool === tool.id ? ' ed-btn-primary' : '')
        btn.textContent = tool.label
        btn.addEventListener('click', () => {
          this.maskTool = tool.id
          this.canvas.setMaskTool(tool.id)
          this.rebuild(true)
        })
        toolRow.appendChild(btn)
      }
      this.host.appendChild(toolRow)

      if (this.maskTool === 'eraser') {
        this.row(t('Größe'), this.number(this.maskBrushSize, 5, (v) => {
          this.maskBrushSize = Math.max(4, v)
          this.canvas.setMaskBrushSize(this.maskBrushSize)
        }))
      }
      if (this.maskTool === 'wand') {
        this.row(t('Toleranz'), this.number(this.maskTolerance, 5, (v) => {
          this.maskTolerance = Math.max(0, Math.min(100, v))
          this.canvas.setMaskTolerance(this.maskTolerance)
        }))
      }
      this.row(t('Feder'), this.toggle(this.maskFeather > 0, (on) => {
        this.maskFeather = on ? 4 : 0 // 4px is a reasonable starting point once enabled — not "on" itself
        this.canvas.setMaskFeather(this.maskFeather)
        this.rebuild(true)
      }))
      if (this.maskFeather > 0) {
        this.row(t('Federbreite (px)'), this.number(this.maskFeather, 1, (v) => {
          this.maskFeather = Math.max(1, Math.min(40, v))
          this.canvas.setMaskFeather(this.maskFeather)
        }))
        this.row(t('Rand verschieben (px)'), this.number(this.maskExpand, 1, (v) => {
          this.maskExpand = Math.max(-40, Math.min(40, v))
          this.canvas.setMaskExpand(this.maskExpand)
        }))
      }

      const undoBtn = document.createElement('button')
      undoBtn.className = 'ed-btn ed-btn-block'
      undoBtn.textContent = t('Rückgängig')
      undoBtn.disabled = !this.canvas.maskCanUndo
      undoBtn.addEventListener('click', () => this.canvas.undoMask())
      this.host.appendChild(undoBtn)

      const actions = document.createElement('div')
      actions.className = 'ed-crop-actions'
      actions.innerHTML =
        `<button class="ed-mask-cancel ed-btn">${t('Cancel')}</button>` +
        `<button class="ed-mask-apply ed-btn ed-btn-primary">${t('Übernehmen')}</button>`
      this.host.appendChild(actions)
      actions.querySelector('.ed-mask-cancel')!.addEventListener('click', () => {
        this.canvas.cancelMask()
        this.maskElId = null
        this.rebuild(true)
      })
      actions.querySelector('.ed-mask-apply')!.addEventListener('click', () => {
        this.canvas.commitMask()
        this.maskElId = null
        this.rebuild(true)
      })
    } else {
      const cropBtn = document.createElement('button')
      cropBtn.className = 'ed-btn ed-btn-block'
      cropBtn.textContent = img.crop ? t('Ausschnitt bearbeiten…') : t('Ausschneiden…')
      cropBtn.addEventListener('click', async () => {
        if (img.mask && !window.confirm(t('Der Zuschnitt zu ändern entfernt die bestehende Freistellung dieses Bildes (sie passt sonst nicht mehr zum neuen Ausschnitt). Fortfahren?'))) return
        if (!img.crop) await this.snapFrameToContainBounds(el.id, img)
        this.cropElId = el.id
        this.canvas.startCrop(el.id)
        this.rebuild(true)
      })
      this.host.appendChild(cropBtn)
      if (!img.crop && img.fit === 'fill') {
        this.hintOn(cropBtn, '„fill" verzerrt das Bild nicht-gleichmäßig, um den Rahmen exakt zu füllen — Zuschnitt kann das nicht nachbilden (Zuschnitt verzerrt nie, nur „fill" tut das), daher sieht der erste Zuschnitt-Ausschnitt anders aus als die aktuelle Darstellung.')
      }
      if (img.crop) {
        const reset = document.createElement('button')
        reset.className = 'ed-btn ed-btn-block'
        reset.textContent = t('Zuschnitt zurücksetzen')
        reset.addEventListener('click', () =>
          this.mutate(el.id, (e) => { delete (e as ImageElement).crop }, true))
        this.host.appendChild(reset)
      }

      const maskBtn = document.createElement('button')
      maskBtn.className = 'ed-btn ed-btn-block'
      maskBtn.textContent = img.mask ? t('Freistellen bearbeiten…') : t('Freistellen…')
      maskBtn.addEventListener('click', async () => {
        if (!img.mask) await this.snapFrameToContainBounds(el.id, img)
        // Shared cutout tool (Freistell-Kern, MIT, same file as in Collegare and Pinnwand): works right on the
        // image in front of the real slide, with a control frame showing the result against a chosen contrast
        // colour, and an optional big window. The result stays a non-destructive mask, as before.
        await import('./freistellen.js')
        const kern = window.AgFreistellen
        const cur = this.store.element(el.id) as ImageElement | undefined
        if (!kern || !cur || cur.type !== 'image') return
        const node = this.canvas.elementNode(el.id)
        // the mask covers the element's box (crop region stretched to it), like the renderer applies it
        const box = node ? () => { const b = node.getBoundingClientRect(); return { img: b, clip: b, flip: false } } : undefined
        const r = await kern.open({
          src: resolveAsset(this.store.doc, cur.src),
          mask: cur.mask ? resolveAsset(this.store.doc, cur.mask) : undefined,
          crop: cur.crop,
          target: node ?? undefined,
          rect: box,
          trim: false,
          // tools + settings sit in the properties panel on the right, never over the topbar (Jo, 2026-12-27);
          // with the panel collapsed they take a strip at the right edge of the canvas
          side: () => {
            const props = document.querySelector<HTMLElement>('.ed-props')
            const pr = props && !props.classList.contains('ed-collapsed') ? props.getBoundingClientRect() : null
            if (pr && pr.width > 160) return { left: pr.left, top: pr.top, width: pr.width, height: pr.height }
            const sc = document.querySelector<HTMLElement>('.ed-scroll')?.getBoundingClientRect()
            if (!sc) return null
            const w = Math.min(300, sc.width / 3)
            return { left: sc.right - w, top: sc.top, width: w, height: sc.height }
          },
          theme: document.documentElement.classList.contains('dark') || document.documentElement.dataset.theme === 'dark' ? 'dark' : undefined,
        })
        if (!r || !r.changed) return
        this.mutate(el.id, (e) => {
          const ie = e as ImageElement
          // Klonstempel: das Bild selbst hat sich geändert (nachgemalte Stellen) — es ersetzt den gezeigten Ausschnitt
          // the stamped picture already carries the filter, so it becomes the new unfiltered original
          if (r.color) { ie.src = internAsset(this.store.doc, r.color); delete ie.crop; delete ie.filter; delete ie.filterOrig }
          ie.mask = internAsset(this.store.doc, r.mask)
        }, true)
        this.rebuild(true)
      })
      this.host.appendChild(maskBtn)
      if (img.mask) {
        const reset = document.createElement('button')
        reset.className = 'ed-btn ed-btn-block'
        reset.textContent = t('Freistellung entfernen')
        reset.addEventListener('click', () =>
          this.mutate(el.id, (e) => { delete (e as ImageElement).mask }, true))
        this.host.appendChild(reset)
      }
    }

    if (img.crop || img.mask) {
      const both = !!img.crop && !!img.mask
      const bakeTooltip = both
        ? t('Backt Zuschnitt und Freistellung in ein einzelnes, meist kleineres Bild — danach nicht mehr separat änderbar.')
        : img.mask
          ? t('Backt die Freistellung in ein einzelnes, meist kleineres Bild — danach nicht mehr separat änderbar.')
          : t('Backt den Zuschnitt in ein einzelnes, kleineres Bild — danach nicht mehr separat änderbar.')
      // Same underlying asset used by any OTHER element anywhere in the
      // document (a picture pasted/copied more than once, or two frames
      // sharing one asset via the PowerPoint importer's own
      // deduplication) — baking THIS element alone doesn't free that
      // asset at all, since the other element(s) still need it. It adds
      // a brand new, separate baked copy on top instead, which is the
      // opposite of what "(spart Speicher)" promises.
      const srcSharedElsewhere = this.store.doc.slides.some((s) =>
        s.elements.some((e) => e.id !== el.id && e.type === 'image' && e.src === img.src))
      const sharedWarning = srcSharedElsewhere ? document.createElement('p') : null
      if (sharedWarning) {
        sharedWarning.className = 'ed-hint ed-morph-warn'
        sharedWarning.textContent = t('Dieses Bild wird noch von einem anderen Element verwendet — das dauerhafte Backen spart hier keinen Speicher, sondern legt zusätzlich eine eigene, gebackene Kopie an.')
        this.host.appendChild(sharedWarning)
      }
      const label = both ? t('Zuschnitt & Freistellung dauerhaft machen') : img.mask ? t('Freistellung dauerhaft machen') : t('Zuschnitt dauerhaft machen')
      const bakeBtn = document.createElement('button')
      bakeBtn.className = 'ed-btn ed-btn-block'
      bakeBtn.dataset.tooltip = bakeTooltip
      bakeBtn.textContent = srcSharedElsewhere ? label : `${label} (spart Speicher)`
      bakeBtn.addEventListener('click', async () => {
        if (srcSharedElsewhere && !window.confirm(t('Dieses Bild wird noch von einem anderen Element verwendet — die gebackene Kopie kommt zusätzlich zum bestehenden Bild hinzu, statt Speicher zu sparen. Trotzdem fortfahren?'))) return
        bakeBtn.disabled = true
        bakeBtn.textContent = t('Wird verarbeitet…')
        // Baking reads the already-committed img.crop/img.mask from the
        // store — if a crop/mask edit is actively in progress (uncommitted
        // drag adjustments), commit it first so baking reflects what's
        // actually on screen right now, not stale prior data. Note this
        // triggers its own synchronous panel rebuild (a new bake button
        // node replaces this one) — harmless, since bakeImagePermanent()
        // below doesn't touch this specific button reference again.
        if (this.cropElId === el.id) { this.canvas.commitCrop(); this.cropElId = null }
        if (this.maskElId === el.id) { this.canvas.commitMask(); this.maskElId = null }
        await bakeImagePermanent(this.store, el.id)
      })
      this.host.appendChild(bakeBtn)
    }
    this.buildImageFilterProps(el.id, img)
  }

  /** Bildfilter (shared Bildfilter-Kern, MIT, same file and settings as the Collegare layout editor; Jo, 1.1.2027:
   *  „Filter aus Broschüre bitte auch in slides und Pinnwand“). The result is baked into src, the original stays in
   *  filterOrig for re-editing/removal. */
  private buildImageFilterProps(elId: string, img: ImageElement) {
    this.section(t('Bildfilter'))
    const btn = document.createElement('button')
    btn.className = 'ed-btn ed-btn-block'
    btn.textContent = img.filter ? t('Filter bearbeiten…') : t('Filter…')
    btn.dataset.tooltip = t('Graustufen, Tontrennung, Schwellwert, Dither, Raster, Xerox, Helligkeit und Kontrast, Abwedeln und Nachbelichten — wie im Layout-Editor.')
    btn.addEventListener('click', () => { void this.openImageFilter(elId) })
    this.host.appendChild(btn)
    if (img.filter) {
      const what = document.createElement('p')
      what.className = 'ed-hint'
      what.textContent = window.AgBildfilter?.describe(img.filter) || ''
      if (!window.AgBildfilter) void import('./bildfilter.js').then(() => { what.textContent = window.AgBildfilter?.describe(img.filter!) || '' })
      this.host.appendChild(what)
      const off = document.createElement('button')
      off.className = 'ed-btn ed-btn-block'
      off.textContent = t('Filter entfernen')
      off.addEventListener('click', () => this.mutate(elId, (e) => {
        const ie = e as ImageElement
        if (ie.filterOrig) ie.src = ie.filterOrig
        delete ie.filter
        delete ie.filterOrig
      }, true))
      this.host.appendChild(off)
    }
  }

  /** Opens the filter settings for an image element (also the entry point for a context menu: editor.openImageFilter). */
  async openImageFilter(elId: string): Promise<void> {
    await import('./bildfilter.js')
    const kern = window.AgBildfilter
    const cur = this.store.element(elId) as ImageElement | undefined
    if (!kern || !cur || cur.type !== 'image') return
    const orig = cur.filterOrig ?? cur.src
    // live preview right on the slide: swap the canvas image, restore on cancel
    const shown = () => this.canvas.elementNode(elId)?.querySelector<HTMLImageElement>('img') ?? null
    const before = shown()?.src
    const r = await kern.open({
      src: resolveAsset(this.store.doc, orig),
      fx: cur.filter,
      title: t('Bildfilter'),
      format: 'auto',
      // slides are often dark: a new dither/raster starts on white paper instead of see-through
      paper: '#ffffff',
      preview: (url) => { const im = shown(); if (im) im.src = url ?? resolveAsset(this.store.doc, orig) },
      side: () => {
        const props = document.querySelector<HTMLElement>('.ed-props')
        const pr = props && !props.classList.contains('ed-collapsed') ? props.getBoundingClientRect() : null
        if (pr && pr.width > 160) return { left: pr.left, top: pr.top, width: pr.width, height: pr.height }
        const sc = document.querySelector<HTMLElement>('.ed-scroll')?.getBoundingClientRect()
        if (!sc) return null
        const w = Math.min(300, sc.width / 3)
        return { left: sc.right - w, top: sc.top, width: w, height: sc.height }
      },
      theme: document.documentElement.classList.contains('dark') || document.documentElement.dataset.theme === 'dark' ? 'dark' : undefined,
    })
    if (!r) { const im = shown(); if (im && before) im.src = before; return }
    const on = kern.active(r.fx)
    this.mutate(elId, (e) => {
      const ie = e as ImageElement
      if (on) {
        ie.filterOrig = internAsset(this.store.doc, orig)
        ie.src = internAsset(this.store.doc, r.src)
        ie.filter = r.fx
      } else {
        ie.src = orig
        delete ie.filter
        delete ie.filterOrig
      }
    }, true)
    this.rebuild(true)
  }

  /** Author/Erstveröffentlichungsort are freely editable (they're the
   *  visible part, on the slide itself); sourceUrl/retrievedAt are shown
   *  read-only — they came from an actual fetch (or were set once
   *  manually) and are only ever meant to feed the aggregated References
   *  list, not to be hand-edited into something that no longer matches
   *  what was actually retrieved. Works for both images and text — same
   *  shared Citation type either way, just a different host element. */
  private buildCitationProps(host: ImageElement | TextElement) {
    this.section(t('Referenzen'))
    if (host.type === 'text') {
      const hintBtn = document.createElement('button')
      hintBtn.className = 'ed-btn ed-btn-block'
      hintBtn.textContent = t('Fußnote: kurze Erklärung')
      hintBtn.dataset.tooltip = t('Markiertes Wort/Text wird leicht hervorgehoben; die Erklärung erscheint beim Hover darüber.')
      let hintRange: Range | null = null
      hintBtn.addEventListener('pointerdown', () => {
        this.canvas.pauseBlurCommit()
        hintRange = this.captureTextSelection()
        if (!hintRange) this.canvas.resumeBlurCommit()
      })
      hintBtn.addEventListener('click', () => {
        if (!hintRange) {
          window.alert(t('Bitte zuerst ein Wort oder einen Textabschnitt markieren.'))
          return
        }
        const range = hintRange
        hintRange = null
        const explanation = window.prompt(t('Kurze Erklärung für das markierte Wort:'))
        if (explanation === null || !explanation.trim()) { this.canvas.resumeBlurCommit(); return }
        this.wrapSelectionAsFootnote(range, 'hint', { hint: explanation.trim() })
        this.canvas.resumeBlurCommit()
      })
      this.host.appendChild(hintBtn)

      const linkBtn = document.createElement('button')
      linkBtn.className = 'ed-btn ed-btn-block'
      linkBtn.textContent = t('Fußnote: Link zu Zusatztext')
      linkBtn.dataset.tooltip = t('Markiertes Wort/Text wird anklickbar und öffnet den Zusatztext-Editor dieser Folie.')
      let linkRange: Range | null = null
      linkBtn.addEventListener('pointerdown', () => {
        this.canvas.pauseBlurCommit()
        linkRange = this.captureTextSelection()
        if (!linkRange) this.canvas.resumeBlurCommit()
      })
      linkBtn.addEventListener('click', () => {
        if (!linkRange) {
          window.alert(t('Bitte zuerst ein Wort oder einen Textabschnitt markieren.'))
          return
        }
        const range = linkRange
        linkRange = null
        this.wrapSelectionAsFootnote(range, 'link', { onLinkClick: () => this.onOpenLongReadEditor() })
        this.canvas.resumeBlurCommit()
      })
      this.host.appendChild(linkBtn)
    }
    if (!host.citation) {
      const addBtn = document.createElement('button')
      addBtn.className = 'ed-btn ed-btn-block'
      addBtn.textContent = t('Quellenangabe hinzufügen')
      addBtn.addEventListener('click', () => {
        this.mutate(host.id, (e) => {
          (e as ImageElement | TextElement).citation = { sourceUrl: '', retrievedAt: new Date().toISOString().slice(0, 10) }
        }, true)
        this.rebuild(true)
      })
      this.host.appendChild(addBtn)
      return
    }

    const c = host.citation
    const setCitation = (patch: Partial<Citation>) =>
      this.mutate(host.id, (e) => {
        const ie = e as ImageElement | TextElement
        ie.citation = { ...(ie.citation as Citation), ...patch }
      }, true)

    const pasteInput = document.createElement('input')
    pasteInput.type = 'text'
    pasteInput.placeholder = t('Ganze Angabe hier einfügen …')
    pasteInput.addEventListener('change', () => {
      const raw = pasteInput.value.trim()
      if (!raw) return
      const yearMatch = raw.match(/\b(1[4-9]\d{2}|20\d{2})\b/)
      let author = raw, title: string | undefined, year: string | undefined
      if (yearMatch) {
        year = yearMatch[0]
        const before = raw.slice(0, yearMatch.index).replace(/[\s,.()–-]+$/, '').trim()
        const after = raw.slice((yearMatch.index ?? 0) + yearMatch[0].length).replace(/^[\s,.:()–-]+/, '').trim()
        author = before || after
        title = before ? (after || undefined) : undefined
      }
      setCitation({ author: author || undefined, title, publishedYear: year })
      pasteInput.value = ''
      this.rebuild(true)
    })
    this.row(t('Schnell einfügen'), pasteInput)

    const authorInput = document.createElement('input')
    authorInput.type = 'text'
    authorInput.placeholder = t('Autor')
    authorInput.value = c.author ?? ''
    authorInput.addEventListener('change', () => setCitation({ author: authorInput.value || undefined }))
    this.row(t('Autor'), authorInput)

    const titleInput = document.createElement('input')
    titleInput.type = 'text'
    titleInput.placeholder = t('Titel')
    titleInput.value = c.title ?? ''
    titleInput.addEventListener('change', () => setCitation({ title: titleInput.value || undefined }))
    this.row(t('Titel'), titleInput)

    // Two fields, no individual labels of their own — the row label
    // "Erstveröffentlichung" already makes "Jahr"/"Ort" as bare
    // placeholders self-explanatory, without needing a second layer of
    // labelling for each one individually.
    const publishedWrap = document.createElement('div')
    publishedWrap.style.cssText = 'display:flex;gap:6px'
    const yearInput = document.createElement('input')
    yearInput.type = 'text'
    yearInput.placeholder = t('Jahr')
    yearInput.style.width = '5em'
    yearInput.value = c.publishedYear ?? ''
    yearInput.addEventListener('change', () => setCitation({ publishedYear: yearInput.value || undefined }))
    const placeInput = document.createElement('input')
    placeInput.type = 'text'
    placeInput.placeholder = t('Ort')
    placeInput.value = c.publishedPlace ?? ''
    placeInput.addEventListener('change', () => setCitation({ publishedPlace: placeInput.value || undefined }))
    publishedWrap.append(yearInput, placeInput)
    this.row(t('Erstveröffentlichung'), publishedWrap)

    this.row(t(host.type === 'text' ? 'Angaben unter dem Text zeigen' : 'Angaben unter dem Bild zeigen'), this.toggle(
      c.showCaption !== false,
      (v) => setCitation({ showCaption: v }),
    ))
    if (c.showCaption !== false) {
      if (host.type === 'text') {
        this.row(t('Schriftgröße (% vom Text)'), this.number(Math.round((c.captionFontScale ?? 0.8) * 100), 1, (v) =>
          setCitation({ captionFontScale: Math.max(v, 10) / 100 })))
      }
      this.row(t('Kursiv'), this.toggle(c.captionItalic !== false, (v) => setCitation({ captionItalic: v })))
      this.row(t('Ausrichtung'), this.select(['left', 'center', 'right'], c.captionAlign ?? 'right', (v) =>
        setCitation({ captionAlign: v as Citation['captionAlign'] })))
    }
    const collectToggle = this.toggle(
      c.collectInReferences !== false,
      (v) => setCitation({ collectInReferences: v }),
    )
    collectToggle.dataset.tooltip = t(host.type === 'text'
      ? 'Autor und Erstveröffentlichung erscheinen als kleine Unterschrift direkt unter dem Text auf der Folie. Quelle und Abrufdatum bleiben dort unsichtbar und werden stattdessen im Quellennachweise-Block gesammelt.'
      : 'Autor und Erstveröffentlichung erscheinen als kleine Unterschrift direkt unter dem Bild auf der Folie. Quelle und Abrufdatum bleiben dort unsichtbar und werden stattdessen im Quellennachweise-Block gesammelt.')
    this.row(t('Im Quellenverzeichnis sammeln'), collectToggle)

    this.row(t('Quelle'), (() => {
      const span = document.createElement('span')
      span.className = 'ed-hint'
      span.style.wordBreak = 'break-all'
      span.textContent = c.sourceUrl || t('(unbekannt)')
      return span
    })())
    this.row(t('Abgerufen am'), (() => {
      const span = document.createElement('span')
      span.textContent = c.retrievedAt
      return span
    })())

    const removeBtn = document.createElement('button')
    removeBtn.className = 'ed-btn ed-btn-block ed-btn-danger'
    removeBtn.textContent = t('Quellenangabe entfernen')
    removeBtn.addEventListener('click', () => {
      this.mutate(host.id, (e) => { delete (e as ImageElement | TextElement).citation }, true)
      this.rebuild(true)
    })
    this.host.appendChild(removeBtn)
  }

  /** Creates a full copy of a camera element on another slide, keeping
   *  every setting (facing, fit, zoom/pan, maskShape, size/position) but
   *  with a FRESH id — morphId is set to point at the SOURCE element's
   *  own id instead, which is enough on its own for morphKey to match
   *  them (morphKey falls back to el.id when morphId is unset, so the
   *  untouched source's own key already IS its id). */
  private copyCameraToSlide(source: MediaElement, targetSlideId: string) {
    const target = this.store.doc.slides.find((s) => s.id === targetSlideId)
    if (!target) return
    if (target.elements.some((e) => morphKey(e) === source.id)) {
      window.alert(t('Auf dieser Folie existiert bereits ein Element mit derselben Morph-Kennung.'))
      return
    }
    const copy: MediaElement = { ...source, id: uid('m'), morphId: source.id }
    this.edit(() => { target.elements.push(copy) }, true)
  }

  private buildMediaProps(el: MediaElement) {
    if (el.kind === 'camera') {
      this.section(t('Camera'), 'Live camera feed, requested only while presenting — nothing to upload or link.')
      this.row('Facing', this.select(['user', 'environment'], el.facing ?? 'user', (v) =>
        this.mutate(el.id, (e) => { (e as MediaElement).facing = v as MediaElement['facing'] }, true)))
      this.row('Fit', this.select(['contain', 'cover', 'fill'], el.fit ?? 'cover', (v) =>
        this.mutate(el.id, (e) => { (e as MediaElement).fit = v as MediaElement['fit'] }, true)))
      const toggle = (label: string, on: boolean, set: (v: boolean) => void) =>
        this.row(label, this.select(['off', 'on'], on ? 'on' : 'off', (v) => set(v === 'on')))
      toggle('Muted', el.muted !== false, (v) => this.mutate(el.id, (e) => { (e as MediaElement).muted = v || undefined }, true))
      this.row('Corner radius', this.number(el.radius ?? 0, 1, (v, fin) =>
        this.mutate(el.id, (e) => { (e as MediaElement).radius = Math.max(v, 0) }, fin)))
      this.row(t('Form'), this.select(['none', 'circle'], el.maskShape ?? 'none', (v) =>
        this.mutate(el.id, (e) => { (e as MediaElement).maskShape = v === 'none' ? undefined : (v as MediaElement['maskShape']) }, true)))

      this.section(t('Bildausschnitt'))
      this.row(t('Zoom'), this.number(el.zoom ?? 1, 0.1, (v, fin) =>
        this.mutate(el.id, (e) => { (e as MediaElement).zoom = Math.max(1, v) }, fin)))
      if ((el.zoom ?? 1) > 1) {
        this.row(t('Verschieben X'), this.number(el.panX ?? 0, 0.02, (v, fin) =>
          this.mutate(el.id, (e) => { (e as MediaElement).panX = Math.max(-0.5, Math.min(0.5, v)) }, fin)))
        this.row(t('Verschieben Y'), this.number(el.panY ?? 0, 0.02, (v, fin) =>
          this.mutate(el.id, (e) => { (e as MediaElement).panY = Math.max(-0.5, Math.min(0.5, v)) }, fin)))
      }

      this.section(t('Auf andere Folie kopieren'), 'Legt eine Kopie mit denselben Einstellungen auf der Zielfolie an, verbunden über eine Morph-Kennung mit dieser Kamera — sie kann beim Folienwechsel nahtlos an ihre neue Position/Größe wandern statt neu zu erscheinen.')
      const otherSlides = this.store.doc.slides
        .map((s, i) => ({ id: s.id, label: `${t('Folie')} ${i + 1}${s.name ? ' — ' + s.name : ''}` }))
        .filter((s) => s.id !== this.store.slide.id)
      if (otherSlides.length) {
        const copySel = document.createElement('select')
        const placeholder = document.createElement('option')
        placeholder.value = ''
        placeholder.textContent = t('Zielfolie wählen…')
        copySel.appendChild(placeholder)
        for (const s of otherSlides) {
          const o = document.createElement('option')
          o.value = s.id
          o.textContent = s.label
          copySel.appendChild(o)
        }
        copySel.addEventListener('change', () => {
          const targetId = copySel.value
          if (!targetId) return
          this.copyCameraToSlide(el, targetId)
          copySel.value = ''
        })
        this.host.appendChild(copySel)
      } else {
        const noneHint = document.createElement('p')
        noneHint.className = 'ed-hint'
        noneHint.textContent = t('Keine weitere Folie vorhanden.')
        this.host.appendChild(noneHint)
      }

      return
    }
    this.section(t('Source & playback'))

    // source status: embedded (with size) / linked / none
    const status = document.createElement('p')
    status.className = 'ed-hint'
    // Resolve first: an embed is stored as an `asset:` ref, so testing el.src
    // directly would report an embedded clip as "linked".
    const resolved = el.src ? resolveAsset(this.store.doc, el.src) : ''
    if (!el.src) status.textContent = t('No source yet — choose a file or paste a URL.')
    else if (resolved.startsWith('data:')) {
      const kb = Math.round((resolved.length * 3) / 4 / 1024)
      status.innerHTML = t('Embedded in the file') + ` · <b>${kb >= 1024 ? (kb / 1024).toFixed(1) + ' MB' : kb + ' KB'}</b>`
    } else status.textContent = t('Linked — the deck stays small but needs this URL to play.')
    this.host.appendChild(status)

    // replace / choose file (embeds; warns over budget)
    const replace = document.createElement('button')
    replace.className = 'ed-btn ed-btn-block'
    replace.textContent = el.src ? t('Replace file…') : t('Choose file…')
    replace.addEventListener('click', () => {
      const input = document.createElement('input')
      input.type = 'file'
      input.accept = el.kind === 'audio' ? 'audio/*' : 'video/*'
      input.addEventListener('change', () => {
        const file = input.files?.[0]
        if (!file) return
        if (file.size > MEDIA_EMBED_BUDGET) {
          const mb = Math.round(file.size / (1024 * 1024))
          if (!confirm(t('This file is {mb} MB. Embedding makes the .bento.html large and slow to open and save. Embed anyway?', { mb }))) return
        }
        const reader = new FileReader()
        // interned, not inline — same reason as every other embed site: only
        // doc.assets entries are reachable by the live-collab blob offload.
        reader.onload = () => this.mutate(el.id, (e) => {
          (e as MediaElement).src = internAsset(this.store.doc, String(reader.result))
        }, true)
        reader.readAsDataURL(file)
      })
      input.click()
    })
    this.host.appendChild(replace)

    // URL (reference) — clears an embed when set
    const url = document.createElement('input')
    url.type = 'text'
    url.placeholder = t('…or paste a media URL')
    url.value = el.src && !el.src.startsWith('data:') && !el.src.startsWith('asset:') ? el.src : ''
    url.addEventListener('change', () =>
      this.mutate(el.id, (e) => { (e as MediaElement).src = url.value.trim() }, true))
    this.row('URL', url)

    // playback
    // Labels stay RAW English — row() translates them, and looks its tooltip up
    // by the English label. Passing t(…) here would translate twice and miss
    // ROW_TIPS in every locale but English.
    const toggle = (label: string, on: boolean, set: (v: boolean) => void) =>
      this.row(label, this.select(['off', 'on'], on ? 'on' : 'off', (v) => set(v === 'on')))
    toggle('Controls', el.controls !== false, (v) => this.mutate(el.id, (e) => { (e as MediaElement).controls = v ? undefined : false }, true))
    toggle('Autoplay', !!el.autoplay, (v) => this.mutate(el.id, (e) => { (e as MediaElement).autoplay = v || undefined }, true))
    toggle('Loop', !!el.loop, (v) => this.mutate(el.id, (e) => { (e as MediaElement).loop = v || undefined }, true))
    toggle('Muted', !!el.muted, (v) => this.mutate(el.id, (e) => { (e as MediaElement).muted = v || undefined }, true))
    if (el.kind === 'video') {
      this.row('Fit', this.select(['contain', 'cover', 'fill'], el.fit ?? 'contain', (v) =>
        this.mutate(el.id, (e) => { (e as MediaElement).fit = v as MediaElement['fit'] }, true)))
      this.row('Corner radius', this.number(el.radius ?? 0, 1, (v, fin) =>
        this.mutate(el.id, (e) => { (e as MediaElement).radius = Math.max(v, 0) }, fin)))
      const poster = document.createElement('input')
      poster.type = 'text'
      poster.placeholder = t('Poster image URL (optional)')
      poster.value = el.poster && !el.poster.startsWith('data:') ? el.poster : ''
      poster.addEventListener('change', () =>
        this.mutate(el.id, (e) => {
          const m = e as MediaElement
          const v = poster.value.trim()
          if (v) m.poster = v; else delete m.poster
        }, true))
      this.row('Poster', poster)
    }
  }

  // --- element ops --------------------------------------------------------------

  private opsRow(els: SlideElement[]) {
    const row = document.createElement('div')
    row.className = 'ed-ops'
    row.append(
      this.opBtn(ICONS.copy, t('Duplicate'), () => this.duplicate(els)),
      this.opBtn(ICONS.trash, t('Delete'), () => this.deleteEls(els)),
    )
    this.host.appendChild(row)
  }

  /** Align / distribute / size / order / rotate — the arrange kit, in
   *  captioned, balanced rows. */
  private arrangeRows(els: SlideElement[]) {
    const textBtn = (label: string, title: string, onClick: () => void, enabled = true) => {
      const b = document.createElement('button')
      b.className = 'ed-btn ed-arrange-btn'
      b.textContent = label
      b.title = title
      b.disabled = !enabled
      b.addEventListener('click', onClick)
      return b
    }
    const group = (caption: string, buttons: HTMLElement[]) => {
      const row = document.createElement('div')
      row.className = 'ed-arrange-row'
      const cap = document.createElement('span')
      cap.className = 'ed-arrange-cap'
      cap.textContent = caption
      row.appendChild(cap)
      row.append(...buttons)
      this.host.appendChild(row)
    }

    group('Align', [
      textBtn('⇤', 'Align left', () => this.align(els, 'left')),
      textBtn('⇹', 'Align horizontal centers', () => this.align(els, 'centerX')),
      textBtn('⇥', 'Align right', () => this.align(els, 'right')),
      textBtn('⤒', 'Align top', () => this.align(els, 'top')),
      textBtn('⇳', 'Align vertical middles', () => this.align(els, 'middleY')),
      textBtn('⤓', 'Align bottom', () => this.align(els, 'bottom')),
    ])
    group('Space', [
      textBtn('⋯', 'Equal horizontal gaps (3+)', () => this.distribute(els, 'x'), els.length >= 3),
      textBtn('⋮', 'Equal vertical gaps (3+)', () => this.distribute(els, 'y'), els.length >= 3),
      textBtn('↔', 'Match widths — first selected sets the size (2+)', () => this.matchSize(els, 'w'), els.length >= 2),
      textBtn('↕', 'Match heights — first selected sets the size (2+)', () => this.matchSize(els, 'h'), els.length >= 2),
    ])
    group('Order', [
      textBtn('⇈', 'Bring to front', () => this.reorder(els, 'front')),
      textBtn('↑', 'Bring forward one step', () => this.step(els, +1)),
      textBtn('↓', 'Send backward one step', () => this.step(els, -1)),
      textBtn('⇊', 'Send to back', () => this.reorder(els, 'back')),
    ])

    const grouped = els.some((e) => e.groupId)
    if (els.length > 1 || grouped) {
      const g = document.createElement('button')
      g.className = 'ed-btn ed-btn-block'
      const allSame = els.length > 1 && els.every((e) => e.groupId && e.groupId === els[0].groupId)
      if (allSame || (grouped && els.length === 1)) {
        g.textContent = t('⛓ Ungroup')
        g.title = t('Dissolve the group (⇧⌘G)')
        g.addEventListener('click', () => this.ungroup(els))
      } else {
        g.textContent = t('⛓ Group')
        g.title = t('Elements select and move as one; Alt-click reaches a member (⌘G)')
        g.addEventListener('click', () => this.group(els))
      }
      this.host.appendChild(g)
    }
  }

  /** Same width/height for the whole selection — first selected is the reference. */
  private matchSize(els: SlideElement[], dim: 'w' | 'h') {
    if (els.length < 2) return
    const ref = els[0][dim]
    this.edit(() => { for (const el of els) el[dim] = ref }, true)
  }

  /** Single element aligns to the slide; a multi-selection aligns to its own bounds. */
  align(els: SlideElement[], edge: 'left' | 'centerX' | 'right' | 'top' | 'middleY' | 'bottom') {
    const { width, height } = this.store.doc.size
    const box = els.length === 1
      ? { x0: 0, y0: 0, x1: width, y1: height }
      : {
          x0: Math.min(...els.map((e) => e.x)),
          y0: Math.min(...els.map((e) => e.y)),
          x1: Math.max(...els.map((e) => e.x + e.w)),
          y1: Math.max(...els.map((e) => e.y + e.h)),
        }
    this.edit(() => {
      for (const el of els) {
        if (edge === 'left') el.x = box.x0
        if (edge === 'right') el.x = box.x1 - el.w
        if (edge === 'centerX') el.x = (box.x0 + box.x1) / 2 - el.w / 2
        if (edge === 'top') el.y = box.y0
        if (edge === 'bottom') el.y = box.y1 - el.h
        if (edge === 'middleY') el.y = (box.y0 + box.y1) / 2 - el.h / 2
      }
    }, true)
  }

  /** Even gaps between elements, first and last stay put. */
  distribute(els: SlideElement[], axis: 'x' | 'y') {
    if (els.length < 3) return
    const size = axis === 'x' ? 'w' : 'h'
    const sorted = [...els].sort((a, b) => a[axis] - b[axis])
    const first = sorted[0]
    const last = sorted[sorted.length - 1]
    const span = last[axis] + last[size] - first[axis]
    const total = sorted.reduce((s, e) => s + e[size], 0)
    const gap = (span - total) / (sorted.length - 1)
    this.edit(() => {
      let cursor = first[axis] + first[size] + gap
      for (const el of sorted.slice(1, -1)) {
        el[axis] = cursor
        cursor += el[size] + gap
      }
    }, true)
  }

  /** Move the selection one step up/down the paint order (adjacent swap). */
  step(els: SlideElement[], dir: 1 | -1) {
    const ids = new Set(els.map((e) => e.id))
    this.store.commit(() => {
      const arr = this.store.slide.elements
      const idxs = arr.map((e, i) => (ids.has(e.id) ? i : -1)).filter((i) => i >= 0)
      const ordered = dir > 0 ? [...idxs].reverse() : idxs
      for (const i of ordered) {
        const j = i + dir
        if (j < 0 || j >= arr.length || ids.has(arr[j].id)) continue
        ;[arr[i], arr[j]] = [arr[j], arr[i]]
      }
    })
  }

  group(els: SlideElement[]) {
    if (els.length < 2) return
    const gid = `grp-${uid()}`
    this.edit(() => { for (const el of els) el.groupId = gid }, true)
  }

  ungroup(els: SlideElement[]) {
    const gids = new Set(els.map((e) => e.groupId).filter(Boolean))
    this.edit(() => {
      for (const el of this.store.slide.elements) {
        if (el.groupId && gids.has(el.groupId)) delete el.groupId
      }
    }, true)
  }

  duplicate(els: SlideElement[]) {
    // clones of grouped elements get fresh group ids (kept consistent within
    // the batch) so a duplicated group is its own group, not the original's
    const gidMap = new Map<string, string>()
    const clones = els.map((el) => ({
      ...JSON.parse(JSON.stringify(el)),
      id: `${el.id.replace(/-copy\d*$/, '')}-copy${Math.floor(Math.random() * 1000)}`,
      x: el.x + 24,
      y: el.y + 24,
      ...(el.groupId
        ? { groupId: gidMap.get(el.groupId) ?? gidMap.set(el.groupId, `grp-${uid()}`).get(el.groupId)! }
        : {}),
    }))
    this.store.commit(() => this.store.slide.elements.push(...clones))
    this.store.select(clones.map((c) => c.id))
  }

  deleteEls(els: SlideElement[]) {
    const ids = new Set(els.map((e) => e.id))
    this.store.commit(() => {
      this.store.slide.elements = this.store.slide.elements.filter((e) => !ids.has(e.id))
    })
    this.store.select([])
  }

  reorder(els: SlideElement[], where: 'front' | 'back') {
    const ids = new Set(els.map((e) => e.id))
    this.store.commit(() => {
      const slide = this.store.slide
      const picked = slide.elements.filter((e) => ids.has(e.id))
      const rest = slide.elements.filter((e) => !ids.has(e.id))
      slide.elements = where === 'front' ? [...rest, ...picked] : [...picked, ...rest]
    })
  }

  // --- tiny DOM helpers -----------------------------------------------------------

  private mutate(id: string, fn: (el: SlideElement) => void, final: boolean) {
    const el = this.store.element(id)
    if (el) this.edit(() => fn(el), final)
  }

  private setNum(id: string, key: 'x' | 'y' | 'w' | 'h' | 'rotation' | 'opacity', v: number) {
    if (Number.isNaN(v)) return
    this.mutate(id, (el) => { (el as any)[key] = v }, true)
  }

  private section(title: string, info?: string) {
    const h = document.createElement('h3')
    h.className = 'ed-section'
    h.textContent = title
    if (info) {
      const infoIcon = document.createElement('span')
      infoIcon.className = 'ed-section-info'
      infoIcon.dataset.tooltip = t(info)
      h.appendChild(infoIcon)
    }
    this.host.appendChild(h)
    return h
  }

  private row(label: string, input: HTMLElement) {
    const row = document.createElement('label')
    row.className = 'ed-row'
    const span = document.createElement('span')
    span.textContent = t(label)
    // real help on hover (label + control): looked up by the RAW English label;
    // rows without an entry get no tooltip — never a useless label echo
    const tip = ROW_TIPS[label]
    if (tip && !input.dataset.tooltip) row.dataset.tooltip = t(tip)
    row.append(span, input)
    this.host.appendChild(row)
  }

  /** Sets a tooltip on an existing element instead of appending a separate,
   *  always-visible <p class="ed-hint"> paragraph — the block the tooltip
   *  appears on should already be in the DOM (usually the control the
   *  explanation is actually about). */
  private hintOn(el: HTMLElement, text: string) {
    el.dataset.tooltip = t(text)
  }

  private mini(label: string, value: number, onChange: (v: number) => void): HTMLElement {
    const wrap = document.createElement('label')
    wrap.className = 'ed-mini'
    const span = document.createElement('span')
    span.textContent = label
    const input = document.createElement('input')
    input.type = 'number'
    input.value = String(Math.round(value * 10) / 10)
    input.addEventListener('change', () => onChange(parseFloat(input.value)))
    wrap.append(span, input)
    return wrap
  }

  private number(value: number, step: number, onEdit: (v: number, final: boolean) => void, selection?: { prop: string; toCss: (n: number) => string }): HTMLElement {
    const input = document.createElement('input')
    input.type = 'number'
    input.step = String(step)
    input.value = String(value)
    let session: ReturnType<PropsPanel['startSelectionEditSession']> = null
    if (selection) {
      input.addEventListener('pointerdown', () => {
        if (!session) session = this.startSelectionEditSession(selection.prop)
      })
      input.addEventListener('blur', () => { session?.end(); session = null })
    }
    const emit = (final: boolean) => {
      const v = parseFloat(input.value)
      if (Number.isNaN(v)) return
      if (session) { session.apply(selection!.toCss(v)); return }
      if (final) onEdit(v, true)
    }
    input.addEventListener('input', () => emit(false))
    input.addEventListener('change', () => emit(true))
    return input
  }

  /** Native swatch (opens the browser's own color picker) plus a plain text
   *  field for typing/pasting a hex code (or any CSS color) directly — the
   *  plain `color()` picker below only offers the swatch. */
  private colorHex(value: string, onEdit: (v: string, final: boolean) => void, openDown = false): HTMLElement {
    const wrap = document.createElement('div')
    wrap.className = 'ed-colorhex ed-color-wrap'
    const hex = /^#[0-9a-fA-F]{6}$/.test(value) ? value : parseColor(value).hex
    const swatch = document.createElement('input')
    swatch.type = 'color'
    swatch.value = hex
    const text = document.createElement('input')
    text.type = 'text'
    text.className = 'ed-colorhex-text'
    text.value = value
    text.spellcheck = false
    text.placeholder = '#rrggbb'
    swatch.addEventListener('input', () => { text.value = swatch.value; popoverApi.syncFromOutside(swatch.value); onEdit(swatch.value, false) })
    swatch.addEventListener('change', () => { text.value = swatch.value; popoverApi.syncFromOutside(swatch.value); onEdit(swatch.value, true) })
    text.addEventListener('change', () => {
      const v = text.value.trim()
      if (!v) return
      onEdit(v, true)
      if (/^#[0-9a-fA-F]{6}$/.test(v)) { swatch.value = v; popoverApi.syncFromOutside(v) }
    })
    wrap.append(swatch, text)

    const popoverApi = this.buildColorPopover(value, (combined, final) => {
      const combinedHex = parseColor(combined).hex
      swatch.value = combinedHex
      text.value = combined
      onEdit(combined, final)
    }, openDown)
    wrap.appendChild(popoverApi.el)
    this.attachHorizontalClamp(wrap, popoverApi.el)
    const bridge = document.createElement('div')
    bridge.className = 'ed-color-bridge' + (openDown ? ' ed-color-bridge-down' : '')
    wrap.appendChild(bridge)

    return wrap
  }

  /** Captures the current text selection, if one exists AND is a real
   *  (non-collapsed) range inside an actively-edited text element on the
   *  canvas — call this on pointerdown, before a native picker (color,
   *  etc.) steals focus and the DOM selection is very likely lost. */
  private captureTextSelection(): Range | null {
    const sel = window.getSelection()
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null
    const inner = document.querySelector('.bento-editing .bento-text-inner')
    if (!inner || !inner.contains(sel.anchorNode)) return null
    return sel.getRangeAt(0).cloneRange()
  }

  /** Starts an "apply this CSS property to the selected text" session —
   *  spans the control's ENTIRE focus lifetime, not just a single value
   *  change. The first apply() wraps the captured selection in a fresh
   *  span; every later apply() in the same session (repeated stepper
   *  clicks, arrow-key nudges, dragging a native color picker's own
   *  sliders — anything short of the control actually losing focus)
   *  just updates that same span's style property directly, which is
   *  both cheap and immune to the original Range going stale after the
   *  first DOM mutation. Call end() on the control's own blur — NOT
   *  after each value change — to resume the canvas's paused commit.
   *  Returns null when there's no real selection to start a session
   *  for, so the caller's own whole-element fallback path runs instead. */
  private startSelectionEditSession(prop: string): { apply: (value: string) => void; end: () => void } | null {
    const range = this.captureTextSelection()
    if (!range) return null
    this.canvas.pauseBlurCommit()
    let span: HTMLElement | null = null
    return {
      apply: (value: string) => {
        if (span) { span.style.setProperty(prop, value); return }
        span = document.createElement('span')
        span.style.setProperty(prop, value)
        span.appendChild(range.extractContents())
        range.insertNode(span)
        const sel = window.getSelection()
        sel?.removeAllRanges()
        const after = document.createRange()
        after.selectNodeContents(span)
        sel?.addRange(after)
      },
      end: () => {
        if (this.canvas.resumeBlurCommit()) this.suppressNextRebuild = true
      },
    }
  }

  /** Wraps the current text selection as a footnote marker — 'hint' for a
   *  hover explanation (word gets a subtle highlight + the explanation as
   *  a data-tooltip), 'link' for a clickable jump to the slide's own
   *  Zusatztext/longRead editor. Returns false when there's no real
   *  selection to wrap (caller should tell the person to select a word
   *  first). A one-shot action, unlike startSelectionEditSession's own
   *  ongoing session — commits right away via pause/resumeBlurCommit
   *  around the single DOM change. */
  private wrapSelectionAsFootnote(range: Range, kind: 'hint' | 'link', extra: { hint?: string; onLinkClick?: () => void }) {
    const span = document.createElement('span')
    span.className = kind === 'hint' ? 'bento-footnote-hint' : 'bento-footnote-link'
    if (kind === 'hint' && extra.hint) span.dataset.tooltip = extra.hint
    if (kind === 'link') span.addEventListener('click', () => extra.onLinkClick?.())
    span.appendChild(range.extractContents())
    range.insertNode(span)
  }

  /** Strips a given CSS property from every inline style in an HTML
   *  fragment — used when a property is applied to the WHOLE element
   *  (nothing selected): any leftover per-character override of that
   *  same property (from an earlier partial-selection edit) would
   *  otherwise keep masking the new element-level value in exactly the
   *  characters it was applied to, so those overrides need clearing for
   *  the whole-element change to actually show through uniformly. */
  private clearCssPropFromHtml(html: string, prop: string): string {
    const div = document.createElement('div')
    div.innerHTML = html
    div.querySelectorAll<HTMLElement>('[style]').forEach((node) => {
      node.style.removeProperty(prop)
      if (!node.getAttribute('style')?.trim()) node.removeAttribute('style')
    })
    return div.innerHTML
  }

  private static RECENT_COLORS_KEY = 'bento-recent-colors'
  private static pushRecentColor(hex: string) {
    const list = lsJson<string[]>(PropsPanel.RECENT_COLORS_KEY, [])
    const next = [hex, ...list.filter((c) => c.toLowerCase() !== hex.toLowerCase())].slice(0, 12)
    lsSet(PropsPanel.RECENT_COLORS_KEY, JSON.stringify(next))
  }

  /** Grayscale row, then 7 hues (columns) at decreasing lightness (rows) —
   *  the same "grayscale + hue/lightness grid" structure most design tools
   *  default to. Generated once via HSL->RGB and hardcoded here (a fixed,
   *  curated default, not something recomputed at runtime). */
  private static DEFAULT_PALETTE: string[][] = [
    ['#ffffff', '#dbdbdb', '#b6b6b6', '#929292', '#6d6d6d', '#494949', '#242424', '#000000'],
    ['#f2c0c0', '#f2d9c0', '#f2e9c0', '#c0f2d9', '#c0f2f2', '#c0d9f2', '#d9c0f2', '#f2c0e1'],
    ['#e68989', '#e6b889', '#e6d789', '#89e6b8', '#89e6e6', '#89b8e6', '#b889e6', '#e689c7'],
    ['#db5757', '#db9957', '#dbc557', '#57db99', '#57dbdb', '#5799db', '#9957db', '#db57af'],
    ['#d22d2d', '#d2802d', '#d2b72d', '#2dd280', '#2dd2d2', '#2d80d2', '#802dd2', '#d22d9b'],
    ['#a82424', '#a86624', '#a89224', '#24a866', '#24a8a8', '#2466a8', '#6624a8', '#a8247c'],
    ['#7e1b1b', '#7e4d1b', '#7e6e1b', '#1b7e4d', '#1b7e7e', '#1b4d7e', '#4d1b7e', '#7e1b5d'],
    ['#541212', '#543312', '#544912', '#125433', '#125454', '#123354', '#331254', '#54123e'],
  ]

  /** Builds the hover-popover CONTENT shared between color() and
   *  colorHex() — opacity slider, the 8x8 palette + 2 rows of recent
   *  colors, and a hex text field. Owns its own hex/alpha state
   *  internally (seeded from `initial`); calls onChange(combined, final)
   *  — combineColor(hex, alpha) — whenever a swatch, the slider, or the
   *  hex field changes it. `syncFromOutside(hex)` lets a caller's OWN
   *  separate input (the native swatch, or colorHex()'s own visible text
   *  field) keep this popover's hex field in sync when IT changes the
   *  color instead. */
  /** Keeps a color popover from overflowing past the viewport's left edge
   *  — see this method's own call sites in color()/colorHex(). The panel
   *  itself is user-resizable down to 190px (Editor.PANEL_BOUNDS), well
   *  under the popover's own ~192px width, so the static right:0 CSS
   *  anchor alone can't guarantee it fits at every possible panel width;
   *  recomputed on every hover since that width can change between one
   *  hover and the next. */
  private attachHorizontalClamp(wrap: HTMLElement, popover: HTMLElement) {
    const MARGIN = 6
    wrap.addEventListener('mouseenter', () => {
      popover.style.left = ''
      popover.style.right = '0'
      const popRect = popover.getBoundingClientRect()
      if (popRect.left < MARGIN) {
        const wrapRect = wrap.getBoundingClientRect()
        popover.style.right = 'auto'
        popover.style.left = `${MARGIN - wrapRect.left}px`
      }
    })
  }

  /** The eyedropper's actual picker: the browser's native one where it
   *  exists (Chromium — window.EyeDropper), else canvas.pickColorFromSlide()
   *  (Firefox, Safari — rasterize the slide once, sample the clicked pixel).
   *  Same {sRGBHex}-shaped result, or null on cancel, either way — every
   *  dropBtn click handler calls this instead of branching on EyeDropper
   *  support itself. */
  private async pickColor(): Promise<{ sRGBHex: string } | null> {
    if (typeof (window as any).EyeDropper === 'function') {
      try {
        return await new (window as any).EyeDropper().open()
      } catch {
        return null // user cancelled (Esc / clicked away)
      }
    }
    return this.canvas.pickColorFromSlide()
  }

  private buildColorPopover(
    initial: string,
    onChange: (combined: string, final: boolean) => void,
    openDown: boolean,
  ): { el: HTMLElement; syncFromOutside: (hex: string) => void } {
    const parsed = parseColor(initial)
    let hex = parsed.hex
    let alpha = parsed.a

    const popover = document.createElement('div')
    popover.className = 'ed-color-popover' + (openDown ? ' ed-color-popover-down' : '')

    const alphaSlider = document.createElement('input')
    alphaSlider.type = 'range'
    alphaSlider.min = '0'
    alphaSlider.max = '100'
    alphaSlider.value = String(Math.round(alpha * 100))
    alphaSlider.className = 'ed-color-alpha-slider'
    alphaSlider.dataset.tooltip = t('Transparenz')
    alphaSlider.addEventListener('input', () => { alpha = parseInt(alphaSlider.value, 10) / 100; onChange(combineColor(hex, alpha), false) })
    alphaSlider.addEventListener('change', () => onChange(combineColor(hex, alpha), true))
    popover.appendChild(alphaSlider)

    const grid = document.createElement('div')
    grid.className = 'ed-color-grid'
    const addSwatch = (swHex: string | null) => {
      const sw = document.createElement('button')
      sw.type = 'button'
      sw.className = 'ed-color-swatch' + (swHex ? '' : ' ed-color-swatch-empty')
      if (swHex) {
        sw.style.background = swHex
        sw.dataset.tooltip = swHex
        sw.addEventListener('click', () => {
          hex = swHex
          hexRow.value = hex
          onChange(combineColor(hex, alpha), true)
          PropsPanel.pushRecentColor(hex)
        })
      } else {
        sw.disabled = true
      }
      grid.appendChild(sw)
    }
    for (const row of PropsPanel.DEFAULT_PALETTE) for (const swHex of row) addSwatch(swHex)
    const recent = lsJson<string[]>(PropsPanel.RECENT_COLORS_KEY, [])
    for (let i = 0; i < 16; i++) addSwatch(recent[i] ?? null)
    popover.appendChild(grid)

    const hexRow = document.createElement('input')
    hexRow.type = 'text'
    hexRow.className = 'ed-color-hex-input'
    hexRow.value = hex
    hexRow.spellcheck = false
    hexRow.addEventListener('change', () => {
      hex = /^#[0-9a-fA-F]{6}$/.test(hexRow.value) ? hexRow.value : parseColor(hexRow.value).hex
      hexRow.value = hex
      onChange(combineColor(hex, alpha), true)
      PropsPanel.pushRecentColor(hex)
    })

    const hexRowWrap = document.createElement('div')
    hexRowWrap.className = 'ed-color-hexrow'
    hexRowWrap.appendChild(hexRow)

    // Eyedropper — see pickColor() for which picker actually runs.
    const dropBtn = document.createElement('button')
    dropBtn.type = 'button'
    dropBtn.className = 'ed-color-eyedropper'
    dropBtn.innerHTML = ICONS.eyedropper
    dropBtn.dataset.tooltip = t('Pick a color from the slide')
    dropBtn.addEventListener('click', async () => {
      const result = await this.pickColor()
      if (!result) return
      hex = result.sRGBHex
      hexRow.value = hex
      onChange(combineColor(hex, alpha), true)
      PropsPanel.pushRecentColor(hex)
    })
    hexRowWrap.appendChild(dropBtn)

    popover.appendChild(hexRowWrap)

    return { el: popover, syncFromOutside: (h) => { hex = h; hexRow.value = h } }
  }

  private color(value: string, onEdit: (v: string, final: boolean) => void, selectionProp?: string, openDown = false): HTMLElement {
    const wrap = document.createElement('div')
    wrap.className = 'ed-color-wrap'

    const swatch = document.createElement('input')
    swatch.type = 'color'
    swatch.className = 'ed-color-swatch-btn'
    swatch.value = /^#[0-9a-fA-F]{6}$/.test(value) ? value : parseColor(value).hex

    let session: ReturnType<PropsPanel['startSelectionEditSession']> = null
    if (selectionProp) {
      swatch.addEventListener('pointerdown', () => { if (!session) session = this.startSelectionEditSession(selectionProp) })
      swatch.addEventListener('blur', () => { session?.end(); session = null })
    }
    const emitFromSwatch = (final: boolean) => {
      popoverApi.syncFromOutside(swatch.value)
      if (session) { session.apply(swatch.value); return }
      onEdit(swatch.value, final)
      if (final) PropsPanel.pushRecentColor(swatch.value)
    }
    swatch.addEventListener('input', () => emitFromSwatch(false))
    swatch.addEventListener('change', () => emitFromSwatch(true))
    wrap.appendChild(swatch)

    const popoverApi = this.buildColorPopover(value, (combined, final) => {
      swatch.value = parseColor(combined).hex
      if (session) { session.apply(combined); return }
      onEdit(combined, final)
    }, openDown)
    wrap.appendChild(popoverApi.el)
    this.attachHorizontalClamp(wrap, popoverApi.el)
    const bridge = document.createElement('div')
    bridge.className = 'ed-color-bridge' + (openDown ? ' ed-color-bridge-down' : '')
    wrap.appendChild(bridge)

    return wrap
  }

  /** Color swatch + opacity %. Native color inputs have no alpha channel, so
   *  the pair round-trips rgba()/#rrggbbaa strings losslessly. */
  private colorAlpha(value: string, onEdit: (v: string, final: boolean) => void): HTMLElement {
    const wrap = document.createElement('div')
    wrap.className = 'ed-coloralpha'
    const parsed = parseColor(value)
    const col = document.createElement('input')
    col.type = 'color'
    col.value = parsed.hex
    const alpha = document.createElement('input')
    alpha.type = 'number'
    alpha.min = '0'
    alpha.max = '100'
    alpha.step = '1'
    alpha.value = String(Math.round(parsed.a * 100))
    alpha.title = t('Opacity %')
    const emit = (final: boolean) => {
      const raw = parseFloat(alpha.value)
      const a = Number.isFinite(raw) ? Math.min(Math.max(raw / 100, 0), 1) : 1
      onEdit(combineColor(col.value, a), final)
    }
    col.addEventListener('input', () => emit(false))
    col.addEventListener('change', () => emit(true))
    alpha.addEventListener('change', () => emit(true))
    wrap.append(col, alpha)

    // Eyedropper — see pickColor(); added here too since colorAlpha() is its
    // own separate control (no popover) and doesn't get one for free.
    {
      const dropBtn = document.createElement('button')
      dropBtn.type = 'button'
      dropBtn.className = 'ed-color-eyedropper'
      dropBtn.innerHTML = ICONS.eyedropper
      dropBtn.dataset.tooltip = t('Pick a color from the slide')
      dropBtn.addEventListener('click', async () => {
        const result = await this.pickColor()
        if (!result) return
        col.value = result.sRGBHex
        emit(true)
        PropsPanel.pushRecentColor(result.sRGBHex)
      })
      wrap.appendChild(dropBtn)
    }

    return wrap
  }

  /** Weight picker with the familiar named weights; stores the numeric value. */
  private weightSelect(el: TextElement): HTMLElement {
    const WEIGHTS: Array<[number, string]> = [
      [100, 'Thin'], [200, 'Extra light'], [300, 'Light'], [400, 'Regular'],
      [500, 'Medium'], [600, 'Semibold'], [700, 'Bold'], [800, 'Extra bold'], [900, 'Black'],
    ]
    const sel = document.createElement('select')
    const current = el.fontWeight ?? 400
    if (!WEIGHTS.some(([n]) => n === current)) {
      const o = document.createElement('option')
      o.value = String(current)
      o.textContent = t('Custom ({n})', { n: current })
      o.selected = true
      sel.appendChild(o)
    }
    for (const [n, name] of WEIGHTS) {
      const o = document.createElement('option')
      o.value = String(n)
      o.textContent = t(name)
      o.style.fontWeight = String(n)
      if (n === current) o.selected = true
      sel.appendChild(o)
    }
    let session: ReturnType<PropsPanel['startSelectionEditSession']> = null
    sel.addEventListener('pointerdown', () => {
      if (!session) session = this.startSelectionEditSession('font-weight')
    })
    sel.addEventListener('blur', () => { session?.end(); session = null })
    sel.addEventListener('change', () => {
      if (session) { session.apply(sel.value); return }
      this.mutate(el.id, (e) => {
        const te = e as TextElement
        te.fontWeight = parseInt(sel.value)
        te.html = this.clearCssPropFromHtml(te.html, 'font-weight')
      }, true)
    })
    return sel
  }

  private select(options: string[], value: string, onChange: (v: string) => void, className?: string): HTMLElement {
    const sel = document.createElement('select')
    if (className) sel.className = className
    for (const opt of options) {
      const o = document.createElement('option')
      o.value = opt
      o.textContent = t(opt)
      if (opt === value) o.selected = true
      sel.appendChild(o)
    }
    sel.addEventListener('change', () => onChange(sel.value))
    return sel
  }

  private toggle(value: boolean, onChange: (v: boolean) => void): HTMLElement {
    const cb = document.createElement('input')
    cb.type = 'checkbox'
    cb.className = 'ed-toggle'
    cb.checked = value
    cb.addEventListener('change', () => onChange(cb.checked))
    return cb
  }

  private opBtn(icon: string, title: string, onClick: () => void): HTMLElement {
    const btn = document.createElement('button')
    btn.className = 'ed-btn ed-btn-icon'
    btn.title = title
    btn.innerHTML = icon
    btn.addEventListener('click', onClick)
    return btn
  }
}

/** Any CSS color → {hex, a}. Handles #rgb/#rrggbb/#rrggbbaa/rgb()/rgba()/transparent. */
export function parseColor(v: string): { hex: string; a: number } {
  if (!v || v === 'transparent' || v === 'none') return { hex: '#000000', a: 0 }
  const m = v.match(/rgba?\(([^)]+)\)/)
  if (m) {
    const parts = m[1].split(/[\s,/]+/).map((s) => parseFloat(s))
    const [r, g, b] = parts
    const a = parts.length > 3 && Number.isFinite(parts[3]) ? parts[3] : 1
    if ([r, g, b].every((n) => Number.isFinite(n))) {
      const hex = '#' + [r, g, b].map((n) => Math.round(Math.min(Math.max(n, 0), 255)).toString(16).padStart(2, '0')).join('')
      return { hex, a: Math.min(Math.max(a, 0), 1) }
    }
  }
  let hex = v.trim()
  if (/^#[0-9a-fA-F]{3}$/.test(hex)) hex = '#' + [...hex.slice(1)].map((c) => c + c).join('')
  if (/^#[0-9a-fA-F]{8}$/.test(hex)) return { hex: hex.slice(0, 7), a: parseInt(hex.slice(7), 16) / 255 }
  if (/^#[0-9a-fA-F]{6}$/.test(hex)) return { hex, a: 1 }
  return { hex: '#1E2A3A', a: 1 }
}

/** {hex, a} → the shortest CSS color that keeps the alpha. */
export function combineColor(hex: string, a: number): string {
  if (a >= 1) return hex
  const r = parseInt(hex.slice(1, 3), 16)
  const g = parseInt(hex.slice(3, 5), 16)
  const b = parseInt(hex.slice(5, 7), 16)
  return `rgba(${r}, ${g}, ${b}, ${Math.round(a * 1000) / 1000})`
}

/** Aesthetic shadow presets offered in the panel (custom values stay 'custom'). */
const SHADOW_PRESETS: Record<string, { x?: number; y?: number; blur: number; color: string }> = {
  subtle: { y: 2, blur: 10, color: 'rgba(10,16,28,0.25)' },
  soft: { y: 10, blur: 28, color: 'rgba(10,16,28,0.32)' },
  elevated: { y: 24, blur: 56, color: 'rgba(8,12,22,0.45)' },
  glow: { blur: 40, color: 'rgba(255,238,214,0.55)' },
}
