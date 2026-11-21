/**
 * Alla sessioner — en platt sessionlista i sidomenyn.
 *
 * Sidomenyn delar i dag upp sessioner per projekt, per meddelandeplattform
 * (Discord, Telegram, …) och per gateway-profil. Den här panelen visar i
 * stället EN lista: pinnade sessioner överst, sedan alla andra, sorterade på
 * senaste aktivitet, med agent + plattform + ålder som liten notering under
 * titeln. Raderna följer sidomenyns egna mått (radhöjd, indrag, typografi) så
 * panelen läser som en del av appen, inte som ett plugin bredvid.
 *
 * Panelen läggs som en flik i vänsterzonen, bredvid Sessions. Data kommer från
 * pluginets egen backend (`/sessions`), som läser samma korsprofil-lista som
 * sidomenyn använder. Inget skrivs härifrån förutom pin/unpin, som går genom
 * appens egen `host.sessions.pin`.
 */

import {
  Codicon,
  PANES_AREA,
  SIDEBAR_ROW_LEAD,
  SIDEBAR_TRUNCATED_LEADING,
  host,
  useQuery,
  useQueryClient
} from '@hermes/plugin-sdk'
import { useCallback, useMemo, useState } from 'react'
import { jsx, jsxs } from 'react/jsx-runtime'

const ID = 'all-sessions'
const QUERY_KEY = [ID, 'rows']

/** Hur många rader panelen hämtar. Backendens tak är 500. */
const ROW_LIMIT = 500

const PROFILE_LABELS = {
  bulk: 'Bulk',
  coder: 'Coder',
  default: 'Default',
  igor: 'Igor',
  lumi: 'Lumi',
  nova: 'Nova',
  research: 'Research',
  review: 'Review',
  spark: 'Spark'
}

const PLATFORM_LABELS = {
  api_server: 'API',
  chrome: 'Chrome',
  cli: 'Terminal',
  cron: 'Cron',
  desktop: 'Desktop',
  discord: 'Discord',
  email: 'Mail',
  gui: 'Desktop',
  kanban: 'Kanban',
  local: 'Terminal',
  oneshot: 'Auto',
  photon: 'Photon',
  slack: 'Slack',
  telegram: 'Telegram',
  tool: 'Verktyg',
  tui: 'Terminal',
  web: 'Web',
  webhook: 'Webhook',
  whatsapp: 'WhatsApp'
}

const PLATFORM_ICONS = {
  api_server: 'plug',
  chrome: 'globe',
  cli: 'terminal',
  cron: 'clock',
  desktop: 'window',
  discord: 'comment-discussion',
  email: 'mail',
  gui: 'window',
  kanban: 'project',
  local: 'terminal',
  oneshot: 'clock',
  photon: 'comment-discussion',
  slack: 'comment',
  telegram: 'send',
  tool: 'tools',
  tui: 'terminal',
  web: 'globe',
  webhook: 'rss',
  whatsapp: 'comment-discussion'
}

let _ctx = null

// ── formattering ───────────────────────────────────────────────────────────

/** Sidomenyns egen ålderstext: "nu", "5m", "3h", "2d". Sekunder in. */
function formatAge(seconds) {
  const delta = Date.now() - Number(seconds || 0) * 1000

  if (!Number.isFinite(delta) || delta < 60_000) return 'nu'

  const minutes = Math.floor(delta / 60_000)
  if (minutes < 60) return `${minutes}m`

  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h`

  const days = Math.floor(hours / 24)
  if (days < 30) return `${days}d`

  return `${Math.floor(days / 30)}mån`
}

function titleOf(row) {
  const title = typeof row?.title === 'string' ? row.title.trim() : ''
  if (title) return title

  const preview = typeof row?.preview === 'string' ? row.preview.replace(/\s+/g, ' ').trim() : ''
  if (preview) return preview

  return 'Namnlös session'
}

function profileLabel(profile) {
  const key = String(profile || 'default').toLowerCase()

  return PROFILE_LABELS[key] || key.charAt(0).toUpperCase() + key.slice(1)
}

/** Handoff-radens `source` blir lokal efter handoffen — visa ursprunget då. */
function platformOf(row) {
  return String(row?.handoff_platform || row?.source || '').toLowerCase()
}

function platformLabel(source) {
  if (!source) return 'Desktop'
  if (PLATFORM_LABELS[source]) return PLATFORM_LABELS[source]

  const words = source.replace(/_/g, ' ')

  return words.charAt(0).toUpperCase() + words.slice(1)
}

function durableId(row) {
  return row?._lineage_root_id || row?.id || ''
}

/** "Lumi · Discord · 2h" — agenten, plattformen och senaste aktivitet. */
function noteFor(row) {
  return [profileLabel(row?.profile), platformLabel(platformOf(row)), formatAge(row?.last_active)].join(' · ')
}

// ── komponenter ────────────────────────────────────────────────────────────

function SectionLabel({ children, count }) {
  return jsxs('div', {
    className: 'flex shrink-0 items-center gap-1.5 px-2 pb-1 pt-3 leading-none',
    children: [
      jsx('span', {
        'aria-hidden': 'true',
        className: 'inline-block size-2 shrink-0 rounded-[1px] bg-(--theme-primary)'
      }),
      jsx('span', {
        className:
          'min-w-0 truncate text-[0.64rem] font-semibold uppercase tracking-[0.16em] text-(--theme-primary)',
        children
      }),
      typeof count === 'number'
        ? jsx('span', {
            className: 'shrink-0 text-[0.6875rem] font-medium text-(--ui-text-quaternary)',
            children: String(count)
          })
        : null
    ]
  })
}

function SessionRow({ row, onOpen, onTogglePin }) {
  const pinned = Boolean(row.pinned)
  const source = platformOf(row)
  const icon = PLATFORM_ICONS[source] || 'comment'
  const title = titleOf(row)
  const note = noteFor(row)

  return jsxs('div', {
    className: 'group/row relative flex items-stretch',
    children: [
      jsxs('button', {
        type: 'button',
        'data-session-id': row.id,
        className:
          'flex w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-[6px] py-1 pl-2 pr-6 text-left hover:bg-(--ui-control-hover-background)',
        title: `${title}\n${note}`,
        onClick: () => onOpen(row),
        children: [
          jsx('span', {
            'aria-hidden': 'true',
            className: `${SIDEBAR_ROW_LEAD} text-(--ui-text-quaternary) group-hover/row:text-(--ui-text-tertiary)`,
            children: jsx(Codicon, { name: icon, size: '0.8125rem' })
          }),
          jsxs('span', {
            className: 'min-w-0 flex-1 self-center',
            children: [
              jsx('span', {
                className: `block truncate text-[0.8125rem] text-(--ui-text-secondary) group-hover/row:text-foreground ${SIDEBAR_TRUNCATED_LEADING}`,
                children: title
              }),
              jsx('span', {
                className: 'block truncate text-[0.6875rem] leading-[1.3] text-(--ui-text-quaternary)',
                children: note
              })
            ]
          }),
          jsx('span', {
            className:
              'shrink-0 text-[0.6875rem] text-(--ui-text-quaternary) transition-opacity group-hover/row:opacity-0',
            children: formatAge(row.last_active)
          })
        ]
      }),
      jsx('button', {
        type: 'button',
        'aria-label': pinned ? `Avpinna ${title}` : `Pinna ${title}`,
        title: pinned ? 'Avpinna' : 'Pinna',
        className: pinned
          ? 'absolute right-1 top-1/2 grid size-5 -translate-y-1/2 place-items-center rounded-[4px] text-(--ui-accent) hover:bg-(--ui-control-hover-background)'
          : 'absolute right-1 top-1/2 grid size-5 -translate-y-1/2 place-items-center rounded-[4px] text-(--ui-text-tertiary) opacity-0 hover:bg-(--ui-control-hover-background) group-hover/row:opacity-100',
        onClick: event => {
          event.preventDefault()
          event.stopPropagation()
          onTogglePin(row)
        },
        children: jsx(Codicon, { name: pinned ? 'pinned' : 'pin', size: '0.75rem' })
      })
    ]
  })
}

function RowSkeleton({ key }) {
  return jsx('div', {
    key,
    className: 'mx-2 my-1 h-8 animate-pulse rounded-[6px] bg-(--ui-control-hover-background)'
  })
}

function Pane() {
  const queryClient = useQueryClient()
  const [bust, setBust] = useState(0)
  const [pendingPin, setPendingPin] = useState({})

  // Panelen ligger som en flik i sidomenyn. Den pollar var 20:e sekund och
  // hämtar om när fönstret får fokus; backendcachen (8 s) ser till att flera
  // fönster inte mångdubblar profilskanningen.
  const query = useQuery({
    queryKey: [...QUERY_KEY, bust],
    queryFn: () => _ctx.rest(`/sessions?limit=${ROW_LIMIT}${bust ? '&fresh=1' : ''}`),
    staleTime: 10_000,
    refetchInterval: 20_000,
    refetchOnWindowFocus: true
  })

  const data = query.data || null
  const errors = Array.isArray(data?.errors) ? data.errors : []

  const rows = useMemo(() => {
    // Backend levererar redan två grupper sorterade på last_active; slå ihop,
    // applicera pinnade-överstyrningar (så en pinnad rad flyttar sig direkt)
    // och sortera om — listan ska alltid vara nyaste aktivitet överst.
    const all = [...(data?.pinned || []), ...(data?.recents || [])].map(row => {
      const override = pendingPin[durableId(row)]

      return typeof override === 'boolean' ? { ...row, pinned: override } : row
    })

    all.sort((a, b) => Number(b.last_active || 0) - Number(a.last_active || 0))

    return { pinned: all.filter(row => row.pinned), recents: all.filter(row => !row.pinned) }
  }, [data, pendingPin])

  const open = useCallback(row => {
    if (!row?.id) return

    host.openSession(row.id, row.profile ? { profile: row.profile } : {})
  }, [])

  const togglePin = useCallback(
    row => {
      const id = durableId(row)
      if (!id) return

      const next = !row.pinned

      setPendingPin(current => ({ ...current, [id]: next }))

      try {
        host.sessions.pin(id, next)
      } catch (error) {
        setPendingPin(current => {
          const copy = { ...current }
          delete copy[id]

          return copy
        })
        host.notifyError?.(`Kunde inte ${next ? 'pinna' : 'avpinna'} sessionen`, String(error))

        return
      }

      // Backendcachen är kort men inte noll: be om en färsk lista så raden
      // flyttar sig mellan sektionerna direkt i stället för efter nästa poll.
      setBust(value => value + 1)
      queryClient.invalidateQueries({ queryKey: QUERY_KEY })
    },
    [queryClient]
  )

  const retry = useCallback(() => {
    setBust(value => value + 1)
  }, [])

  const total = rows.pinned.length + rows.recents.length
  const loading = query.isLoading && !data

  const rowProps = { onOpen: open, onTogglePin: togglePin }

  return jsxs('div', {
    className: 'flex h-full min-h-0 flex-col text-sm',
    children: [
      jsxs('div', {
        className: 'flex shrink-0 items-center justify-between gap-2 px-2 pb-1 pt-2',
        children: [
          jsxs('div', {
            className: 'flex min-w-0 items-center gap-1.5',
            children: [
              jsx('span', {
                className: 'truncate text-[0.75rem] font-medium text-(--ui-text-secondary)',
                children: 'Alla sessioner'
              }),
              data
                ? jsx('span', {
                    className: 'shrink-0 text-[0.6875rem] text-(--ui-text-quaternary)',
                    children: String(total)
                  })
                : null
            ]
          }),
          jsx('button', {
            type: 'button',
            'aria-label': 'Uppdatera listan',
            title: 'Uppdatera',
            className:
              'grid size-6 shrink-0 place-items-center rounded-[4px] text-(--ui-text-tertiary) hover:bg-(--ui-control-hover-background) hover:text-foreground',
            onClick: retry,
            children: jsx(Codicon, { name: query.isFetching ? 'loading' : 'refresh', size: '0.8125rem' })
          })
        ]
      }),
      jsxs('div', {
        className: 'min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-1 pb-3',
        children: [
          loading
            ? jsxs('div', {
                children: [
                  jsx(RowSkeleton, { key: 'a' }),
                  jsx(RowSkeleton, { key: 'b' }),
                  jsx(RowSkeleton, { key: 'c' })
                ]
              })
            : null,
          !loading && query.error
            ? jsxs('div', {
                className: 'mx-1 mt-2 rounded-[6px] border border-(--ui-stroke-secondary) p-2',
                children: [
                  jsx('div', {
                    className: 'text-[0.75rem] font-medium text-(--ui-text-secondary)',
                    children: 'Kunde inte läsa sessionerna'
                  }),
                  jsx('div', {
                    className: 'mt-1 break-words text-[0.6875rem] text-(--ui-text-quaternary)',
                    children: String(query.error?.message || query.error)
                  })
                ]
              })
            : null,
          errors.length && data
            ? jsx('div', {
                className: 'mx-1 mt-1 text-[0.6875rem] text-(--ui-text-quaternary)',
                children: `${errors.length} profil(er) kunde inte läsas`
              })
            : null,
          rows.pinned.length
            ? jsxs('div', {
                children: [
                  jsx(SectionLabel, { count: rows.pinned.length, children: 'Pinnade' }),
                  rows.pinned.map(row => jsx(SessionRow, { row, ...rowProps }, durableId(row)))
                ]
              })
            : null,
          rows.recents.length
            ? jsxs('div', {
                children: [
                  jsx(SectionLabel, { count: rows.recents.length, children: 'Senaste' }),
                  rows.recents.map(row => jsx(SessionRow, { row, ...rowProps }, durableId(row)))
                ]
              })
            : null,
          data && !total && !errors.length
            ? jsx('div', {
                className: 'px-2 pt-3 text-[0.75rem] text-(--ui-text-quaternary)',
                children: 'Inga sessioner än.'
              })
            : null
        ]
      })
    ]
  })
}

export default {
  id: 'all-sessions',
  name: 'Alla sessioner',
  defaultEnabled: true,
  register(ctx) {
    _ctx = ctx

    ctx.register({
      id: 'list',
      area: PANES_AREA,
      title: 'Alla',
      data: { placement: 'left', width: '300px', minWidth: '240px' },
      render: () => jsx(Pane, {})
    })

    ctx.onDispose(() => {
      _ctx = null
    })
  }
}
