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
 * sidomenyn använder. Skrivningar går genom appens egna dörrar: pin via
 * `host.sessions.pin`, arkivering och projektflytt via gateway-RPC
 * (`session.archive`, `session.workspace.move`) — samma anrop som appens egna
 * radmeny gör.
 */

import {
  Codicon,
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
  PANES_AREA,
  SIDEBAR_TRUNCATED_LEADING,
  SessionStatusDot,
  host,
  useQuery,
  useQueryClient
} from '@hermes/plugin-sdk'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { jsx, jsxs } from 'react/jsx-runtime'

const ID = 'all-sessions'
const QUERY_KEY = [ID, 'rows']

/** Hur många rader panelen hämtar. Backendens tak är 500. */
const ROW_LIMIT = 500

/** Projektlistan är profil-scopad och ändras sällan: en kort cache räcker. */
const PROJECT_CACHE_TTL_MS = 60_000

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

/**
 * En färg per plattformsfamilj, vald för att gå att läsa på både ljus och
 * mörk bakgrund och för att ligga långt ifrån varandra i ton. Flera källor
 * som betyder samma sak (cli/tui/local = Terminal) delar färg med flit.
 */
const PLATFORM_COLORS = {
  api_server: '#f472b6',
  chrome: '#60a5fa',
  cli: '#34d399',
  cron: '#a78bfa',
  desktop: '#94a3b8',
  discord: '#8b93ff',
  email: '#fbbf24',
  gui: '#94a3b8',
  kanban: '#fb923c',
  local: '#34d399',
  oneshot: '#fda4af',
  photon: '#2dd4bf',
  slack: '#e879f9',
  telegram: '#37b3ea',
  tool: '#cbd5e1',
  tui: '#34d399',
  web: '#60a5fa',
  webhook: '#facc15',
  whatsapp: '#4ade80'
}

let _ctx = null
const _projectCache = new Map()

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

function platformColor(source) {
  return PLATFORM_COLORS[source] || null
}

function durableId(row) {
  return row?._lineage_root_id || row?.id || ''
}

/** "Lumi · Discord · 2h" — agenten, plattformen och senaste aktivitet. */
function noteFor(row) {
  return [profileLabel(row?.profile), platformLabel(platformOf(row)), formatAge(row?.last_active)].join(' · ')
}

/**
 * RPC-argument för en rads profil. Den egna (aktiva) profilen lämnas tom så
 * anropet hamnar på den ambienta gatewayen, precis som appens egen radmeny;
 * en annan profil skickas med så backend öppnar rätt `state.db`.
 */
function profileArg(row) {
  const active = host?.state?.profile?.get?.() ?? null
  const own = String(row?.profile || '').trim()

  return own && own !== active ? { profile: own } : {}
}

// ── projekt ────────────────────────────────────────────────────────────────

function normalizeProjects(payload) {
  const projects = Array.isArray(payload?.projects) ? payload.projects : []

  return projects
    .filter(project => project && project.id && !project.archived)
    .map(project => {
      const cwd = typeof project.primary_path === 'string' ? project.primary_path.trim() : ''

      return {
        cwd,
        id: String(project.id),
        label: project.name || project.slug || cwd
      }
    })
    .filter(project => project.cwd)
}

/** Projektlistan för en profil, cachad per profil med pågående anrop delat. */
function loadProjects(profile) {
  const key = String(profile || '')
  const now = Date.now()
  const entry = _projectCache.get(key)

  if (entry?.pending) return entry.pending
  if (entry?.list && now - entry.at < PROJECT_CACHE_TTL_MS) return Promise.resolve(entry.list)

  const pending = host
    .request('projects.list', profile ? { profile } : {})
    .then(payload => {
      const list = normalizeProjects(payload)
      _projectCache.set(key, { at: Date.now(), list, pending: null })

      return list
    })
    .catch(() => {
      _projectCache.delete(key)

      return []
    })

  _projectCache.set(key, { at: entry?.at || 0, list: entry?.list || null, pending })

  return pending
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

/** Projektraderna i radmenyns undermeny. Montera bara när menyn är öppen. */
function MoveToProjectItems({ onMove, row }) {
  const [state, setState] = useState({ projects: [], status: 'loading' })

  useEffect(() => {
    let alive = true

    loadProjects(row?.profile).then(projects => {
      if (alive) setState({ projects, status: 'ready' })
    })

    return () => {
      alive = false
    }
  }, [row?.profile])

  if (state.status === 'loading') {
    return jsx(ContextMenuItem, { disabled: true, children: 'Läser projekt…' })
  }

  if (!state.projects.length) {
    return jsx(ContextMenuItem, { disabled: true, children: 'Inga andra projekt' })
  }

  return jsxs('div', {
    children: state.projects.map(project =>
      jsx(
        ContextMenuItem,
        {
          onSelect: () => onMove(row, project),
          children: project.label
        },
        project.id
      )
    )
  })
}

function SessionMenu({ onArchive, onMove, onTogglePin, row }) {
  const pinned = Boolean(row.pinned)

  return jsxs(ContextMenuContent, {
    className: 'w-44',
    children: [
      jsx(ContextMenuItem, {
        onSelect: () => onTogglePin(row),
        children: jsxs('span', {
          className: 'flex items-center gap-2',
          children: [
            jsx(Codicon, { name: pinned ? 'pinned' : 'pin', size: '0.8125rem' }),
            jsx('span', { children: pinned ? 'Avpinna' : 'Pinna' })
          ]
        })
      }),
      jsxs(ContextMenuSub, {
        children: [
          jsx(ContextMenuSubTrigger, {
            children: jsxs('span', {
              className: 'flex items-center gap-2',
              children: [
                jsx(Codicon, { name: 'folder', size: '0.8125rem' }),
                jsx('span', { children: 'Flytta till projekt' })
              ]
            })
          }),
          jsx(ContextMenuSubContent, {
            className: 'w-48',
            children: jsx(MoveToProjectItems, { onMove, row })
          })
        ]
      }),
      jsx(ContextMenuSeparator, {}),
      jsx(ContextMenuItem, {
        onSelect: () => onArchive(row),
        children: jsxs('span', {
          className: 'flex items-center gap-2',
          children: [
            jsx(Codicon, { name: 'archive', size: '0.8125rem' }),
            jsx('span', { children: 'Arkivera' })
          ]
        })
      })
    ]
  })
}

function SessionRow({ onArchive, onMove, onOpen, onTogglePin, row }) {
  const pinned = Boolean(row.pinned)
  const source = platformOf(row)
  const icon = PLATFORM_ICONS[source] || 'comment'
  const color = platformColor(source)
  const title = titleOf(row)
  const note = noteFor(row)

  return jsxs(ContextMenu, {
    children: [
      jsx(ContextMenuTrigger, {
        asChild: true,
        children: jsxs('div', {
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
                jsxs('span', {
                  className: 'flex shrink-0 items-center gap-1',
                  children: [
                    jsx(SessionStatusDot, {
                      className: 'shrink-0',
                      session: row,
                      storedSessionId: row.id
                    }),
                    jsx('span', {
                      'aria-hidden': 'true',
                      className: 'grid size-3.5 place-items-center',
                      style: color ? { color } : undefined,
                      children: jsx(Codicon, { name: icon, size: '0.8125rem' })
                    })
                  ]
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
      }),
      jsx(SessionMenu, { onArchive, onMove, onTogglePin, row })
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
  const [hidden, setHidden] = useState({})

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
    const all = [...(data?.pinned || []), ...(data?.recents || [])]
      .filter(row => !hidden[durableId(row)])
      .map(row => {
        const override = pendingPin[durableId(row)]

        return typeof override === 'boolean' ? { ...row, pinned: override } : row
      })

    all.sort((a, b) => Number(b.last_active || 0) - Number(a.last_active || 0))

    return { pinned: all.filter(row => row.pinned), recents: all.filter(row => !row.pinned) }
  }, [data, hidden, pendingPin])

  const open = useCallback(row => {
    if (!row?.id) return

    host.openSession(row.id, row.profile ? { profile: row.profile } : {})
  }, [])

  const refresh = useCallback(() => {
    setBust(value => value + 1)
    queryClient.invalidateQueries({ queryKey: QUERY_KEY })
  }, [queryClient])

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
      refresh()
    },
    [refresh]
  )

  const archive = useCallback(
    row => {
      const id = row?.id
      if (!id) return

      const key = durableId(row)

      // Raden lämnar listan direkt; en misslyckad arkivering tar tillbaka den.
      setHidden(current => ({ ...current, [key]: true }))

      try {
        // Arkiverad rad ska inte ligga kvar som pinnad i sidomenyns pin-store.
        host.sessions.pin(id, false)
      } catch {
        /* pin-storen är lokal; ett fel här får inte stoppa arkiveringen */
      }

      Promise.resolve(host.request('session.archive', { archived: true, session_id: id, ...profileArg(row) }))
        .then(() => {
          host.notify?.({ durationMs: 2_000, kind: 'success', message: 'Sessionen arkiverad' })
          refresh()
        })
        .catch(error => {
          setHidden(current => {
            const copy = { ...current }
            delete copy[key]

            return copy
          })
          host.notifyError?.(error, 'Kunde inte arkivera sessionen')
        })
    },
    [refresh]
  )

  const moveToProject = useCallback((row, project) => {
    if (!row?.id || !project?.cwd) return

    Promise.resolve(
      host.request('session.workspace.move', {
        cwd: project.cwd,
        session_key: row.id,
        ...profileArg(row)
      })
    )
      .then(() => {
        host.notify?.({ durationMs: 2_500, kind: 'success', message: `Flyttad till ${project.label}` })
      })
      .catch(error => {
        const detail = `${error?.message || error}`
        const busy = /session_busy|busy/i.test(detail)

        host.notifyError?.(
          error,
          busy ? 'Sessionen arbetar just nu — flytta den när den är klar' : 'Kunde inte flytta sessionen'
        )
      })
  }, [])

  const retry = useCallback(() => {
    setBust(value => value + 1)
  }, [])

  const total = rows.pinned.length + rows.recents.length
  const loading = query.isLoading && !data

  const rowProps = {
    onArchive: archive,
    onMove: moveToProject,
    onOpen: open,
    onTogglePin: togglePin
  }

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
