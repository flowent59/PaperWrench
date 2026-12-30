/** The answers to "what do you want to do?" and to the question that follows. */

import { useQuery } from '@tanstack/react-query'
import { X } from 'lucide-react'
import * as React from 'react'
import { Link } from 'react-router'

import { suggestionsApi } from '@/api/client'
import type { CustomFieldDefinition, DocumentListItem, ExtractOperation } from '@/api/types'
import type { FieldOptions } from '@/components/scans/fields'
import { inputClass } from '@/components/scans/styles'
import { keyLabel } from '@/components/scans/values'
import { Button } from '@/components/ui/button'
import { Choice } from '@/components/ui/choice'
import { fillIn } from '@/i18n/format'
import { messages } from '@/i18n/messages'
import { conversionKind } from '@/pages/extraction/model'
import { STATUS_KEY } from '@/pages/suggestions/model'

import {
  ACTIONS, blockChoices, blockLabel, copySources, emptiableKeys, emptyDraft, PRESETS, sameBlock, sameBlocks,
  textKeys, type Action, type ActionDraft, type FillWay,
} from './model'
import { ReadValue } from './read'

const GRID = 'grid gap-2 sm:grid-cols-2 lg:grid-cols-3'
const LONG_LIST = 12

export function ActionChoice({ value, onChange, actions = ACTIONS }: {
  value: Action | null; onChange: (draft: ActionDraft) => void; actions?: readonly Action[]
}) {
  const m = messages.modify
  return <div className={GRID}>{actions.map(action => <Choice key={action} active={value === action}
    onClick={() => { if (value !== action) onChange(emptyDraft(action)) }}>{m.actions[action]}</Choice>)}</div>
}

export function questionFor(draft: ActionDraft): string {
  return draft.action ? messages.modify.questions[draft.action] : messages.modify.chooseAction
}

function Search({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return <input type="search" className={`${inputClass} w-full`} aria-label={messages.picker.find}
    placeholder={messages.picker.find} value={value} onChange={event => onChange(event.target.value)} />
}

export function References({ items, selected, onPick }: {
  items: { id: number; name: string }[]; selected: number[]; onPick: (id: number) => void
}) {
  const [search, setSearch] = React.useState('')
  const wanted = search.trim().toLocaleLowerCase()
  const shown = items.filter(item => item.name.toLocaleLowerCase().includes(wanted) || selected.includes(item.id))
  return <div className="space-y-3">
    {items.length > LONG_LIST && <Search value={search} onChange={setSearch} />}
    {items.length === 0 && <p className="text-sm">{messages.picker.noValue}</p>}
    <div className="max-h-80 overflow-y-auto p-1"><div className={GRID}>{shown.map(item =>
      <Choice key={item.id} active={selected.includes(item.id)} onClick={() => onPick(item.id)}>{item.name}</Choice>)}</div></div>
  </div>
}

function FieldChoice({ keys, value, fields, onChange }: {
  keys: string[]; value: string; fields: CustomFieldDefinition[]; onChange: (key: string) => void
}) {
  return <div className={GRID}>{keys.map(key => <Choice key={key} active={value === key}
    onClick={() => onChange(key)}>{keyLabel(key, fields)}</Choice>)}</div>
}

function exampleName(draft: ActionDraft['blocks'], separator: string, fields: CustomFieldDefinition[]): string {
  const m = messages.modify.sample
  const now = new Date()
  const part = (value: number) => String(value).padStart(2, '0')
  const day = { YYYY: String(now.getFullYear()), MM: part(now.getMonth() + 1), DD: part(now.getDate()) }
  return draft.map(block => {
    if (block.key === 'text') return block.text ?? ''
    if (block.format) return block.format.replace('YYYY', day.YYYY).replace('MM', day.MM).replace('DD', day.DD)
    if (block.key === 'core:document_type') return m.type
    if (block.key === 'core:correspondent') return m.correspondent
    return blockLabel(block, fields)
  }).join(separator)
}

function Rename({ draft, fields, update }: {
  draft: ActionDraft; fields: CustomFieldDefinition[]; update: (patch: Partial<ActionDraft>) => void
}) {
  const m = messages.modify
  const [text, setText] = React.useState('')
  const left = blockChoices(fields).filter(choice => !draft.blocks.some(block => sameBlock(block, choice)))
  return <div className="space-y-4">
    <p className="text-sm text-muted-foreground">{m.renameHelp}</p>
    <div className="grid gap-2">{PRESETS.map((preset, index) => <Choice key={index}
      active={sameBlocks(preset, draft.blocks)} onClick={() => update({ blocks: preset })}>
      {exampleName(preset, draft.separator, fields)}</Choice>)}</div>
    {draft.blocks.length > 0 && <ul aria-label={m.chosenBlocks} className="flex flex-wrap gap-2">
      {draft.blocks.map((block, index) => <li key={`${block.key}${block.format ?? ''}${index}`}
        className="inline-flex items-center rounded-lg border border-primary bg-primary/10 pl-3 text-sm font-semibold">
        {blockLabel(block, fields)}
        <button type="button" className="flex min-h-10 min-w-9 items-center justify-center rounded-lg focus-ring"
          aria-label={fillIn(m.removeBlock, { name: blockLabel(block, fields) })}
          onClick={() => update({ blocks: draft.blocks.filter((_, position) => position !== index) })}>
          <X className="h-4 w-4" aria-hidden="true" /></button></li>)}</ul>}
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-sm text-muted-foreground">{m.addBlock}</span>
      {left.map(block => <Button key={`${block.key}${block.format ?? ''}`} type="button" size="sm" variant="outline"
        onClick={() => update({ blocks: [...draft.blocks, block] })}>{blockLabel(block, fields)}</Button>)}
    </div>
    <div className="flex flex-wrap items-end gap-4 text-sm">
      <div className="flex items-end gap-2"><label className="space-y-1"><span className="block">{m.ownText}</span>
        <input className={inputClass} value={text} maxLength={60}
          onChange={event => setText(event.target.value.replace(/[{}]/gu, ''))} /></label>
      <Button type="button" variant="outline" disabled={!text.trim()} onClick={() => {
        update({ blocks: [...draft.blocks, { key: 'text', text: text.trim() }] }); setText('')
      }}>{m.add}</Button></div>
      <label className="space-y-1"><span className="block">{m.separator}</span>
        <select className={inputClass} value={draft.separator} onChange={event => update({ separator: event.target.value })}>
          {([' - ', ' ', '_', '-', ', '] as const).map(item => <option key={item} value={item}>
            {['A', 'B'].join(item)}</option>)}</select></label>
    </div>
  </div>
}

export function ValueField({ fieldKey, value, fields, options, onChange }: {
  fieldKey: string; value: string; fields: CustomFieldDefinition[]; options: FieldOptions
  onChange: (value: string) => void
}) {
  const m = messages.modify
  const definition = fields.find(field => `custom_field:${field.id}` === fieldKey)
  const references = { 'core:document_type': 'document_type', 'core:correspondent': 'correspondent',
    'core:storage_path': 'storage_path' }[fieldKey]
  if (references) {
    return <References items={options.references[references] ?? []} selected={value ? [Number(value)] : []}
      onPick={id => onChange(String(id))} />
  }
  if (definition?.data_type === 'boolean') {
    return <div className={GRID}>{['true', 'false'].map(item => <Choice key={item} active={value === item}
      onClick={() => onChange(item)}>{item === 'true' ? messages.picker.yes : messages.picker.no}</Choice>)}</div>
  }
  if (definition?.data_type === 'select') {
    const field = options.fields.find(item => item.key === fieldKey)
    return <div className={GRID}>{field?.select_options.map(item => <Choice key={item.id} active={value === item.id}
      onClick={() => onChange(item.id)}>{item.label}</Choice>)}</div>
  }
  const date = definition?.data_type === 'date'
  return <label className="block space-y-1 text-sm"><span className="block">{m.valueLabel}</span>
    <input type={date ? 'date' : 'text'} className={`${inputClass} w-full max-w-md`} value={value}
      inputMode={['monetary', 'integer'].includes(definition?.data_type ?? '') || fieldKey === 'core:archive_serial_number' ? 'decimal' : undefined}
      placeholder={definition?.data_type === 'monetary' ? m.amountExample : undefined}
      onChange={event => onChange(event.target.value)} /></label>
}

function Fill({ draft, fields, options, update, documents, extract, onExtract, aiState }: FormProps & {
  update: (patch: Partial<ActionDraft>) => void
}) {
  const m = messages.modify
  const status = useQuery({ queryKey: STATUS_KEY, queryFn: suggestionsApi.status, enabled: aiState !== undefined, retry: false })
  const sources = draft.fieldKey ? copySources(draft.fieldKey, fields) : []
  const ways: FillWay[] = [
    ...(conversionKind(draft.fieldKey, fields) ? ['read' as const] : []), 'same',
    ...(sources.length > 0 ? ['copy' as const] : []),
    ...(status.data?.enabled && draft.fieldKey.startsWith('custom_field:') ? ['ai' as const] : []),
  ]
  return <div className="space-y-5">
    <FieldChoice keys={emptiableKeys(fields)} value={draft.fieldKey} fields={fields} onChange={fieldKey => {
      onExtract(null); update({ fieldKey, way: null, value: '', source: '' })
    }} />
    {draft.fieldKey && <div className="space-y-3">
      <h3 className="font-semibold">{m.whereFrom}</h3>
      <div className="grid gap-2 sm:grid-cols-2">{ways.map(way => <Choice key={way} active={draft.way === way}
        onClick={() => { onExtract(null); update({ way, value: '', source: '' }) }}>{m.ways[way]}</Choice>)}</div>
      {draft.way === 'same' && <ValueField key={draft.fieldKey} fieldKey={draft.fieldKey} value={draft.value}
        fields={fields} options={options} onChange={value => update({ value })} />}
      {draft.way === 'copy' && <FieldChoice keys={sources} value={draft.source} fields={fields}
        onChange={source => update({ source })} />}
      {draft.way === 'read' && <ReadValue key={draft.fieldKey} fieldKey={draft.fieldKey} fields={fields}
        documents={documents} chosen={extract} onChange={onExtract} />}
      {draft.way === 'ai' && <p className="text-sm">{m.aiHelp}{' '}
        <Link className="text-primary underline" to="/suggestions" state={aiState}>{m.aiOpen}</Link></p>}
      <p className="text-sm text-muted-foreground">{m.keepsFilled}</p>
    </div>}
  </div>
}

export interface FormProps {
  draft: ActionDraft
  onChange: (draft: ActionDraft) => void
  fields: CustomFieldDefinition[]
  options: FieldOptions
  /** Examples to point at a value in. */
  documents: DocumentListItem[]
  extract: ExtractOperation | null
  onExtract: (operation: ExtractOperation | null) => void
  /** What the AI page opens on. Left out where it cannot be used. */
  aiState?: unknown
}

/** The question that depends on the action. The spreadsheet has its own panel. */
export function ActionForm(props: FormProps) {
  const m = messages.modify
  const { draft, onChange, fields, options } = props
  const update = (patch: Partial<ActionDraft>) => onChange({ ...draft, ...patch })
  switch (draft.action) {
    case 'rename': return <Rename draft={draft} fields={fields} update={update} />
    case 'type': case 'correspondent':
      return <References items={options.references[draft.action === 'type' ? 'document_type' : 'correspondent'] ?? []}
        selected={draft.reference === null ? [] : [draft.reference]} onPick={reference => update({ reference })} />
    case 'add_tag': case 'remove_tag':
      return <References items={options.references.tag ?? []} selected={draft.tags} onPick={id => update({
        tags: draft.tags.includes(id) ? draft.tags.filter(tag => tag !== id) : [...draft.tags, id] })} />
    case 'clear': return <FieldChoice keys={emptiableKeys(fields)} value={draft.fieldKey} fields={fields}
      onChange={fieldKey => update({ fieldKey })} />
    case 'replace': {
      const keys = textKeys(fields)
      return <div className="space-y-4">
        {keys.length > 1 && <label className="block space-y-1 text-sm"><span className="block">{m.replaceIn}</span>
          <select className={inputClass} value={draft.fieldKey || 'core:title'}
            onChange={event => update({ fieldKey: event.target.value })}>
            {keys.map(key => <option key={key} value={key}>{keyLabel(key, fields)}</option>)}</select></label>}
        <div className="grid gap-3 text-sm sm:grid-cols-2">
          <label className="space-y-1"><span className="block">{m.find}</span><input className={`${inputClass} w-full`}
            value={draft.find} onChange={event => update({ find: event.target.value })} /></label>
          <label className="space-y-1"><span className="block">{m.replaceWith}</span><input className={`${inputClass} w-full`}
            value={draft.replacement} onChange={event => update({ replacement: event.target.value })} /></label>
        </div>
        <p className="text-sm text-muted-foreground">{m.caseHelp}</p>
      </div>
    }
    case 'fill': return <Fill {...props} update={update} />
    default: return null
  }
}
