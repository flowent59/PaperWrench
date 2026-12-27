/** Names for what the server stores as field keys and identifiers. */

import type { TransformationValue } from '@/api/types'
import { messages } from '@/i18n/messages'
import { valueText } from '@/pages/transformations/value'

import type { FieldOptions } from './fields'

const CORE_LABELS = {
  'core:title': () => messages.explorer.columnTitle,
  'core:created': () => messages.explorer.columnCreated,
  'core:correspondent': () => messages.explorer.columnCorrespondent,
  'core:document_type': () => messages.explorer.columnDocumentType,
  'core:storage_path': () => messages.inspector.storagePath,
  'core:tags': () => messages.explorer.columnTags,
  'core:archive_serial_number': () => messages.explorer.columnArchiveSerialNumber,
} as const
type CoreKey = keyof typeof CORE_LABELS

/** The core fields PaperWrench can write. */
export const EDITABLE_CORE_KEYS = Object.keys(CORE_LABELS) as CoreKey[]

const REFERENCES: Record<string, string> = {
  'core:tags': 'tag', 'core:correspondent': 'correspondent',
  'core:document_type': 'document_type', 'core:storage_path': 'storage_path',
}

export function keyLabel(key: string, customFields: { id: number; name: string }[]): string {
  if (key in CORE_LABELS) return CORE_LABELS[key as CoreKey]()
  if (!key.startsWith('custom_field:')) return key
  const id = Number(key.slice('custom_field:'.length))
  return customFields.find(field => field.id === id)?.name ?? `${messages.inspector.unknown} #${id}`
}

/** An item deleted since the value was stored keeps its number. */
export function storedValueText(
  key: string, value: TransformationValue | null, references: FieldOptions['references'],
): string {
  const kind = REFERENCES[key]
  if (kind === undefined || value?.kind !== 'present' || value.raw == null) return valueText(value)
  const names = (Array.isArray(value.raw) ? value.raw : [value.raw]).map((id: unknown) =>
    references[kind]?.find(item => item.id === id)?.name ?? `#${String(id)}`)
  return names.join(', ') || messages.inspector.none
}
