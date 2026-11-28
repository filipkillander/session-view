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
 *
 * Fliken är `hideOnly`: ingen stängknapp. Den visas/döljs via zonens meny
 * eller den ⌘K-rad appen registrerar för varje hideOnly-flik, och kan alltid
 * tas tillbaka. Texterna följer appens språk via `ctx.i18n` (sv + en).
 *
 * Vyn kan filtreras på två oberoende axlar: plattformsfamilj (Discord, Mail,
 * Terminal, Verktyg, …) och cron-körningar. Cron hämtas aldrig i samma fönster
 * som konversationerna — de är hundratals per dygn och skulle tränga ut dem —
 * utan i en egen liten hämtning som bara slås på när användaren ber om den.
 */

import {
  Codicon,
  ContextMenu,
  ContextMenuCheckboxItem,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
  KEYBINDS_AREA,
  PALETTE_AREA,
  PANES_AREA,
  SIDEBAR_TRUNCATED_LEADING,
  SessionStatusDot,
  host,
  usePluginI18n,
  useQuery,
  useQueryClient
} from '@hermes/plugin-sdk'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { jsx, jsxs } from 'react/jsx-runtime'

const ID = 'all-sessions'

/** Hålls i takt med VERSION-filen; används av engångshealen nedan. */
const VERSION = '0.6.0'
/** Panelens registrerade id i värdens pane-register: `<plugin>:<pane>`. */
const PANE_ID = `${ID}:list`
const OPEN_ACTION = 'sessionview.open'
const QUERY_KEY = [ID, 'rows']

/** Hur många rader panelen hämtar. Backendens tak är 500. */
const ROW_LIMIT = 500

/**
 * Cron-körningar hämtas i ett eget, mindre fönster. De är hundratals per dygn
 * i en aktiv profil; i samma 500-radsfönster som konversationerna skulle de
 * tränga ut varje riktig tråd. Egen hämtning = listan är oförändrad tills
 * användaren slår på cron, och då räcker 200 rader för att se vad som körts.
 */
const CRON_LIMIT = 200

/** Svaret panelen låtsas få när cron-hämtningen är avstängd. */
const EMPTY_PAYLOAD = { pinned: [], recents: [], errors: [], total: 0 }

/** Projektlistan är profil-scopad och ändras sällan: en kort cache räcker. */
const PROJECT_CACHE_TTL_MS = 60_000

/**
 * Listans vy-inställningar (filter + sortering) sparas per maskin, precis som
 * panelens synlighet. De hör till användarens arbetssätt, inte till sessionen.
 */
const VIEW_KEY = 'hermes.desktop.all-sessions.view.v1'

/**
 * `sources: null` betyder "alla plattformar". En lista är en allow-list av
 * plattformsfamiljer (se SOURCE_FAMILY), inte av råa käll-id:n — annars skulle
 * Terminal bli tre kryssrutor för cli, tui och local.
 */
const VIEW_DEFAULT = { cron: false, onlyToday: false, onlyUnread: false, sort: 'recent', sources: null }

/**
 * Källor som betyder samma yta för användaren. Familjen behåller ett känt
 * käll-id, så ikon, färg och etikett fungerar oförändrat.
 */
const SOURCE_FAMILY = {
  gui: 'desktop',
  local: 'cli',
  tui: 'cli'
}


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

const PLATFORM_ICONS = {
  acp: 'code',
  api_server: 'plug',
  a2a: 'broadcast',
  bot_room: 'organization',
  buzz: 'bell',
  chrome: 'globe',
  cli: 'terminal',
  codex: 'sparkle',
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
  subagent: 'git-branch',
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
  acp: '#a3e635',
  api_server: '#f472b6',
  a2a: '#22d3ee',
  bot_room: '#f0abfc',
  buzz: '#f9a8d4',
  chrome: '#60a5fa',
  cli: '#34d399',
  codex: '#e2e8f0',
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
  subagent: '#c4b5fd',
  telegram: '#37b3ea',
  tool: '#cbd5e1',
  tui: '#34d399',
  web: '#60a5fa',
  webhook: '#facc15',
  whatsapp: '#4ade80'
}

/**
 * Panelens egna texter, registrerade via `ctx.i18n.register`. `en` är basen
 * (används när appens språk saknar en sträng), `sv` är Filips språk.
 */
const MESSAGES = {
  en: {
    allPlatforms: 'All platforms',
    archive: 'Archive',
    archiveFailed: 'Could not archive the session',
    archived: 'Session archived',
    clearFilter: 'Clear filter',
    empty: 'No sessions yet.',
    filterCron: 'Show cron runs',
    filterHint: 'Right-click for filters and sorting',
    filterToday: 'Today only',
    filterUnread: 'Unread only',
    loadError: 'Could not read the sessions',
    moveBusy: 'This session is working right now. Move it when it finishes.',
    moveFailed: 'Could not move the session',
    moveLoading: 'Loading projects…',
    moveNoProjects: 'No other projects',
    moveToProject: 'Move to project',
    moved: label => `Moved to ${label}`,
    noMatches: 'No sessions match the filter.',
    noPlatforms: 'No platforms in the list',
    now: 'now',
    openTab: 'Open in new tab',
    openWindow: 'Open in its own window',
    pin: 'Pin',
    pinAction: title => `Pin ${title}`,
    pinned: 'Pinned',
    pinFailed: 'Could not pin the session',
    platform: {
      acp: 'ACP',
      api_server: 'API',
      a2a: 'A2A',
      bot_room: 'Bot room',
      buzz: 'Buzz',
      chrome: 'Chrome',
      cli: 'Terminal',
      codex: 'Codex',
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
      subagent: 'Subagent',
      telegram: 'Telegram',
      tool: 'Tools',
      tui: 'Terminal',
      web: 'Web',
      webhook: 'Webhook',
      whatsapp: 'WhatsApp'
    },
    platforms: 'Platforms',
    platformsCount: count => `${count} platforms`,
    profilesError: count => `${count} profile(s) could not be read`,
    recents: 'Recent',
    refresh: 'Refresh',
    refreshLabel: 'Refresh the list',
    sort: 'Sort',
    sortOldest: 'Oldest first',
    sortRecent: 'Newest first',
    sortUnread: 'Unread first',
    tab: 'SessionView',
    title: 'SessionView',
    today: 'Today',
    unread: 'Unread',
    unpin: 'Unpin',
    unpinAction: title => `Unpin ${title}`,
    unpinFailed: 'Could not unpin the session',
    untitled: 'Untitled session',
    working: 'Working'
  },
  sv: {
    allPlatforms: 'Alla plattformar',
    archive: 'Arkivera',
    archiveFailed: 'Kunde inte arkivera sessionen',
    archived: 'Sessionen arkiverad',
    clearFilter: 'Rensa filter',
    empty: 'Inga sessioner än.',
    filterCron: 'Visa cron-körningar',
    filterHint: 'Högerklicka för filter och sortering',
    filterToday: 'Visa endast i dag',
    filterUnread: 'Visa endast oläst',
    loadError: 'Kunde inte läsa sessionerna',
    moveBusy: 'Sessionen arbetar just nu. Flytta den när den är klar.',
    moveFailed: 'Kunde inte flytta sessionen',
    moveLoading: 'Läser projekt…',
    moveNoProjects: 'Inga andra projekt',
    moveToProject: 'Flytta till projekt',
    moved: label => `Flyttad till ${label}`,
    noMatches: 'Inga sessioner matchar filtret.',
    noPlatforms: 'Inga plattformar i listan',
    now: 'nu',
    openTab: 'Öppna i ny flik',
    openWindow: 'Öppna i eget fönster',
    pin: 'Pinna',
    pinAction: title => `Pinna ${title}`,
    pinned: 'Pinnade',
    pinFailed: 'Kunde inte pinna sessionen',
    platform: {
      acp: 'ACP',
      api_server: 'API',
      a2a: 'A2A',
      bot_room: 'Botrum',
      buzz: 'Buzz',
      chrome: 'Chrome',
      cli: 'Terminal',
      codex: 'Codex',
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
      subagent: 'Underagent',
      telegram: 'Telegram',
      tool: 'Verktyg',
      tui: 'Terminal',
      web: 'Web',
      webhook: 'Webhook',
      whatsapp: 'WhatsApp'
    },
    platforms: 'Plattformar',
    platformsCount: count => `${count} plattformar`,
    profilesError: count => `${count} profil(er) kunde inte läsas`,
    recents: 'Senaste',
    refresh: 'Uppdatera',
    refreshLabel: 'Uppdatera listan',
    sort: 'Sortera',
    sortOldest: 'Äldsta först',
    sortRecent: 'Senaste först',
    sortUnread: 'Olästa först',
    tab: 'SessionView',
    title: 'SessionView',
    today: 'I dag',
    unread: 'Olästa',
    unpin: 'Avpinna',
    unpinAction: title => `Avpinna ${title}`,
    unpinFailed: 'Kunde inte avpinna sessionen',
    untitled: 'Namnlös session',
    working: 'Arbetar'
  }
}

let _ctx = null
const _projectCache = new Map()

/** Modulnivå-översättare för handlers (icke-reaktiv; React använder hooken). */
function tr(key, ...args) {
  return _ctx?.i18n?.t ? _ctx.i18n.t(key, ...args) : key
}

// ── formattering ───────────────────────────────────────────────────────────

/** Sidomenyns egen ålderstext: "nu", "5m", "3h", "2d". Sekunder in. */
function formatAge(seconds, nowLabel) {
  const delta = Date.now() - Number(seconds || 0) * 1000

  if (!Number.isFinite(delta) || delta < 60_000) return nowLabel

  const minutes = Math.floor(delta / 60_000)
  if (minutes < 60) return `${minutes}m`

  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h`

  const days = Math.floor(hours / 24)
  if (days < 30) return `${days}d`

  return `${Math.floor(days / 30)}mån`
}

function titleOf(row, t) {
  const title = typeof row?.title === 'string' ? row.title.trim() : ''
  if (title) return title

  const preview = typeof row?.preview === 'string' ? row.preview.replace(/\s+/g, ' ').trim() : ''
  if (preview) return preview

  return t('untitled')
}

function profileLabel(profile) {
  const key = String(profile || 'default').toLowerCase()

  return PROFILE_LABELS[key] || key.charAt(0).toUpperCase() + key.slice(1)
}

/** Handoff-radens `source` blir lokal efter handoffen — visa ursprunget då. */
function platformOf(row) {
  return String(row?.handoff_platform || row?.source || '').toLowerCase()
}

function platformLabel(source, t) {
  if (!source) return t('platform.desktop')

  const key = `platform.${source}`
  const known = t(key)
  if (known !== key) return known

  const words = source.replace(/_/g, ' ')

  return words.charAt(0).toUpperCase() + words.slice(1)
}

function platformColor(source) {
  return PLATFORM_COLORS[source] || null
}

/**
 * Plattformsfamiljen en rad hör till: `tui` och `local` är Terminal, `gui` är
 * Desktop. Filtret arbetar på familjer, så en plattform blir en kryssruta.
 */
function familyOf(row) {
  const source = platformOf(row) || 'desktop'

  return SOURCE_FAMILY[source] || source
}

function durableId(row) {
  return row?._lineage_root_id || row?.id || ''
}

/** "Lumi · Discord · 2h" — agenten, plattformen och senaste aktivitet. */
function noteFor(row, t) {
  const bits = [
    profileLabel(row?.profile),
    platformLabel(platformOf(row), t),
    formatAge(row?.last_active, t('now'))
  ]
  if (row?.is_active) bits.push(t('working'))
  return bits.join(' · ')
}

// ── vy: filter och sortering ───────────────────────────────────────────────

/** Läser sparade vy-inställningar; okänd eller trasig data faller tillbaka. */
function readView() {
  try {
    const raw = window.localStorage.getItem(VIEW_KEY)
    const saved = raw ? JSON.parse(raw) : null

    return {
      cron: saved?.cron === true,
      onlyToday: saved?.onlyToday === true,
      onlyUnread: saved?.onlyUnread === true,
      sort: saved?.sort === 'oldest' || saved?.sort === 'unread' ? saved.sort : VIEW_DEFAULT.sort,
      sources: Array.isArray(saved?.sources) ? uniqueSources(saved.sources) : null
    }
  } catch {
    return { ...VIEW_DEFAULT }
  }
}

/** Städar en sparad plattformslista: kända id:n, utan dubbletter, med tak. */
function uniqueSources(list) {
  const seen = new Set()
  const clean = []

  for (const item of list) {
    const id = typeof item === 'string' ? item.trim().toLowerCase() : ''

    if (id && !seen.has(id) && clean.length < 24) {
      seen.add(id)
      clean.push(id)
    }
  }

  return clean
}

function writeView(view) {
  try {
    window.localStorage.setItem(VIEW_KEY, JSON.stringify(view))
  } catch {
    /* lagringen kan vara otillgänglig; vyn gäller då bara den här sessionen */
  }
}

/** En rad räknas som "i dag" när dess senaste aktivitet är dagens datum, lokalt. */
function isToday(seconds) {
  const stamp = Number(seconds || 0) * 1000
  if (!Number.isFinite(stamp) || stamp <= 0) return false

  const then = new Date(stamp)
  const now = new Date()

  return (
    then.getFullYear() === now.getFullYear() &&
    then.getMonth() === now.getMonth() &&
    then.getDate() === now.getDate()
  )
}

function isFiltering(view) {
  return Boolean(view?.onlyToday || view?.onlyUnread || Array.isArray(view?.sources))
}

function hasCustomView(view) {
  return (
    isFiltering(view) ||
    view?.cron === true ||
    (view?.sort && view.sort !== VIEW_DEFAULT.sort)
  )
}

function sortRows(rows, sort) {
  const byActivity = (a, b) => Number(b.last_active || 0) - Number(a.last_active || 0)

  if (sort === 'oldest') {
    return [...rows].sort((a, b) => Number(a.last_active || 0) - Number(b.last_active || 0))
  }

  if (sort === 'unread') {
    // Olästa först, därefter nyaste aktivitet — en oläst rad tappar aldrig sin plats
    // till en läst rad bara för att den är nyare.
    return [...rows].sort(
      (a, b) => Number(Boolean(b.unread)) - Number(Boolean(a.unread)) || byActivity(a, b)
    )
  }

  return [...rows].sort(byActivity)
}

/** Filter + sortering i en funktion så panelen och testerna delar samma regel. */
function applyView(rows, view) {
  let visible = rows

  // Plattformsfiltret är en allow-list på familjer. En tom lista är ett
  // giltigt (och tomt) val — panelen visar då "Inga sessioner matchar filtret."
  if (Array.isArray(view?.sources)) {
    const allowed = new Set(view.sources)
    visible = visible.filter(row => allowed.has(familyOf(row)))
  }

  if (view?.onlyUnread) visible = visible.filter(row => row?.unread === true)
  if (view?.onlyToday) visible = visible.filter(row => isToday(row?.last_active))

  return sortRows(visible, view?.sort)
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

// ── profilens projekt ──────────────────────────────────────────────────────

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

// ── identitet ──────────────────────────────────────────────────────────────

/** Panelens märke: tre rader med en pinnad överst. Ärver textfärgen. */
function PluginMark({ className }) {
  return jsx('svg', {
    'aria-hidden': 'true',
    className,
    fill: 'none',
    viewBox: '0 0 16 16',
    children: [
      jsx('circle', { cx: 2.4, cy: 4, fill: 'currentColor', r: 1.5 }),
      jsx('rect', { fill: 'currentColor', height: 1.7, rx: 0.85, width: 9.6, x: 5.4, y: 3.15 }),
      jsx('circle', { cx: 2.4, cy: 8, fill: 'currentColor', opacity: 0.55, r: 1.1 }),
      jsx('rect', { fill: 'currentColor', height: 1.7, opacity: 0.72, rx: 0.85, width: 9.6, x: 5.4, y: 7.15 }),
      jsx('circle', { cx: 2.4, cy: 12, fill: 'currentColor', opacity: 0.35, r: 1.1 }),
      jsx('rect', { fill: 'currentColor', height: 1.7, opacity: 0.48, rx: 0.85, width: 9.6, x: 5.4, y: 11.15 })
    ]
  })
}

/** Flikens etikett — läses om vid språkbyte, till skillnad från `title`. */
function PaneTabTitle() {
  const t = usePluginI18n(ID)

  return jsxs('span', {
    className: 'flex min-w-0 items-center gap-1',
    children: [
      jsx(PluginMark, { className: 'size-3 shrink-0 opacity-80' }),
      jsx('span', { className: 'truncate', children: t('tab') })
    ]
  })
}

// ── komponenter ────────────────────────────────────────────────────────────

/** Ett kryss framför det val som gäller; samma tecken som appens egna menyer. */
function CheckMark() {
  return jsx(Codicon, { name: 'check', size: '0.75rem' })
}

/**
 * Listans vy-meny: två filter och tre sorteringar. Menyn ligger på panelhuvudet
 * och på båda sektionsrubrikerna, så ett högerklick var som helst på listans
 * rubriker öppnar den. Valen sparas per maskin.
 */
function ViewMenu({ families, onChange, onClear, onToggleFamily, t, view }) {
  const sortItem = (id, label) =>
    jsx(
      ContextMenuItem,
      {
        onSelect: () => onChange({ sort: id }),
        children: jsxs('span', {
          className: 'flex items-center gap-1.5',
          children: [
            jsx('span', {
              className: 'grid w-3.5 shrink-0 place-items-center',
              children: view.sort === id ? jsx(CheckMark, {}) : null
            }),
            jsx('span', { children: label })
          ]
        })
      },
      id
    )

  /**
   * Ett kryss per plattformsfamilj. Antalet till höger är hur många rader
   * familjen bidrar med, så man ser vad ett kryss tar bort innan man klickar.
   */
  const familyItem = family =>
    jsx(
      ContextMenuCheckboxItem,
      {
        checked: view.sources === null || view.sources.includes(family.id),
        onCheckedChange: () => onToggleFamily(family.id),
        children: jsxs('span', {
          className: 'flex w-full items-center justify-between gap-3',
          children: [
            jsx('span', { className: 'truncate', children: family.label }),
            jsx('span', {
              className: 'shrink-0 text-[0.6875rem] text-(--ui-text-quaternary)',
              children: String(family.count)
            })
          ]
        })
      },
      family.id
    )

  return jsxs(ContextMenuContent, {
    className: 'w-60',
    children: [
      jsx(ContextMenuCheckboxItem, {
        checked: Boolean(view.onlyUnread),
        onCheckedChange: value => onChange({ onlyUnread: value === true }),
        children: t('filterUnread')
      }),
      jsx(ContextMenuCheckboxItem, {
        checked: Boolean(view.onlyToday),
        onCheckedChange: value => onChange({ onlyToday: value === true }),
        children: t('filterToday')
      }),
      jsx(ContextMenuCheckboxItem, {
        checked: view.cron === true,
        onCheckedChange: value => onChange({ cron: value === true }),
        children: t('filterCron')
      }),
      jsx(ContextMenuSeparator, {}),
      jsxs(ContextMenuSub, {
        children: [
          jsx(ContextMenuSubTrigger, {
            children: jsxs('span', {
              className: 'flex items-center gap-2',
              children: [
                jsx(Codicon, { name: 'filter', size: '0.8125rem' }),
                jsx('span', { children: t('platforms') })
              ]
            })
          }),
          jsx(ContextMenuSubContent, {
            className: 'w-52',
            children: [
              jsx(ContextMenuItem, {
                disabled: view.sources === null,
                onSelect: () => onChange({ sources: null }),
                children: jsxs('span', {
                  className: 'flex items-center gap-1.5',
                  children: [
                    jsx('span', {
                      className: 'grid w-3.5 shrink-0 place-items-center',
                      children: view.sources === null ? jsx(CheckMark, {}) : null
                    }),
                    jsx('span', { children: t('allPlatforms') })
                  ]
                })
              }),
              jsx(ContextMenuSeparator, {}),
              families.length
                ? families.map(familyItem)
                : jsx(ContextMenuItem, { disabled: true, children: t('noPlatforms') })
            ]
          })
        ]
      }),
      jsx(ContextMenuSeparator, {}),
      jsxs(ContextMenuSub, {
        children: [
          jsx(ContextMenuSubTrigger, {
            children: jsxs('span', {
              className: 'flex items-center gap-2',
              children: [
                jsx(Codicon, { name: 'sort-precedence', size: '0.8125rem' }),
                jsx('span', { children: t('sort') })
              ]
            })
          }),
          jsx(ContextMenuSubContent, {
            className: 'w-48',
            children: [
              sortItem('recent', t('sortRecent')),
              sortItem('oldest', t('sortOldest')),
              sortItem('unread', t('sortUnread'))
            ]
          })
        ]
      }),
      jsx(ContextMenuSeparator, {}),
      jsx(ContextMenuItem, {
        disabled: !hasCustomView(view),
        onSelect: onClear,
        children: jsxs('span', {
          className: 'flex items-center gap-2',
          children: [
            jsx(Codicon, { name: 'clear-all', size: '0.8125rem' }),
            jsx('span', { children: t('clearFilter') })
          ]
        })
      })
    ]
  })
}

function SectionLabel({ children, count, families, onChange, onClear, onToggleFamily, t, view }) {
  return jsxs(ContextMenu, {
    children: [
      jsx(ContextMenuTrigger, {
        asChild: true,
        children: jsxs('div', {
          className:
            'flex shrink-0 cursor-default items-center gap-1.5 rounded-[4px] px-2 pb-1 pt-3 leading-none hover:bg-(--ui-control-hover-background)',
          title: t('filterHint'),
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
                  className:
                    'shrink-0 text-[0.6875rem] font-medium text-(--ui-text-quaternary)',
                  children: String(count)
                })
              : null
          ]
        })
      }),
      jsx(ViewMenu, { families, onChange, onClear, onToggleFamily, t, view })
    ]
  })
}

/** Projektraderna i radmenyns undermeny. Montera bara när menyn är öppen. */
function MoveToProjectItems({ onMove, row, t }) {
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
    return jsx(ContextMenuItem, { disabled: true, children: t('moveLoading') })
  }

  if (!state.projects.length) {
    return jsx(ContextMenuItem, { disabled: true, children: t('moveNoProjects') })
  }

  return jsxs('div', {
    children: state.projects.map(project =>
      jsx(ContextMenuItem, { onSelect: () => onMove(row, project), children: project.label }, project.id)
    )
  })
}

function SessionMenu({ onArchive, onMove, onOpen, onTogglePin, row, t }) {
  const pinned = Boolean(row.pinned)

  return jsxs(ContextMenuContent, {
    className: 'w-52',
    children: [
      jsx(ContextMenuItem, {
        onSelect: () => onOpen(row, 'tab'),
        children: jsxs('span', {
          className: 'flex items-center gap-2',
          children: [
            jsx(Codicon, { name: 'link-external', size: '0.8125rem' }),
            jsx('span', { children: t('openTab') })
          ]
        })
      }),
      jsx(ContextMenuItem, {
        onSelect: () => onOpen(row, 'window'),
        children: jsxs('span', {
          className: 'flex items-center gap-2',
          children: [
            jsx(Codicon, { name: 'open-preview', size: '0.8125rem' }),
            jsx('span', { children: t('openWindow') })
          ]
        })
      }),
      jsx(ContextMenuSeparator, {}),
      jsx(ContextMenuItem, {
        onSelect: () => onTogglePin(row),
        children: jsxs('span', {
          className: 'flex items-center gap-2',
          children: [
            jsx(Codicon, { name: pinned ? 'pinned' : 'pin', size: '0.8125rem' }),
            jsx('span', { children: pinned ? t('unpin') : t('pin') })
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
                jsx('span', { children: t('moveToProject') })
              ]
            })
          }),
          jsx(ContextMenuSubContent, {
            className: 'w-48',
            children: jsx(MoveToProjectItems, { onMove, row, t })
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
            jsx('span', { children: t('archive') })
          ]
        })
      })
    ]
  })
}

function SessionRow({ onArchive, onMove, onOpen, onTogglePin, row, t }) {
  const pinned = Boolean(row.pinned)
  const unread = row?.unread === true
  const source = platformOf(row)
  const icon = PLATFORM_ICONS[source] || 'comment'
  const color = platformColor(source)
  const title = titleOf(row, t)
  const note = noteFor(row, t)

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
              className: `flex w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-[6px] py-1 pl-2 text-left hover:bg-(--ui-control-hover-background) ${pinned ? 'pr-2' : 'pr-6'}`,
              title: `${title}\n${note}`,
              onClick: event =>
                onOpen(row, event.metaKey || event.ctrlKey ? 'tab' : 'in-place'),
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
                      className: 'grid size-4 place-items-center',
                      style: color ? { color } : undefined,
                      children: jsx(Codicon, { name: icon, size: '0.9375rem' })
                    })
                  ]
                }),
                jsxs('span', {
                  className: 'min-w-0 flex-1 self-center',
                  children: [
                    jsx('span', {
                      className: `block truncate text-[0.8125rem] ${unread ? 'font-medium text-foreground' : 'text-(--ui-text-secondary)'} group-hover/row:text-foreground ${SIDEBAR_TRUNCATED_LEADING}`,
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
            // Pinnade rader bär ingen pin-knapp: sektionen säger redan att de är
            // pinnade, och den kolliderade med långa titlar. Avpinna finns kvar
            // i radmenyn. Opinnade rader behåller hover-knappen för snabb pinning.
            pinned
              ? null
              : jsx('button', {
                  type: 'button',
                  'aria-label': t('pinAction', title),
                  title: t('pin'),
                  className:
                    'absolute right-1 top-1/2 grid size-5 -translate-y-1/2 place-items-center rounded-[4px] text-(--ui-text-tertiary) opacity-0 hover:bg-(--ui-control-hover-background) group-hover/row:opacity-100',
                  onClick: event => {
                    event.preventDefault()
                    event.stopPropagation()
                    onTogglePin(row)
                  },
                  children: jsx(Codicon, { name: 'pin', size: '0.75rem' })
                })
          ]
        })
      }),
      jsx(SessionMenu, { onArchive, onMove, onOpen, onTogglePin, row, t })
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
  const t = usePluginI18n(ID)
  const queryClient = useQueryClient()
  const [bust, setBust] = useState(0)
  const [pendingPin, setPendingPin] = useState({})
  const [hidden, setHidden] = useState({})
  // Vyn läses en gång per montering: filtren hör till maskinen, inte sessionen.
  const [view, setViewState] = useState(readView())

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

  // Cron-körningarna har en egen hämtning: de får aldrig tränga ut
  // konversationerna ur 500-radsfönstret ovan. Den kör bara när vyn ber om
  // cron, och fönstret är medvetet mindre (CRON_LIMIT).
  const wantsCron = view.cron === true

  const cronQuery = useQuery({
    queryKey: [...QUERY_KEY, 'cron', bust],
    queryFn: () =>
      wantsCron
        ? _ctx.rest(`/sessions?limit=${CRON_LIMIT}&sources=cron${bust ? '&fresh=1' : ''}`)
        : Promise.resolve(EMPTY_PAYLOAD),
    enabled: wantsCron,
    staleTime: 10_000,
    refetchInterval: 20_000,
    refetchOnWindowFocus: true
  })

  const data = query.data || null
  const errors = Array.isArray(data?.errors) ? data.errors : []

  // Alla hämtade rader, utan vy-filter: pinnade överstyrningar och arkiverade
  // rader tillämpas här, en gång. Dubbletter slås bort på rad-id, så en
  // kronrad som även råkat ligga i huvudfönstret aldrig renderas två gånger.
  const allRows = useMemo(() => {
    const seen = new Set()
    const merged = []

    for (const payload of [data, wantsCron ? cronQuery.data : null]) {
      for (const row of [...(payload?.pinned || []), ...(payload?.recents || [])]) {
        const id = String(row?.id || '')

        if (!id || seen.has(id)) continue
        seen.add(id)

        const override = pendingPin[durableId(row)]
        merged.push(typeof override === 'boolean' ? { ...row, pinned: override } : row)
      }
    }

    return merged.filter(row => !hidden[durableId(row)])
  }, [cronQuery.data, data, hidden, pendingPin, wantsCron])

  const rows = useMemo(() => {
    const visible = applyView(allRows, view)

    return {
      all: allRows.length,
      pinned: visible.filter(row => row.pinned),
      recents: visible.filter(row => !row.pinned)
    }
  }, [allRows, view])

  /**
   * Plattformarna som faktiskt finns i listan, med antal rader var. Menyn
   * bygger sitt kryss-lista härifrån, så den kan aldrig erbjuda en plattform
   * som inte finns — och cron dyker upp först när cron-hämtningen är på.
   */
  const families = useMemo(() => {
    const counts = new Map()

    for (const row of allRows) {
      const id = familyOf(row)
      counts.set(id, (counts.get(id) || 0) + 1)
    }

    return [...counts.entries()]
      .map(([id, count]) => ({ count, id, label: platformLabel(id, t) }))
      .sort((a, b) => a.label.localeCompare(b.label, 'sv'))
  }, [allRows, t])

  const open = useCallback((row, intent = 'in-place') => {
    if (!row?.id) return

    host.openSession(row.id, {
      ...(row.profile ? { profile: row.profile } : {}),
      intent,
    })
  }, [])

  const refresh = useCallback(() => {
    setBust(value => value + 1)
    queryClient.invalidateQueries({ queryKey: QUERY_KEY })
  }, [queryClient])

  // Vyändringen gäller direkt och sparas per maskin. Den läses från lagringen
  // som bas, så två snabba val i rad aldrig tappar det första.
  const setView = useCallback(patch => {
    const next = { ...readView(), ...patch }
    writeView(next)
    setViewState(next)
  }, [])

  const clearView = useCallback(() => setView(VIEW_DEFAULT), [setView])

  /**
   * Ett kryss i plattformslistan. Från "alla plattformar" materialiseras hela
   * listan minus det man klickar bort — ett enda kryss blir då ett riktigt
   * undantag i stället för att tysta filtret. Från en egen lista läggs eller
   * tas familjen bort som vanligt.
   */
  const toggleFamily = useCallback(
    id => {
      const current = readView()
      const base = Array.isArray(current.sources)
        ? current.sources
        : families.map(family => family.id)

      setView({
        sources: base.includes(id) ? base.filter(item => item !== id) : [...base, id]
      })
    },
    [families, setView]
  )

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
        host.notifyError?.(error, next ? tr('pinFailed') : tr('unpinFailed'))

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
          host.notify?.({ durationMs: 2_000, kind: 'success', message: tr('archived') })
          refresh()
        })
        .catch(error => {
          setHidden(current => {
            const copy = { ...current }
            delete copy[key]

            return copy
          })
          host.notifyError?.(error, tr('archiveFailed'))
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
        host.notify?.({ durationMs: 2_500, kind: 'success', message: tr('moved', project.label) })
      })
      .catch(error => {
        const detail = `${error?.message || error}`
        const busy = /session_busy|busy/i.test(detail)

        host.notifyError?.(error, busy ? tr('moveBusy') : tr('moveFailed'))
      })
  }, [])

  const retry = useCallback(() => {
    setBust(value => value + 1)
  }, [])

  const total = rows.pinned.length + rows.recents.length
  const loading = query.isLoading && !data
  const filtering = isFiltering(view)
  const platformFilterLabel =
    view.sources === null
      ? null
      : view.sources.length > 2
        ? t('platformsCount', view.sources.length)
        : view.sources.length
          ? view.sources.map(id => platformLabel(id, t)).join(', ')
          : t('noPlatforms')
  const filterLabel = [
    platformFilterLabel,
    view.onlyUnread ? t('unread') : null,
    view.onlyToday ? t('today') : null
  ]
    .filter(Boolean)
    .join(' · ')

  const rowProps = {
    families,
    onArchive: archive,
    onChange: setView,
    onClear: clearView,
    onMove: moveToProject,
    onOpen: open,
    onToggleFamily: toggleFamily,
    onTogglePin: togglePin,
    t,
    view
  }

  return jsxs('div', {
    className: 'flex h-full min-h-0 flex-col text-sm',
    children: [
      jsxs('div', {
        className: 'flex shrink-0 items-center justify-between gap-2 px-2 pb-1 pt-2',
        children: [
          jsxs(ContextMenu, {
            children: [
              jsx(ContextMenuTrigger, {
                asChild: true,
                children: jsxs('div', {
                  className:
                    'flex min-w-0 cursor-default items-center gap-1.5 rounded-[4px] pr-1 hover:bg-(--ui-control-hover-background)',
                  title: t('filterHint'),
                  children: [
                    jsx(PluginMark, { className: 'size-3.5 shrink-0 text-(--theme-primary)' }),
                    jsx('span', {
                      className: 'truncate text-[0.75rem] font-medium text-(--ui-text-secondary)',
                      children: t('title')
                    }),
                    data
                      ? jsx('span', {
                          className: 'shrink-0 text-[0.6875rem] text-(--ui-text-quaternary)',
                          children: filtering ? `${total}/${rows.all}` : String(total)
                        })
                      : null,
                    // Aktivt filter syns i huvudet och släpps med ett klick;
                    // samma val finns i högerklicksmenyn.
                    filtering
                      ? jsx('button', {
                          type: 'button',
                          'aria-label': t('clearFilter'),
                          title: t('clearFilter'),
                          className:
                            'flex min-w-0 shrink items-center gap-1 rounded-full border border-(--ui-stroke-secondary) px-1.5 py-0.5 text-[0.625rem] leading-none text-(--ui-text-tertiary) hover:text-foreground',
                          onClick: clearView,
                          children: [
                            jsx(Codicon, { name: 'filter', size: '0.625rem' }),
                            jsx('span', { className: 'truncate', children: filterLabel })
                          ]
                        })
                      : null
                  ]
                })
              }),
              jsx(ViewMenu, {
                families,
                onChange: setView,
                onClear: clearView,
                onToggleFamily: toggleFamily,
                t,
                view
              })
            ]
          }),
          jsx('button', {
            type: 'button',
            'aria-label': t('refreshLabel'),
            title: t('refresh'),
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
                    children: t('loadError')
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
                children: t('profilesError', errors.length)
              })
            : null,
          rows.pinned.length
            ? jsxs('div', {
                children: [
                  jsx(SectionLabel, {
                    children: t('pinned'),
                    count: rows.pinned.length,
                    families,
                    onChange: setView,
                    onClear: clearView,
                    onToggleFamily: toggleFamily,
                    t,
                    view
                  }),
                  rows.pinned.map(row => jsx(SessionRow, { row, ...rowProps }, durableId(row)))
                ]
              })
            : null,
          rows.recents.length
            ? jsxs('div', {
                children: [
                  jsx(SectionLabel, {
                    children: t('recents'),
                    count: rows.recents.length,
                    families,
                    onChange: setView,
                    onClear: clearView,
                    onToggleFamily: toggleFamily,
                    t,
                    view
                  }),
                  rows.recents.map(row => jsx(SessionRow, { row, ...rowProps }, durableId(row)))
                ]
              })
            : null,
          data && !total && !errors.length
            ? jsxs('div', {
                className: 'px-2 pt-3 text-[0.75rem] text-(--ui-text-quaternary)',
                children: [
                  jsx('div', { children: filtering ? t('noMatches') : t('empty') }),
                  filtering
                    ? jsx('button', {
                        type: 'button',
                        className:
                          'mt-1 rounded-[4px] text-[0.6875rem] text-(--theme-primary) hover:underline',
                        onClick: clearView,
                        children: t('clearFilter')
                      })
                    : null
                ]
              })
            : null
        ]
      })
    ]
  })
}

/**
 * Visa panelen på ett uttryckligt användarkommando. `revealPane` rensar både en
 * sparad stängning och en sparad hideOnly-döljning, fäller upp zonen och
 * adopterar panelen igen — samma dörr appens egna flikkommandon använder.
 * Panelen kan därför aldrig bli permanent osynlig på en maskin.
 */
function revealPane() {
  if (typeof host?.revealPane === 'function') {
    host.revealPane(PANE_ID)
  }
}

/**
 * Engångsheal per pluginversion: första gången en ny version laddas visar
 * panelen sig själv. En sparad hideOnly-döljning från en tidigare installation
 * kan därför inte lämna fliken borta efter en uppdatering, samtidigt som en
 * döljning användaren gör efteråt respekteras tills nästa version.
 */
const REVEAL_ONCE_KEY = 'hermes.desktop.all-sessions.revealOnce.v2'

/** Försök på olika tider i stället för ett enda: vid uppstart registreras
 *  panelen innan layouten hunnit adoptera den, så ett tidigt `revealPane` kan
 *  träffa ett tomt träd. Ett enda försök kunde då bränna versionflaggan och
 *  lämna fliken borta hela sessionen. */
const REVEAL_ATTEMPTS_MS = [400, 1_500, 4_000]

function revealOnceForVersion() {
  try {
    if (window.localStorage.getItem(REVEAL_ONCE_KEY) === VERSION) {
      return
    }

    window.localStorage.setItem(REVEAL_ONCE_KEY, VERSION)
  } catch {
    // Lagringen kan vara otillgänglig; då hoppar vi över healen i stället för
    // att visa fliken vid varje start.
    return
  }

  for (const delay of REVEAL_ATTEMPTS_MS) setTimeout(revealPane, delay)
}

export default {
  id: 'all-sessions',
  name: 'SessionView',
  defaultEnabled: true,
  register(ctx) {
    _ctx = ctx

    // Panelens egna strängar; appens aktiva språk väljer bundle.
    ctx.i18n?.register(MESSAGES)

    revealOnceForVersion()


    const label = () => (_ctx?.i18n?.t ? _ctx.i18n.t('tab') : 'All')
    const longTitle = () => (_ctx?.i18n?.t ? _ctx.i18n.t('title') : 'All sessions')

    ctx.register({
      id: 'list',
      area: PANES_AREA,
      // `title` läses vid registreringen (zonmenyns visa/dölj-rad och ⌘K-raden
      // "Visa <title>"); fliken själv renderar `tabTitle` med kort etikett.
      title: longTitle(),
      data: {
        placement: 'left',
        // Följer sidomenyns kollaps i smala fönster i stället för att bli kvar.
        collapsible: true,
        // Ingen stängknapp: fliken visas/döljs (zonens meny + appens ⌘K-rad
        // för hideOnly-flikar) och kan alltid tas tillbaka.
        hideOnly: true,
        width: '300px',
        minWidth: '240px',
        tabTitle: () => jsx(PaneTabTitle, {}),
        tabTitleText: label
      },
      render: () => jsx(Pane, {})
    })

    // Tangentbord och kommandopalett: samma dörr som zonmenyns visa/dölj.
    // Fliken är hideOnly och kan döljas på en maskin; kommandot tar alltid
    // tillbaka den. `action` ger ⌘K-raden appens live-kombo som ledtråd.
    ctx.register({
      id: 'open',
      area: KEYBINDS_AREA,
      data: {
        id: OPEN_ACTION,
        category: 'view',
        label: 'SessionView',
        defaults: ['mod+shift+e'],
        run: revealPane
      }
    })

    ctx.register({
      id: 'open-command',
      area: PALETTE_AREA,
      data: {
        id: 'sessionview.open-command',
        label: 'SessionView',
        action: OPEN_ACTION,
        keywords: ['session', 'sessions', 'sessioner', 'panel', 'lista', 'list'],
        run: revealPane
      }
    })

    ctx.onDispose(() => {
      _ctx = null
    })
  }
}
