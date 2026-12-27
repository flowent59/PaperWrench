/**
 * Drives one whole-scope check from the browser.
 *
 * The server reads a few seconds of pages per call and stores its progress, so
 * leaving the page only pauses the check.
 */

import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'

import { scansApi } from '@/api/client'
import type { Scan, ScanKind } from '@/api/types'

const WAIT_MS = 1000

export type CreateScan = () => Promise<Scan>

/** Mount a new component for each target: errors belong to one of them. */
export interface ScanControl {
  scan: Scan | null
  loaded: boolean
  /** This page is currently driving the check. */
  driving: boolean
  starting: boolean
  error: unknown
  start: (create: CreateScan) => Promise<void>
  resume: () => void
  pause: () => void
}

export function useScan(kind: ScanKind, targetId: number | null): ScanControl {
  const queryClient = useQueryClient()
  const latest = useQuery({
    queryKey: ['scan', kind, targetId],
    queryFn: () => scansApi.latest(kind, targetId as number),
    enabled: targetId !== null,
    refetchOnWindowFocus: false,
  })
  const [driven, setDriven] = useState<string | null>(null)
  const [starting, setStarting] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const scan = latest.data ?? null
  const scanId = scan?.id ?? null
  const driving = scan?.status === 'running' && driven === scan.id

  useEffect(() => {
    if (!driving || scanId === null) return
    let stopped = false
    async function drive(id: string) {
      let evaluated = -1
      while (!stopped) {
        try {
          const next = await scansApi.advance(id)
          queryClient.setQueryData(['scan', kind, targetId], next)
          if (next.status !== 'running') return
          // Another tab is reading the same page: let it finish.
          if (next.evaluated === evaluated) await new Promise(done => setTimeout(done, WAIT_MS))
          evaluated = next.evaluated
        } catch (cause) {
          if (!stopped) { setError(cause); setDriven(null) }
          return
        }
      }
    }
    void drive(scanId)
    return () => { stopped = true }
  }, [driving, scanId, kind, targetId, queryClient])

  async function start(create: CreateScan) {
    setStarting(true)
    setError(null)
    try {
      const created = await create()
      queryClient.setQueryData(['scan', kind, targetId], created)
      setDriven(created.id)
    } catch (cause) {
      setError(cause)
    } finally {
      setStarting(false)
    }
  }

  return {
    scan, driving, starting, start, loaded: latest.isSuccess,
    error: error ?? latest.error,
    resume: () => { setError(null); setDriven(scanId) },
    pause: () => setDriven(null),
  }
}
