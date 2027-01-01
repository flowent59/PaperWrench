import type { DatasetQuery, FieldCapability, FilingView } from '@/api/types'
import { withChoice } from '@/components/document-picker/model'
import { emptyFilterSet } from '@/pages/explorer/filter-builder/model'

export const FILING_KEY = ['filing']
export const FILING_DOCUMENTS_KEY = ['filing-documents']
export const FILING_MISSING_KEY = ['filing-missing']

/** Every type of field that can be written, except yes or no: a text rarely states one. */
export const FILLABLE = ['string', 'longtext', 'monetary', 'select', 'date', 'integer']
export const MAX_FIELDS = 10

export const isOpen = (filing: FilingView | null | undefined): filing is FilingView => filing != null
  && filing.waiting + filing.proposed + filing.unsure + filing.failed > 0

/** The documents most likely to need filing: those without a type. */
export function withoutType(fields: FieldCapability[]): DatasetQuery {
  const type = fields.find(field => field.key === 'core:document_type')
  return type?.unfilled?.expression ? { filters: withChoice(emptyFilterSet(), type, { kind: 'unfilled' }) } : {}
}
