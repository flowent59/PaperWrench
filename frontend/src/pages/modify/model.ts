/** From "what do you want to do?" to the operations the server applies. */

import type {
  CustomFieldDefinition, DatasetQuery, FieldCapability, FieldRef, FillState, TemplateDateFormat,
  TransformationOperation,
} from '@/api/types'
import { canBeFilled, choiceOf, withChoice } from '@/components/document-picker/model'
import { refKey, valueLabel, type FieldOptions } from '@/components/scans/fields'
import { keyLabel } from '@/components/scans/values'
import { fillIn, formatNumber } from '@/i18n/format'
import { messages } from '@/i18n/messages'
import { emptyFilterSet } from '@/pages/explorer/filter-builder/model'
import { copyType, fieldRef, fillStates, isDateSource } from '@/pages/transformations/model'

export const ACTIONS = [
  'rename', 'type', 'correspondent', 'add_tag', 'remove_tag', 'fill', 'clear', 'replace', 'sheet',
] as const
export type Action = (typeof ACTIONS)[number]
export const FILL_WAYS = ['read', 'same', 'copy', 'ai'] as const
export type FillWay = (typeof FILL_WAYS)[number]

/** One piece of a title: a field, or words typed as they are. */
export interface Block { key: string; format?: TemplateDateFormat; text?: string }

export interface ActionDraft {
  action: Action | null
  blocks: Block[]
  separator: string
  reference: number | null
  tags: number[]
  fieldKey: string
  way: FillWay | null
  value: string
  source: string
  find: string
  replacement: string
}

export function emptyDraft(action: Action | null = null): ActionDraft {
  return { action, blocks: [], separator: ' - ', reference: null, tags: [], fieldKey: '', way: null,
    value: '', source: '', find: '', replacement: '' }
}

const EDITABLE = ['string', 'longtext', 'monetary', 'select', 'date', 'boolean', 'integer']
const CLEARABLE = ['core:correspondent', 'core:document_type', 'core:storage_path', 'core:archive_serial_number']

export const editableFields = (fields: CustomFieldDefinition[]) =>
  fields.filter(field => EDITABLE.includes(field.data_type))

/** Fields that can be empty, hence filled or emptied. */
export function emptiableKeys(fields: CustomFieldDefinition[]): string[] {
  return [...editableFields(fields).map(field => `custom_field:${field.id}`), ...CLEARABLE]
}

export function textKeys(fields: CustomFieldDefinition[]): string[] {
  return ['core:title', ...fields.filter(field => ['string', 'longtext'].includes(field.data_type))
    .map(field => `custom_field:${field.id}`)]
}

export function copySources(key: string, fields: CustomFieldDefinition[]): string[] {
  const all = ['core:title', 'core:created', 'core:archive_serial_number',
    ...editableFields(fields).map(field => `custom_field:${field.id}`)]
  return all.filter(item => item !== key && copyType(item, fields) === copyType(key, fields))
}

/** What a title can be made of. The creation date is offered in its three usual lengths. */
export function blockChoices(fields: CustomFieldDefinition[]): Block[] {
  return [
    { key: 'core:created', format: 'YYYY-MM' }, { key: 'core:created', format: 'YYYY-MM-DD' },
    { key: 'core:created', format: 'YYYY' },
    { key: 'core:document_type' }, { key: 'core:correspondent' }, { key: 'core:title' },
    ...editableFields(fields).filter(field => !['longtext', 'boolean'].includes(field.data_type)).map(field =>
      ({ key: `custom_field:${field.id}`, ...(field.data_type === 'date' ? { format: 'YYYY-MM-DD' as const } : {}) })),
    { key: 'core:archive_serial_number' },
  ]
}

export const PRESETS: Block[][] = [
  [{ key: 'core:created', format: 'YYYY-MM' }, { key: 'core:document_type' }, { key: 'core:correspondent' }],
  [{ key: 'core:correspondent' }, { key: 'core:document_type' }, { key: 'core:created', format: 'YYYY-MM-DD' }],
  [{ key: 'core:created', format: 'YYYY-MM-DD' }, { key: 'core:correspondent' }],
]

export const sameBlock = (a: Block, b: Block) =>
  a.key === b.key && a.format === b.format && a.text === b.text
export const sameBlocks = (a: Block[], b: Block[]) =>
  a.length === b.length && a.every((block, index) => sameBlock(block, b[index] as Block))

export function blockLabel(block: Block, fields: CustomFieldDefinition[]): string {
  const m = messages.modify
  if (block.key === 'text') return `« ${block.text ?? ''} »`
  if (block.key === 'core:created') return m.dateBlock(block.format ?? 'YYYY-MM-DD', 'Date')
  if (block.key === 'core:title') return m.currentTitle
  return keyLabel(block.key, fields)
}

export function fillValue(key: string, value: string, fields: CustomFieldDefinition[]): unknown {
  if (key.startsWith('core:')) return /^\d+$/u.test(value) ? Number(value) : null
  const type = fields.find(field => `custom_field:${field.id}` === key)?.data_type
  if (type === 'boolean') return value === '' ? null : value === 'true'
  if (type === 'integer') return /^-?\d+$/u.test(value) ? Number(value) : null
  if (type === 'monetary') {
    const amount = value.replace(/\s/gu, '').replace(',', '.')
    const match = /^([A-Za-z]{3})?(-?\d+(?:\.\d{1,2})?)$/u.exec(amount)
    if (!match) return null
    const [whole, cents = ''] = (match[2] as string).split('.')
    return `${match[1]?.toUpperCase() ?? ''}${whole}.${cents.padEnd(2, '0')}`
  }
  return value.trim() === '' ? null : value
}

/** The operations for this answer, or `null` while something is missing. */
export function operationsFor(draft: ActionDraft, fields: CustomFieldDefinition[]): TransformationOperation[] | null {
  const core = (name: string): FieldRef => ({ source: 'core', name })
  try {
    switch (draft.action) {
      case 'rename': {
        const blocks = draft.blocks.filter(block => block.key !== 'text' || block.text?.trim())
        if (!blocks.some(block => block.key !== 'text')) return null
        const bindings: Record<string, FieldRef> = {}
        const options: Record<string, { date_format: TemplateDateFormat }> = {}
        const parts = blocks.map((block, index) => {
          if (block.key === 'text') return (block.text ?? '').trim().replace(/[{}]/gu, '')
          const name = `p${index + 1}`
          bindings[name] = fieldRef(block.key, fields)
          if (block.format && block.format !== 'YYYY-MM-DD') options[name] = { date_format: block.format }
          return `{${name}}`
        })
        return [{ operation: 'template', field: core('title'), template: parts.join(draft.separator), bindings,
          ...(Object.keys(options).length ? { options } : {}) }]
      }
      case 'type': case 'correspondent':
        return draft.reference === null ? null
          : [{ operation: 'set', field: core(draft.action === 'type' ? 'document_type' : 'correspondent'), value: draft.reference }]
      case 'add_tag': return draft.tags.length === 0 ? null
        : [{ operation: 'tags_delta', field: core('tags'), add: draft.tags, remove: [] }]
      case 'remove_tag': return draft.tags.length === 0 ? null
        : [{ operation: 'tags_delta', field: core('tags'), add: [], remove: draft.tags }]
      case 'replace': return draft.find === '' ? null
        : [{ operation: 'replace', field: fieldRef(draft.fieldKey || 'core:title', fields),
          find: draft.find, replacement: draft.replacement }]
      case 'clear': {
        if (!draft.fieldKey) return null
        const field = fieldRef(draft.fieldKey, fields)
        return [{ operation: 'clear', field, ...(field.source === 'custom_field' ? { state: 'absent' as const } : {}) }]
      }
      case 'fill': {
        if (!draft.fieldKey) return null
        const field = fieldRef(draft.fieldKey, fields)
        const when: FillState[] = fillStates(draft.fieldKey, fields)
        if (draft.way === 'copy') {
          return draft.source ? [{ operation: 'copy', field, source_field: fieldRef(draft.source, fields), when }] : null
        }
        const value = draft.way === 'same' ? fillValue(draft.fieldKey, draft.value, fields) : null
        return value === null ? null : [{ operation: 'fill', field, value, when }]
      }
      default: return null
    }
  } catch { return null }
}

/** Reopen saved operations in the simple form. `null` when they say more than it can show. */
export function draftFrom(
  operations: TransformationOperation[], fields: CustomFieldDefinition[],
): ActionDraft | null {
  const [operation] = operations
  if (!operation || operations.length !== 1) return null
  const fieldKey = refKey(operation.field)
  const draft = ((): ActionDraft | null => {
    switch (operation.operation) {
      case 'set':
        if (fieldKey !== 'core:document_type' && fieldKey !== 'core:correspondent') return null
        return { ...emptyDraft(fieldKey === 'core:document_type' ? 'type' : 'correspondent'), reference: Number(operation.value) }
      case 'tags_delta':
        if (operation.add.length > 0 && operation.remove.length > 0) return null
        return { ...emptyDraft(operation.add.length > 0 ? 'add_tag' : 'remove_tag'),
          tags: operation.add.length > 0 ? operation.add : operation.remove }
      case 'replace': return { ...emptyDraft('replace'), fieldKey, find: operation.find, replacement: operation.replacement }
      case 'clear': return { ...emptyDraft('clear'), fieldKey }
      case 'fill': {
        const value = operation.value
        return { ...emptyDraft('fill'), fieldKey, way: 'same', value: String(value) }
      }
      case 'copy': return { ...emptyDraft('fill'), fieldKey, way: 'copy', source: refKey(operation.source_field) }
      case 'template': {
        const separator = [' - ', ' ', '_', '-', ', '].find(item => operation.template.includes(item)) ?? ' - '
        const blocks = operation.template.split(separator).map((part): Block => {
          const name = /^\{([^{}]+)\}$/u.exec(part)?.[1]
          const source = name === undefined ? undefined : operation.bindings[name]
          if (!name || !source) return { key: 'text', text: part }
          const key = refKey(source)
          const format = operation.options?.[name]?.date_format ?? (isDateSource(key, fields) ? 'YYYY-MM-DD' : undefined)
          return { key, ...(format ? { format } : {}) }
        })
        return { ...emptyDraft('rename'), separator, blocks }
      }
      default: return null
    }
  })()
  // Only trust a reading that writes back the very same operation.
  return draft && canonical(operationsFor(draft, fields)) === canonical(operations) ? draft : null
}

function canonical(operations: TransformationOperation[] | null): string {
  if (operations === null) return ''
  return JSON.stringify(operations.map(operation => {
    if (operation.operation !== 'template') return operation
    const names = Object.keys(operation.bindings)
    let template = operation.template
    names.forEach((name, index) => { template = template.replaceAll(`{${name}}`, `{${index}}`) })
    return { template, bindings: names.map(name => refKey(operation.bindings[name] as FieldRef)),
      options: names.map(name => operation.options?.[name] ?? null) }
  }), (key: string, value: unknown) => key === 'display_name' ? undefined
    : value !== null && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))) : value)
}

/** What one operation does, as a short sentence. */
export function describeOperation(
  operation: TransformationOperation, options: FieldOptions, fields: CustomFieldDefinition[],
): string {
  const m = messages.modify.describe
  const key = refKey(operation.field)
  const field = keyLabel(key, fields)
  const tags = (ids: number[]) => ids.map(id =>
    options.references.tag?.find(tag => tag.id === id)?.name ?? `#${id}`).join(', ')
  switch (operation.operation) {
    case 'template': {
      let text = operation.template
      for (const [name, source] of Object.entries(operation.bindings)) {
        text = text.replaceAll(`{${name}}`, blockLabel({ key: refKey(source),
          ...(refKey(source) === 'core:created' ? { format: operation.options?.[name]?.date_format ?? 'YYYY-MM-DD' } : {}) }, fields))
      }
      return fillIn(key === 'core:title' ? m.rename : m.build, { field, value: text })
    }
    case 'set': return fillIn(m.set, { field, value: valueLabel(operation.field, operation.value, options) })
    case 'fill': return fillIn(m.fill, { field, value: valueLabel(operation.field, operation.value, options) })
    case 'copy': return fillIn(operation.when?.length ? m.copyEmpty : m.copy,
      { field, value: keyLabel(refKey(operation.source_field), fields) })
    case 'clear': return fillIn(m.clear, { field })
    case 'replace': return fillIn(m.replace, { field, find: operation.find, value: operation.replacement })
    case 'normalize': return fillIn(m.normalize, { field })
    case 'extract': return fillIn(m.extract, { field })
    case 'tags_delta': return [operation.add.length ? fillIn(m.addTags, { value: tags(operation.add) }) : '',
      operation.remove.length ? fillIn(m.removeTags, { value: tags(operation.remove) }) : ''].filter(Boolean).join(', ')
  }
}

export function describeOperations(
  operations: TransformationOperation[], options: FieldOptions, fields: CustomFieldDefinition[],
): string {
  const text = operations.slice(0, 3).map(operation => describeOperation(operation, options, fields)).join(', ')
  return operations.length > 3 ? `${text}, + ${formatNumber(operations.length - 3)}` : text
}

/** Fields that must have a value for the operations to work. */
function neededKeys(operations: TransformationOperation[]): string[] {
  return operations.flatMap(operation => {
    if (operation.operation === 'template') {
      return Object.entries(operation.bindings)
        .filter(([name]) => operation.options?.[name]?.fallback === undefined).map(([, source]) => refKey(source))
    }
    if (operation.operation === 'copy') return [refKey(operation.source_field)]
    return operation.operation === 'replace' ? [refKey(operation.field)] : []
  })
}

/**
 * Only take documents that have what the operations need. An unattended run
 * never leaves a document aside, so an incomplete one would stop it.
 */
export function onlyComplete(
  query: DatasetQuery, operations: TransformationOperation[], fields: FieldCapability[],
): DatasetQuery {
  let filters = query.filters ?? emptyFilterSet()
  for (const key of neededKeys(operations)) {
    const field = fields.find(item => item.key === key)
    if (field && canBeFilled(field) && choiceOf(filters, field) === null
      && !filters.root.children.some(node => node.kind === 'condition' && refKey(node.field) === key)) {
      filters = withChoice(filters, field, { kind: 'filled' })
    }
  }
  return { ...query, filters }
}

