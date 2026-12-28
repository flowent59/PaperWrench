import type { DocumentSuggestions, SuggestionCandidate } from '@/api/types'

export const STATUS_KEY = ['suggestions-status']

export type Outcome = { candidate: SuggestionCandidate }
  & ({ answer: DocumentSuggestions } | { error: string })

/** Identifies one ticked value. */
export function valueKey(documentId: number, fieldId: number): string {
  return `${documentId}:${fieldId}`
}
