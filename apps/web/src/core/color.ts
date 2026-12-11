/** Colour maths for a pasted palette: WCAG contrast, computed locally. */

export interface PaletteColor {
  hex: string
  name: string
}

/** "#0af" or "#00AAFF" or "#00AAFFCC" as "#00AAFF". */
export function normalizeHex(raw: string): string | null {
  const m = raw.trim().match(/^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i)
  if (!m) return null
  let h = m[1]
  if (h.length <= 4) h = h.slice(0, 3).split('').map((c) => c + c).join('')
  return `#${h.slice(0, 6).toUpperCase()}`
}

export function rgbToHex(r: number, g: number, b: number): string {
  const part = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0')
  return `#${part(r)}${part(g)}${part(b)}`.toUpperCase()
}

function luminance(hex: string): number {
  const n = Number.parseInt(hex.slice(1), 16)
  const channel = (v: number) => {
    const s = v / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * channel((n >> 16) & 255) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255)
}

/** WCAG contrast ratio between two "#RRGGBB" colours, 1 to 21. */
export function contrast(a: string, b: string): number {
  const la = luminance(a)
  const lb = luminance(b)
  const ratio = (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)
  return Math.round(ratio * 100) / 100
}

/** What a contrast ratio is good for, in the words of WCAG. */
export function contrastGrade(ratio: number): string {
  if (ratio >= 7) return 'AAA'
  if (ratio >= 4.5) return 'AA'
  if (ratio >= 3) return 'AA for large text'
  return 'too low for text'
}

/** Black or white, whichever reads better on the colour. */
export function bestTextOn(hex: string): { color: '#000000' | '#FFFFFF'; ratio: number } {
  const onBlack = contrast(hex, '#000000')
  const onWhite = contrast(hex, '#FFFFFF')
  return onBlack >= onWhite ? { color: '#000000', ratio: onBlack } : { color: '#FFFFFF', ratio: onWhite }
}

/** The two colours of a palette that read best on each other. */
export function bestPair(colors: PaletteColor[]): { a: PaletteColor; b: PaletteColor; ratio: number } | null {
  let best: { a: PaletteColor; b: PaletteColor; ratio: number } | null = null
  for (let i = 0; i < colors.length; i += 1) {
    for (let j = i + 1; j < colors.length; j += 1) {
      const ratio = contrast(colors[i].hex, colors[j].hex)
      if (!best || ratio > best.ratio) best = { a: colors[i], b: colors[j], ratio }
    }
  }
  return best
}

/** The palette as CSS custom properties, ready to paste into a stylesheet. */
export function paletteCss(colors: PaletteColor[]): string {
  const used = new Set<string>()
  const lines = colors.map((c, i) => {
    let slug = c.name.toLowerCase().replace(/^[-$@]+/, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
    if (!slug || used.has(slug)) slug = `color-${i + 1}`
    used.add(slug)
    return `  --${slug}: ${c.hex};`
  })
  return `:root {\n${lines.join('\n')}\n}`
}
