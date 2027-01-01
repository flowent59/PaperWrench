/** Names for what the server stores as field keys and identifiers. */

import type { TransformationValue } from '@/api/types'
import { messages } from '@/i18n/messages'
import { valueText } from '@/pages/transformations/value'

import type { FieldOptions } from './fields'

/** The core fields PaperWrench can write. */
export const EDITABLE_CORE_KEYS = [
  'core:title', 'core:created', 'core:correspondent', 'core:document_type', 'core:storage_path',
  'core:tags', 'core:archive_serial_number',
] as const

const REFERENCES: Record<string, string> = {
  'core:tags': 'tag', 'core:correspondent': 'correspondent',
  'core:document_type': 'document_type', 'core:storage_path': 'storage_path',
}

export function keyLabel(key: string, customFields: { id: number; name: string }[]): string {
  if (!key.startsWith('custom_field:')) return messages.filters.coreField(key, key)
  const id = Number(key.slice('custom_field:'.length))
  return customFields.find(field => field.id === id)?.name ?? `${messages.inspector.unknown} #${id}`
}

/** An item deleted since the value was stored keeps its number. */
export function storedValueText(
  key: string, value: TransformationValue | null, references: FieldOptions['references'],
): string {
  if (typeof value?.raw === 'boolean' && key === 'core:in_trash') return value.raw ? messages.picker.yes : messages.picker.no
  const kind = REFERENCES[key]
  if (kind === undefined || value?.kind !== 'present' || value.raw == null) return valueText(value)
  const names = (Array.isArray(value.raw) ? value.raw : [value.raw]).map((id: unknown) =>
    references[kind]?.find(item => item.id === id)?.name ?? `#${String(id)}`)
  return names.join(', ') || messages.inspector.none
}
