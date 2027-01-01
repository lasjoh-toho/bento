// SPDX-License-Identifier: MIT
// Typen für den gemeinsamen Bildfilter-Kern (bildfilter.js). Die .js-Datei kommt aus Collegare
// (client/public/bildfilter/bildfilter.js, scripts/bildfilter-verteilen.sh) und wird hier nicht von Hand geändert.
export {}

type Rect = { left: number; top: number; width: number; height: number }
type Fx = Record<string, unknown>

declare global {
  interface Window {
    AgBildfilter?: {
      version: string
      apply(src: string, fx: Fx, opt?: { max?: number; format?: 'png' | 'auto' }): Promise<string>
      active(fx: Fx | undefined): boolean
      describe(fx: Fx | undefined): string
      open(opt: {
        src: string
        fx?: Fx
        side?: () => Rect | null
        preview?: (url: string | null) => void
        max?: number
        format?: 'png' | 'auto'
        paper?: string
        title?: string
        theme?: 'light' | 'dark'
      }): Promise<null | { fx: Fx; src: string }>
    }
  }
}
