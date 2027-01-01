/** Check a corrected file. Either every row is usable and there is a preview, or nothing is staged. */

import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'

import { correctionsApi, previewsApi } from '@/api/client'
import { useCustomFields } from '@/api/queries'
import type { CsvDateFormat, CsvImportReport } from '@/api/types'
import { PaperlessLink } from '@/components/documents/paperless-link'
import { StagedReview } from '@/components/scans/staged-review'
import { inputClass } from '@/components/scans/styles'
import { keyLabel } from '@/components/scans/values'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { errorMessage, issueMessage } from '@/i18n/errors'
import { fillIn, formatNumber } from '@/i18n/format'
import { messages } from '@/i18n/messages'

const MAX_BYTES = 10 * 1024 * 1024
const DATE_FORMATS: readonly CsvDateFormat[] = ['iso', 'dmy', 'mdy']

export function ImportCard() {
  const m = messages.corrections
  const [file, setFile] = useState<File | null>(null)
  const [dates, setDates] = useState<CsvDateFormat>('iso')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [report, setReport] = useState<CsvImportReport | null>(null)
  const [round, setRound] = useState(0)
  /** The unused preview the server still holds for this page. */
  const retained = useRef<string | null>(null)
  const alive = useRef(true)

  function release() {
    if (retained.current) void previewsApi.discard(retained.current).catch(() => {})
    retained.current = null
  }
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false; release() }
  }, [])
  /** A result describes one file read one way: any other choice makes it obsolete. */
  function reset() { release(); setReport(null); setError('') }

  async function run() {
    if (!file) return
    reset()
    if (file.size > MAX_BYTES) { setError(m.tooLarge); return }
    setBusy(true)
    try {
      const result = await correctionsApi.import(file, dates)
      retained.current = result.preview?.id ?? null
      if (!alive.current) { release(); return }
      setReport(result)
      setRound(value => value + 1)
    } catch (cause) { if (alive.current) setError(errorMessage(cause)) }
    finally { if (alive.current) setBusy(false) }
  }

  return <>
    <Card><CardContent className="space-y-5 pt-6">
      <h3 className="font-semibold">{m.importTitle}</h3>
      <div className="flex flex-wrap items-end gap-3">
        <label className="min-w-0 max-w-full space-y-1 text-sm">{m.file}
          <input type="file" accept=".csv,text/csv" disabled={busy} className="block max-w-full"
            onChange={event => { reset(); setFile(event.target.files?.[0] ?? null) }} /></label>
        <label className="space-y-1 text-sm">{m.dateFormat}
          <select className={`${inputClass} block`} value={dates} disabled={busy}
            onChange={event => { reset(); setDates(event.target.value as CsvDateFormat) }}>
            {DATE_FORMATS.map(item => <option key={item} value={item}>{m.dateFormats[item]}</option>)}
          </select></label>
        <Button disabled={busy || !file} onClick={() => void run()}>{busy ? m.importing : m.import}</Button>
      </div>
      {error && <p role="alert" className="text-destructive">{error}</p>}
      {report && <Report report={report} />}
    </CardContent></Card>
    {report?.preview && <StagedReview key={round} title={m.previewTitle} back={messages.change.no} preview={report.preview}
      onApply={correctionsApi.apply}
      onApplied={() => { retained.current = null }} onDiscard={reset} />}
  </>
}

function Report({ report }: { report: CsvImportReport }) {
  const m = messages.corrections
  const fields = useCustomFields().data ?? []
  return <div className="space-y-3">
    {report.ignored_columns.length > 0 &&
      <p className="break-words text-sm">{fillIn(m.ignored, { columns: report.ignored_columns.join(', ') })}</p>}
    {report.issue_count === 0 && report.preview === null && <p role="status">{m.nothing}</p>}
    {report.issue_count > 0 && <>
      <div role="alert" className="space-y-1">
        <p className="font-semibold text-destructive">{m.issueCount(report.issue_count)}</p>
        <p>{m.refused}</p>
      </div>
      {report.issue_count > report.issues.length &&
        <p className="text-sm">{fillIn(m.issuesShown, { count: formatNumber(report.issues.length) })}</p>}
      <div className="max-h-96 overflow-auto" tabIndex={0} role="region" aria-label={m.problem}>
        <table className="w-full text-left text-sm">
          <thead><tr>{[m.row, m.column, m.problem, m.document].map(label =>
            <th className="p-2" key={label} scope="col">{label}</th>)}</tr></thead>
          <tbody>{report.issues.map((issue, index) => <tr className="border-t align-top" key={index}>
            <td className="p-2">{issue.row ?? m.wholeFile}</td>
            <td className="break-words p-2">{issue.column === null ? '' : keyLabel(issue.column, fields)}</td>
            <td className="p-2">{issueMessage(issue.code)}</td>
            <td className="p-2">{issue.document_id !== null && <span className="flex flex-col items-start gap-1">
              <Link className="text-primary underline" to={`/documents/${issue.document_id}`}>{m.openDocument}</Link>
              <PaperlessLink documentId={issue.document_id} title={null} className="whitespace-nowrap" /></span>}</td>
          </tr>)}</tbody>
        </table></div>
    </>}
  </div>
}
