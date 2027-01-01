import { getLocale } from '@/i18n/messages'

/** A file a spreadsheet opens in the reader's language: French ones expect ";" and a decimal comma. */
export function spreadsheet(rows: (string | number | null)[][]): Blob {
  const french = getLocale() === 'fr'
  const delimiter = french ? ';' : ','
  const cell = (value: string | number | null): string => {
    if (value === null) return ''
    if (typeof value === 'number') return french ? String(value).replace('.', ',') : String(value)
    // A title must never run as a formula.
    const text = /^[=+\-@\t\r]/u.test(value) ? `'${value}` : value
    return /["\n\r;,]/u.test(text) ? `"${text.replaceAll('"', '""')}"` : text
  }
  // The mark makes spreadsheets read accents correctly.
  return new Blob([`\uFEFF${rows.map(row => row.map(cell).join(delimiter)).join('\r\n')}\r\n`], { type: 'text/csv;charset=utf-8' })
}

/** Usable as a file name everywhere. */
export function fileName(name: string): string {
  return `${name.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/gu, '').slice(0, 80) || 'paperwrench'}.csv`
}
