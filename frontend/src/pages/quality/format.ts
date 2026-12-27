import type { SchemaRuleResult } from '@/api/types'
import { messages } from '@/i18n/messages'

const m = messages.quality

export function observed(rule: SchemaRuleResult): string {
  if (rule.value_kind === 'absent') return m.absent
  if (rule.value_kind === 'null') return m.null
  if (typeof rule.actual === 'string') return JSON.stringify(rule.actual)
  if (rule.kind === 'unique' && Array.isArray(rule.actual)) return rule.actual.join(' · ')
  if (rule.actual === false) return 'false'
  if (rule.actual === 0) return '0'
  return JSON.stringify(rule.actual) ?? String(rule.actual)
}

export function expected(rule: SchemaRuleResult): string {
  if (rule.kind === 'required' || rule.kind === 'required_when') return m.requiredExpected
  if (rule.kind === 'unique') return m.uniqueExpected
  if (rule.kind === 'range') {
    const { minimum, maximum } = rule.expected as { minimum?: unknown; maximum?: unknown }
    return [minimum == null ? '' : `≥ ${String(minimum)}`, maximum == null ? '' : `≤ ${String(maximum)}`]
      .filter(Boolean).join(' · ')
  }
  if (typeof rule.expected === 'string') return JSON.stringify(rule.expected)
  return JSON.stringify(rule.expected) ?? String(rule.expected)
}
