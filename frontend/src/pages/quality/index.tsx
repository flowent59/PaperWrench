/** Everything being watched, with what is missing right now. Reads only. */

import { useQuery } from '@tanstack/react-query'
import { Link, useLocation } from 'react-router'

import { schemasApi } from '@/api/client'
import { useFieldOptions } from '@/components/scans/fields'
import { buttonVariants } from '@/components/ui/button'
import { errorMessage } from '@/i18n/errors'
import { messages } from '@/i18n/messages'

import { Check } from './check'

export function QualityPageView() {
  const m = messages.quality
  const { state } = useLocation()
  const changed = (state as { check?: number } | null)?.check
  const options = useFieldOptions()
  const schemas = useQuery({ queryKey: ['schemas'], queryFn: schemasApi.list })
  // The one just saved comes first: its result is what the person expects to see.
  const checks = [...schemas.data ?? []].sort((a, b) => Number(b.id === changed) - Number(a.id === changed))

  return <div className="mx-auto max-w-6xl space-y-6">
    <div className="flex flex-wrap items-start justify-between gap-4">
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold">{m.title}</h1>
        <p className="text-sm text-muted-foreground">{m.subtitle}</p>
      </div>
      {checks.length > 0 && <Link className={buttonVariants()} to="/schemas">{m.add}</Link>}
    </div>
    {schemas.isError && <p role="alert">{errorMessage(schemas.error)}</p>}
    {schemas.data?.length === 0 && <div className="space-y-4 rounded-lg border bg-card p-6">
      <p>{m.none}</p>
      <Link className={buttonVariants()} to="/schemas">{m.addFirst}</Link>
    </div>}
    {options.fields.length > 0 && checks.map(schema => <Check key={schema.id} schema={schema} options={options}
      startNow={schema.id === changed} />)}
  </div>
}
