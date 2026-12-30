/** Fields and reference names shared by the quality, duplicate and expectation screens. */

import {
  useCorrespondents, useDocumentTypes, useFilterCapabilities, useStoragePaths, useTags,
} from '@/api/queries'
import type { FieldCapability, FieldRef, GroupingCapabilities } from '@/api/types'
import { localizeFilterCapabilities } from '@/i18n/filter-capabilities'
import { messages } from '@/i18n/messages'
import type { ReferenceOption } from '@/pages/explorer/filter-builder/value-input'

export interface FieldOptions {
  fields: FieldCapability[]
  grouping: GroupingCapabilities | undefined
  references: Record<string, ReferenceOption[]>
  error: unknown
}

export function useFieldOptions(): FieldOptions {
  const capabilities = useFilterCapabilities()
  const tags = useTags()
  const correspondents = useCorrespondents()
  const documentTypes = useDocumentTypes()
  const storagePaths = useStoragePaths()
  const localized = localizeFilterCapabilities(capabilities.data)
  return {
    fields: localized?.fields ?? [],
    grouping: localized?.grouping,
    references: {
      tag: tags.data ?? [], correspondent: correspondents.data ?? [],
      document_type: documentTypes.data ?? [], storage_path: storagePaths.data ?? [],
    },
    error: capabilities.error,
  }
}

export function refKey(ref: FieldRef): string {
  return ref.source === 'core' ? `core:${ref.name}` : `custom_field:${ref.field_id}`
}

export function refFor(field: FieldCapability): FieldRef {
  return field.source === 'core'
    ? { source: 'core', name: field.key.slice(5) }
    : { source: 'custom_field', field_id: field.custom_field_id as number, display_name: field.label }
}

export function fieldFor(ref: FieldRef, fields: FieldCapability[]): FieldCapability | undefined {
  const key = refKey(ref)
  return fields.find(field => field.key === key)
}

export function fieldLabel(ref: FieldRef, fields: FieldCapability[]): string {
  return fieldFor(ref, fields)?.label
    ?? (ref.source === 'core' ? ref.name : ref.display_name || messages.quality.customField(ref.field_id))
}

/** What a user calls this value: option and reference identifiers become names. */
export function valueLabel(ref: FieldRef, value: unknown, options: FieldOptions): string {
  const field = fieldFor(ref, options.fields)
  if (field?.field_type === 'select') {
    return field.select_options.find(option => option.id === value)?.label ?? String(value)
  }
  if (field?.field_type === 'reference' || field?.field_type === 'tag_set') {
    return options.references[field.reference_kind ?? '']?.find(option => option.id === value)?.name
      ?? `#${String(value)}`
  }
  if (typeof value === 'boolean') {
    return value ? messages.filters.booleanTrue : messages.filters.booleanFalse
  }
  return String(value)
}
