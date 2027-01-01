// SPDX-License-Identifier: MIT
// Copyright (c) 2026 The Bento authors
//
// Kontextmenü der Arbeitsfläche (Collegare, Wunsch Jo 1.1.2027): Rechtsklick auf
// ein Element oder die leere Folie zeigt Kopieren/Ausschneiden/Einfügen, die
// Befehle für das Element, „Auf Objekt zoomen“ und die angewendeten Effekte mit
// „Zu den Einstellungen“. Die Einträge baut der Editor; hier nur die Anzeige.

export type CtxEntry =
  | { head: string }
  | { sep: true }
  | { note: string }
  | { label: string; icon?: string; keys?: string; disabled?: boolean; onClick: () => void }

let open: HTMLElement | null = null
let cleanup: (() => void) | null = null

export function closeContextMenu() {
  cleanup?.()
  cleanup = null
  open?.remove()
  open = null
}

export function contextMenuOpen() { return !!open }

/** Shows the menu at the pointer (client px), kept inside the window. */
export function openContextMenu(entries: CtxEntry[], x: number, y: number) {
  closeContextMenu()
  const menu = document.createElement('div')
  menu.className = 'ed-menu ed-ctxmenu'
  menu.setAttribute('role', 'menu')
  for (const e of entries) {
    if ('sep' in e) {
      menu.appendChild(Object.assign(document.createElement('div'), { className: 'ed-menu-sep' }))
    } else if ('head' in e) {
      menu.appendChild(Object.assign(document.createElement('div'), { className: 'ed-ctx-head', textContent: e.head }))
    } else if ('note' in e) {
      menu.appendChild(Object.assign(document.createElement('div'), { className: 'ed-ctx-note', textContent: e.note }))
    } else {
      const b = document.createElement('button')
      b.type = 'button'
      b.className = 'ed-btn ed-ctx-item'
      b.setAttribute('role', 'menuitem')
      b.innerHTML = `<span class="ed-ctx-ico">${e.icon ?? ''}</span>`
      b.appendChild(Object.assign(document.createElement('span'), { className: 'ed-ctx-label', textContent: e.label }))
      if (e.keys) b.appendChild(Object.assign(document.createElement('span'), { className: 'ed-ctx-keys', textContent: e.keys }))
      b.disabled = !!e.disabled
      b.addEventListener('click', (ev) => {
        ev.stopPropagation()
        closeContextMenu()
        e.onClick()
      })
      menu.appendChild(b)
    }
  }
  // drop a leading/trailing/doubled separator
  const kids = [...menu.children]
  kids.forEach((k, i) => {
    if (!k.classList.contains('ed-menu-sep')) return
    const prev = kids[i - 1]
    if (i === 0 || i === kids.length - 1 || prev?.classList.contains('ed-menu-sep')) k.remove()
  })
  document.body.appendChild(menu)
  const r = menu.getBoundingClientRect()
  const left = Math.max(4, Math.min(x, window.innerWidth - r.width - 4))
  const top = y + r.height > window.innerHeight - 4 ? Math.max(4, y - r.height) : y
  menu.style.left = `${left}px`
  menu.style.top = `${top}px`
  open = menu

  const onDown = (ev: Event) => { if (!menu.contains(ev.target as Node)) closeContextMenu() }
  const onKey = (ev: KeyboardEvent) => {
    if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); closeContextMenu() }
  }
  const onCtx = (ev: Event) => { if (menu.contains(ev.target as Node)) ev.preventDefault() }
  const onBlur = () => closeContextMenu()
  document.addEventListener('pointerdown', onDown, true)
  document.addEventListener('keydown', onKey, true)
  document.addEventListener('contextmenu', onCtx, true)
  window.addEventListener('blur', onBlur)
  window.addEventListener('resize', onBlur)
  cleanup = () => {
    document.removeEventListener('pointerdown', onDown, true)
    document.removeEventListener('keydown', onKey, true)
    document.removeEventListener('contextmenu', onCtx, true)
    window.removeEventListener('blur', onBlur)
    window.removeEventListener('resize', onBlur)
  }
}
