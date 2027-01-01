import { useQuery, useQueryClient } from '@tanstack/react-query'
import * as React from 'react'

import { analyticsApi } from '@/api/client'
import { errorMessage } from '@/i18n/errors'

import { SAVED_KEY, sorted } from './model'

/** Everything kept in Analyses, and one action at a time on it. */
export function useSaved() {
  const cache = useQueryClient()
  const listing = useQuery({ queryKey: SAVED_KEY, queryFn: analyticsApi.saved })
  const [busy, setBusy] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)

  async function run<T>(action: () => Promise<T>): Promise<T | undefined> {
    setBusy(true); setError(null)
    try {
      const result = await action()
      await cache.invalidateQueries({ queryKey: SAVED_KEY })
      return result
    } catch (cause) { setError(errorMessage(cause)); return undefined }
    finally { setBusy(false) }
  }

  return { ...sorted(listing.data), listing, busy, error, setError, run }
}
