import type { CustomFieldDefinition, NewFieldType, OrganizationDraft, OrganizationKind, PlanItem } from '@/api/types'
import { messages } from '@/i18n/messages'

export const KINDS: readonly OrganizationKind[] = ['document_type', 'tag', 'custom_field']
export const FORMATS: readonly NewFieldType[] = ['string', 'monetary', 'date']
export const DRAFT_KEY = ['organization', 'draft'] as const
export const OVERVIEW_KEY = ['organization', 'overview'] as const
export const MAX_NAME = 60
/** What the server accepts in one proposal. */
export const MAX_ITEMS = 60

export type Theme = keyof typeof messages.organization.starter
export const THEMES: readonly Theme[] = ['home', 'money', 'work', 'health', 'insurance', 'vehicle', 'school', 'business']

export interface Existing {
  document_type: { id: number; name: string }[]
  tag: { id: number; name: string }[]
  custom_field: CustomFieldDefinition[]
}

export function same(left: string, right: string): boolean {
  return left.trim().toLocaleLowerCase() === right.trim().toLocaleLowerCase()
}

/** A name the person chose, or the item Paperless already has under this name. */
export function newItem(kind: OrganizationKind, name: string, existing: Existing, format: string = 'string'): PlanItem {
  const known = existing[kind].find(item => same(item.name, name))
  const type = kind === 'custom_field' ? existing.custom_field.find(item => item.id === known?.id)?.data_type ?? format : null
  return { kind, name: known?.name ?? name, data_type: type,
    existing_id: known?.id ?? null, documents: 0, seen_as: [], kept: true }
}

/** The ready-made base of the chosen topics, without repeating what they share. */
export function starterDraft(themes: ReadonlySet<Theme>, existing: Existing): OrganizationDraft {
  const items: PlanItem[] = []
  const add = (kind: OrganizationKind, names: string, format?: NewFieldType) => {
    for (const name of names.split(', ').filter(Boolean)) {
      const item = newItem(kind, name, existing, format)
      if (!items.some(other => other.kind === kind && same(other.name, item.name))) items.push(item)
    }
  }
  for (const theme of THEMES.filter(item => themes.has(item))) {
    const lists = messages.organization.starter[theme]
    add('document_type', lists.types)
    add('tag', lists.tags)
    add('custom_field', lists.texts, 'string')
    add('custom_field', lists.amounts, 'monetary')
    add('custom_field', lists.dates, 'date')
  }
  return { source: 'starter', total: 0, read: 0, items }
}

/** What the person keeps and Paperless does not have. */
export function toCreate(items: PlanItem[]): PlanItem[] {
  return items.filter(item => item.kept && item.existing_id === null)
}
