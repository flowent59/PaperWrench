import type { FieldCapability, FieldRef } from '@/api/types'
import { messages } from '@/i18n/messages'

import { fieldFor, refFor, refKey } from './fields'
import { inputClass } from './styles'

/** Choose one field. A field that no longer exists stays visible instead of being replaced. */
export function FieldSelect({ value, onChange, fields, empty, ...props }: {
  value: FieldRef | null
  onChange: (value: FieldRef | null) => void
  fields: FieldCapability[]
  /** Label of the "no field" choice. */
  empty?: string
  'aria-label'?: string
}) {
  const missing = value !== null && !fieldFor(value, fields)
  return <select {...props} className={inputClass} value={value ? refKey(value) : ''}
    onChange={event => {
      const field = fields.find(item => item.key === event.target.value)
      onChange(field ? refFor(field) : null)
    }}>
    {empty !== undefined && <option value="">{empty}</option>}
    {missing && <option value={refKey(value)}>{messages.schemas.unavailable} {refKey(value)}</option>}
    {fields.map(field => <option key={field.key} value={field.key}>{field.label}</option>)}
  </select>
}
