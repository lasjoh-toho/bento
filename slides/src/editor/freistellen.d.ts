// SPDX-License-Identifier: MIT
// Typen für den gemeinsamen Freistell-Kern (freistellen.js). Die .js-Datei kommt aus Collegare
// (client/public/freistellen/freistellen.js, scripts/freistellen-verteilen.sh) und wird hier nicht von Hand geändert.
export {}

type Rect = { left: number; top: number; width: number; height: number }

declare global {
  interface Window {
    AgFreistellen?: {
      version: string
      open(opt: {
        src: string
        target?: HTMLElement | (() => HTMLElement | null)
        page?: HTMLElement
        mask?: string
        crop?: { x: number; y: number; w: number; h: number }
        rect?: (target: HTMLElement) => { img: Rect; clip: Rect; flip: boolean }
        trim?: boolean
        clone?: boolean
        title?: string
        theme?: 'light' | 'dark'
        /** Seitenleiste: Kontrollrahmen und Einstellungen dort statt als Leiste oben (Kern 1.1.0) */
        side?: () => Rect | null
      }): Promise<null | { src: string; ar: number; mask: string; trim: { x: number; y: number; w: number; h: number }; color: string | null; changed: boolean }>
    }
  }
}
