/**
 * Documents: choose which ones to see, then keep, change or open them.
 *
 * A dataset here is `search + filters + ordering`; the page and page size
 * only choose which window of it to render. Nothing on this screen ever
 * fetches more than one page, whatever the filter matches. This screen only
 * reads Paperless.
 */

import {
  flexRender,
  getCoreRowModel,
  useReactTable,
  type ColumnDef,
  type SortingState,
  type VisibilityState,
} from '@tanstack/react-table'
import { AlertTriangle, ChevronLeft, ChevronRight, Columns3, FolderPlus, PencilLine } from 'lucide-react'
import * as React from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useLocation } from 'react-router'

import { collectionsApi, documentsApi, savedViewsApi } from '@/api/client'
import { useCustomFields, useDocuments, useFilterValidation } from '@/api/queries'
import type {
  DatasetPageRequest, DatasetQuery, DocumentListItem, DocumentPageSize, SavedExplorerViewDefinition,
} from '@/api/types'
import { DOCUMENT_PAGE_SIZES } from '@/api/types'
import { DocumentPicker } from '@/components/document-picker'
import { KeepSearch } from '@/components/document-picker/keep'
import { describeQuery, isEverything } from '@/components/document-picker/model'
import { useFieldOptions } from '@/components/scans/fields'
import { Button, buttonVariants } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { messages } from '@/i18n/messages'
import { errorMessage } from '@/i18n/errors'
import { formatNumber } from '@/i18n/format'
import { cn } from '@/lib/utils'
import { qualityLocation } from '@/pages/quality/navigation'

import { buildBaseColumns, buildCustomFieldColumns } from './columns'
import { usePersistedColumnVisibility } from './column-visibility'
import { emptyFilterSet, isEmpty } from './filter-builder/model'
import { useDocumentSelection } from './selection'
import { SavedViews } from './views'

/** Maps a TanStack Table sort state to the single `ordering` key PaperWrench accepts. */
function sortingToOrdering(sorting: SortingState): string | undefined {
  const first = sorting[0]
  if (first === undefined) return undefined
  return first.desc ? `-${first.id}` : first.id
}

function orderingToSorting(ordering: string | null | undefined): SortingState {
  return ordering ? [{ id: ordering.replace(/^-/u, ''), desc: ordering.startsWith('-') }] : []
}

/** Without the ordering, which belongs to the table. */
const scopeOf = (query: DatasetQuery | null | undefined): DatasetQuery => ({
  ...(query?.search ? { search: query.search } : {}),
  ...(query?.filters ? { filters: query.filters } : {}),
})

export function ExplorerPage() {
  const queryClient = useQueryClient()
  const options = useFieldOptions()
  const collections = useQuery({ queryKey: ['collections'], queryFn: collectionsApi.list })
  const savedViews = useQuery({ queryKey: ['saved-views'], queryFn: savedViewsApi.list })
  const defaultRestored = React.useRef(false)
  const [collectionName, setCollectionName] = React.useState('')
  const [collectionId, setCollectionId] = React.useState('')
  const [collectionError, setCollectionError] = React.useState('')
  const [collectionBusy, setCollectionBusy] = React.useState(false)
  const [keeping, setKeeping] = React.useState(false)
  const location = useLocation()
  const qualityTarget = React.useMemo(() => qualityLocation(location.search), [location.search])
  const explicitIds = qualityTarget.ids
  const initialQuery = qualityTarget.query
  const navigationKey = ['explorer-navigation', location.key]
  const restored = queryClient.getQueryData<{
    page: number
    pageSize: DocumentPageSize
    query: DatasetQuery
    sorting: SortingState
    selected: number[]
  }>(navigationKey)
  const [returning] = React.useState(restored !== undefined)
  const [page, setPage] = React.useState(restored?.page ?? 1)
  const [pageSize, setPageSize] = React.useState<DocumentPageSize>(restored?.pageSize ?? 100)
  const [query, setQuery] = React.useState<DatasetQuery>(() => restored?.query ?? scopeOf(initialQuery))
  const [sorting, setSorting] = React.useState<SortingState>(() =>
    restored?.sorting ?? orderingToSorting(initialQuery?.ordering))
  const [chosenColumns, setColumnVisibility] = usePersistedColumnVisibility()
  const [columnsMenuOpen, setColumnsMenuOpen] = React.useState(false)
  const selection = useDocumentSelection(restored?.selected)
  React.useEffect(() => {
    queryClient.setQueryData(['explorer-navigation', location.key], {
      page, pageSize, query, sorting, selected: [...selection.selected],
    })
  }, [queryClient, location.key, page, pageSize, query, sorting, selection.selected])

  function changeQuery(next: DatasetQuery) {
    setQuery(scopeOf(next))
    // Page 7 of the previous search is not page 7 of the new one.
    setPage(1)
  }

  const previousSearch = React.useRef(location.search)
  const restoredNavigation = React.useRef(restored !== undefined)
  React.useEffect(() => {
    if (previousSearch.current === location.search) return
    previousSearch.current = location.search
    const target = qualityLocation(location.search).query
    setPage(1)
    setQuery(scopeOf(target))
    setSorting(orderingToSorting(target?.ordering))
  }, [location.search]) // Reopen a different stable Quality URL in the same Explorer route.

  const applySavedView = React.useCallback((definition: SavedExplorerViewDefinition) => {
    setPage(1)
    setPageSize(definition.page_size)
    setQuery(scopeOf(definition.query))
    setSorting(orderingToSorting(definition.query.ordering))
    setColumnVisibility(definition.column_visibility)
  }, [setColumnVisibility])

  const defaultView = savedViews.data?.find((item) => item.is_default)
  React.useEffect(() => {
    if (restoredNavigation.current || defaultRestored.current || !savedViews.isSuccess) return
    defaultRestored.current = true
    if (initialQuery !== null || qualityTarget.invalid || qualityTarget.ids !== null) return
    if (defaultView !== undefined) applySavedView(defaultView.definition)
  }, [defaultView, savedViews.isSuccess, initialQuery, qualityTarget.invalid,
    qualityTarget.ids, applySavedView])

  const filters = query.filters ?? emptyFilterSet()
  const filtersEmpty = isEmpty(filters)
  const validation = useFilterValidation(filters, !filtersEmpty)
  // While the server checks the filter, the request waits and nothing is refused yet.
  const filtersRunnable = filtersEmpty || validation.data?.compilable === true
  const filtersKnownBad =
    !filtersEmpty && validation.data !== undefined && !validation.data.compilable

  const ordering = sortingToOrdering(sorting)
  const dataset: DatasetQuery = {
    ...(query.search?.text.trim() ? { search: query.search } : {}),
    ...(filtersEmpty ? {} : { filters }),
    ...(ordering !== undefined ? { ordering } : {}),
  }
  const request: DatasetPageRequest = { page, page_size: pageSize, ...dataset }

  const datasetDocuments = useDocuments(request, filtersRunnable && explicitIds === null && !qualityTarget.invalid)
  const idsDocuments = useQuery({
    queryKey: ['documents', 'exact-ids', explicitIds],
    queryFn: () => documentsApi.byIds(explicitIds ?? []),
    enabled: explicitIds !== null,
  })
  const documentsQuery = explicitIds === null ? datasetDocuments : idsDocuments
  const customFieldsQuery = useCustomFields()
  // Rarely read columns stay out of the way until they are asked for.
  const columnVisibility: VisibilityState = { modified: false, archive_serial_number: false,
    ...Object.fromEntries((customFieldsQuery.data ?? []).filter(field => field.data_type === 'longtext')
      .map(field => [`custom_field_${field.id}`, false])),
    ...chosenColumns }

  const columns = React.useMemo<ColumnDef<DocumentListItem>[]>(
    () => [...buildBaseColumns(), ...buildCustomFieldColumns(customFieldsQuery.data ?? [])],
    [customFieldsQuery.data],
  )

  const currentPage = filtersRunnable && !documentsQuery.isPlaceholderData ? documentsQuery.data : undefined
  const waitingForPage = documentsQuery.isPending || documentsQuery.isPlaceholderData
  const rows = currentPage?.items ?? []

  const table = useReactTable({
    data: rows,
    columns,
    state: { sorting, columnVisibility },
    onSortingChange: setSorting,
    onColumnVisibilityChange: (next) =>
      setColumnVisibility(typeof next === 'function' ? next(columnVisibility) : next),
    getCoreRowModel: getCoreRowModel(),
    manualSorting: true,
    manualPagination: true,
    enableMultiSort: false,
  })

  const total = currentPage?.total ?? 0
  const pageCount = currentPage?.page_count ?? 0

  const currentPageIds = rows.map((row) => row.id)
  const allCurrentPageSelected =
    currentPageIds.length > 0 && currentPageIds.every((id) => selection.isSelected(id))

  function toggleSelectCurrentPage() {
    if (allCurrentPageSelected) {
      selection.deselectMany(currentPageIds)
    } else {
      selection.selectMany(currentPageIds)
    }
  }

  const selectedIds = [...selection.selected].sort((a, b) => a - b)
  const targets = selection.count > 0 ? { source: 'ids' as const, document_ids: selectedIds }
    : explicitIds !== null ? { source: 'ids' as const, document_ids: currentPageIds }
    : { source: 'dataset' as const, query: dataset }

  async function saveSelection() {
    const ids = selectedIds
    setCollectionBusy(true)
    setCollectionError('')
    try {
      if (collectionId) {
        await collectionsApi.add(Number(collectionId), ids)
      } else {
        await collectionsApi.create({ name: collectionName, description: null, document_ids: ids })
        setCollectionName('')
      }
      await queryClient.invalidateQueries({ queryKey: ['collections'] })
      selection.clear()
    } catch (error) {
      setCollectionError(errorMessage(error, messages.collections.error))
    } finally {
      setCollectionBusy(false)
    }
  }

  const m = messages.explorer
  const picking = explicitIds === null && !qualityTarget.invalid

  return (
    <div className="mx-auto flex max-w-7xl flex-col gap-4">
      <h1 className="text-2xl font-semibold">{m.title}</h1>

      {qualityTarget.invalid && <div role="alert" className="rounded-md border border-destructive p-3 text-sm">
        {messages.quality.invalidDrilldown}{' '}
        <Link className="underline" to="/documents">{messages.quality.clearDrilldown}</Link>
      </div>}
      {explicitIds !== null && <div className="rounded-md border border-border p-3 text-sm">
        {messages.quality.exactIdsSelection(explicitIds.length)}
        {idsDocuments.data && idsDocuments.data.unavailable_count > 0 &&
          <span> {messages.quality.unavailable(idsDocuments.data.unavailable_count)}</span>}
        {' '}<Link className="underline" to="/documents">{messages.quality.clearSelection}</Link>
      </div>}
      {initialQuery !== null && <div className="rounded-md border border-border p-3 text-sm">
        {messages.quality.exactQuerySelection} <Link className="underline" to="/documents">{messages.quality.clearDrilldown}</Link>
      </div>}

      {picking && <DocumentPicker title={null} results={false} query={query} onChange={changeQuery} />}

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
        <div>
          <p role="status" className="text-lg font-semibold">
            {currentPage ? messages.picker.count(total, formatNumber(total))
              : filtersKnownBad || documentsQuery.isError || qualityTarget.invalid ? '' : messages.picker.counting}</p>
          {picking && <p className="text-sm text-muted-foreground">{describeQuery(query, options)}</p>}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {picking && !isEverything(query) && <Button variant="ghost" className="text-primary"
            onClick={() => changeQuery({})}>{messages.picker.reset}</Button>}
          {picking && !isEverything(query) && <Button variant="outline" aria-expanded={keeping}
            onClick={() => setKeeping(open => !open)}>
            <FolderPlus className="h-4 w-4" aria-hidden="true" />{messages.collections.keep}</Button>}
          {(total > 0 || selection.count > 0) && <Link className={buttonVariants()} to="/modify" state={{ targets }}>
            <PencilLine className="h-4 w-4" aria-hidden="true" />
            {selection.count > 0 ? m.modifySelection(selection.count) : m.modifyThese}</Link>}
        </div>
      </div>
      {keeping && picking && <KeepSearch key={JSON.stringify(query)} query={query} options={options}
        ready={filtersRunnable} onClose={() => setKeeping(false)} />}

      {selection.count > 0 && (
        <div className="flex flex-wrap items-center gap-3 rounded-md border border-primary/30 bg-primary/5 px-3 py-2 text-sm">
          <span className="font-medium">{m.selectedCount(selection.count)}</span>
          <Button variant="ghost" size="sm" onClick={selection.clear}>{m.clearSelection}</Button>
          <label className="flex items-center gap-2">{messages.collections.addTo}
            <select aria-label={messages.collections.destination} value={collectionId}
              onChange={event => setCollectionId(event.target.value)} className="h-8 rounded border bg-background px-2">
              <option value="">{messages.collections.new}</option>
              {collections.data?.filter(item => item.kind !== 'dynamic')
                .map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select></label>
          {!collectionId && <input aria-label={messages.collections.name} value={collectionName}
            onChange={event => setCollectionName(event.target.value)} placeholder={messages.collections.name}
            className="h-8 rounded border bg-background px-2" />}
          <Button size="sm" variant="outline" disabled={collectionBusy || (!collectionId && !collectionName.trim())}
            onClick={saveSelection}>{messages.collections.add}</Button>
          {collectionError && <span role="alert" className="text-destructive">{collectionError}</span>}
        </div>
      )}

      <div className="flex flex-wrap items-center justify-end gap-2">
        {picking && initialQuery === null && <SavedViews views={savedViews.data ?? []}
          {...(defaultView && !returning ? { initial: defaultView } : {})}
          definition={{ query: dataset, page_size: pageSize, column_visibility: columnVisibility }}
          onOpen={applySavedView} />}
        <div className="relative">
          <Button variant="outline" size="sm" onClick={() => setColumnsMenuOpen((open) => !open)}
            aria-expanded={columnsMenuOpen}>
            <Columns3 className="h-3.5 w-3.5" aria-hidden="true" />{m.columns}</Button>
          {columnsMenuOpen && (
            <div className="absolute right-0 z-10 mt-1 max-h-96 w-64 overflow-y-auto rounded-md border border-border bg-card p-2 shadow-md">
              {table.getAllLeafColumns().map((column) => (
                <label key={column.id} className="flex items-center gap-2 rounded px-2 py-1 text-sm hover:bg-accent">
                  <input type="checkbox" checked={column.getIsVisible()} onChange={column.getToggleVisibilityHandler()} />
                  <span>{typeof column.columnDef.header === 'string' ? column.columnDef.header : column.id}</span>
                </label>
              ))}
            </div>
          )}
        </div>
      </div>

      <Card>
        <CardContent className="p-0">
          {qualityTarget.invalid ? (
            <div className="p-10 text-center text-sm">{messages.quality.invalidDrilldownGrid}</div>
          ) : filtersKnownBad ? (
            <div className="flex flex-col items-center gap-2 p-10 text-center">
              <AlertTriangle className="h-8 w-8 text-amber-500" aria-hidden="true" />
              <p className="max-w-md">{messages.picker.cannotRun}</p>
            </div>
          ) : documentsQuery.isError ? (
            <div className="flex flex-col items-center gap-3 p-10 text-center">
              <AlertTriangle className="h-8 w-8 text-destructive" aria-hidden="true" />
              <p className="font-medium">{messages.explorer.errorTitle}</p>
              <p className="text-sm text-muted-foreground">
                {errorMessage(documentsQuery.error)}
              </p>
              <Button variant="outline" size="sm" onClick={() => documentsQuery.refetch()}>
                {messages.explorer.retry}
              </Button>
            </div>
          ) : waitingForPage ? (
            <div role="status" className="p-10 text-center text-sm text-muted-foreground">
              {messages.explorer.loading}
            </div>
          ) : rows.length === 0 ? (
            <div className="flex flex-col items-center gap-1 p-10 text-center">
              <p>{messages.picker.empty}</p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="border-b border-border bg-muted/40">
                  <tr>
                    <th className="w-9 px-3 py-2">
                      <input
                        type="checkbox"
                        checked={allCurrentPageSelected}
                        onChange={toggleSelectCurrentPage}
                        aria-label={messages.explorer.selectAll}
                      />
                    </th>
                    {table.getHeaderGroups()[0]?.headers.map((header) => {
                      const sortState = header.column.getIsSorted()
                      return (
                        <th
                          key={header.id}
                          className={cn(
                            'px-3 py-2 text-left font-medium text-muted-foreground',
                            header.column.getCanSort() && 'cursor-pointer select-none',
                          )}
                          onClick={header.column.getToggleSortingHandler()}
                          aria-sort={
                            sortState === 'asc'
                              ? 'ascending'
                              : sortState === 'desc'
                                ? 'descending'
                                : 'none'
                          }
                        >
                          <span className="inline-flex items-center gap-1">
                            {flexRender(header.column.columnDef.header, header.getContext())}
                            {header.column.getCanSort() &&
                              (sortState === 'asc' ? '▲' : sortState === 'desc' ? '▼' : '')}
                          </span>
                        </th>
                      )
                    })}
                  </tr>
                </thead>
                <tbody>
                  {table.getRowModel().rows.map((row) => (
                    <tr
                      key={row.original.id}
                      className={cn(
                        'border-b border-border/60 last:border-0 hover:bg-accent/40',
                        selection.isSelected(row.original.id) && 'bg-primary/5',
                      )}
                    >
                      <td className="px-3 py-2">
                        <input
                          type="checkbox"
                          checked={selection.isSelected(row.original.id)}
                          onChange={() => selection.toggle(row.original.id)}
                          aria-label={messages.explorer.selectRow}
                        />
                      </td>
                      {row.getVisibleCells().map((cell) => (
                        <td key={cell.id} className="px-3 py-2">
                          {flexRender(cell.column.columnDef.cell, cell.getContext())}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Pagination footer - always server-side, never a client-side slice. */}
      <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
        <span className="text-muted-foreground">
          {currentPage && messages.explorer.showingCount
            .replace('{count}', String(rows.length))
            .replace('{total}', String(total))}
        </span>

        <div className="flex items-center gap-2">
          <label className="flex items-center gap-1.5 text-muted-foreground">
            {messages.explorer.pageSize}
            <select
              disabled={explicitIds !== null}
              value={pageSize}
              onChange={(event) => {
                setPageSize(Number(event.target.value) as DocumentPageSize)
                setPage(1)
              }}
              className="h-8 rounded-md border border-input bg-background px-1.5 text-sm focus-ring"
            >
              {DOCUMENT_PAGE_SIZES.map((size) => (
                <option key={size} value={size}>
                  {size}
                </option>
              ))}
            </select>
          </label>

          <Button
            variant="outline"
            size="icon"
            disabled={page <= 1}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
            aria-label={messages.explorer.previousPage}
          >
            <ChevronLeft className="h-4 w-4" aria-hidden="true" />
          </Button>
          <span className="tabular text-muted-foreground">
            {messages.explorer.page} {page} {messages.explorer.of} {Math.max(pageCount, 1)}
          </span>
          <Button
            variant="outline"
            size="icon"
            disabled={page >= pageCount}
            onClick={() => setPage((p) => Math.min(pageCount, p + 1))}
            aria-label={messages.explorer.nextPage}
          >
            <ChevronRight className="h-4 w-4" aria-hidden="true" />
          </Button>
        </div>
      </div>
    </div>
  )
}
