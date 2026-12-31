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
 *
 * Varje rad visar vad sessionen GÖR, inte bara när den rördes: en levande tur
 * (`session.active_list` för den egna gatewayn, och turens lease på disk för
 * alla profiler) blir `Arbetar`, en tyst tur blir `Tyst 4m`, och ett öppet
 * blockerspår blir `Svar krävs`. Kort och underagenter som hör till sessionen
 * räknas på rad 3. Sessioner som väntar på ett svar ligger i en egen sektion
 * överst ("Behöver dig") i stället för att drunkna i Senaste.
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
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { jsx, jsxs } from 'react/jsx-runtime'

const ID = 'session-view'

/** Panelens registrerade id i värdens pane-register: `<plugin>:<pane>`. */
const PANE_ID = `${ID}:list`
const OPEN_ACTION = 'sessionview.open'
const QUERY_KEY = [ID, 'rows']

/**
 * Hur många rader panelen hämtar per svar. Backendens tak är 500.
 *
 * 500 rader var 264 KB JSON per poll, och plugin-värden läser sitt svar en byte
 * i taget på en obuffrad pipe: en så stor rad kunde ta minuter under GIL-tryck
 * och gav 504:or. Panelen frågar därför om ett fönster och hämtar fler rader i
 * egna, lika små sidor med "Visa fler" — backendens `rows`-parameter skär bara
 * det som skickas, aldrig det som räknas, och pinnade rader följer alltid med.
 *
 * Taket är satt av pipe-bufferten, inte av läsarens tålamod: barnets stdout är
 * en 16 KB pipe (`lsof` på plugin-host-barnet), så ett svar som ryms i den
 * skrivs klart utan att skrivaren någonsin blockerar. 50 rader är mätt till
 * 10 540 B body och 13 533 B frame — under bufferten med marginal. Ett större
 * svar får barnet att blockera i `write()`, och om föräldern hinner ge upp
 * (60 s) finns ingen kvar som tömmer röret: då står plugin-hosten still för
 * alla plugins tills den dör.
 */
const ROW_WINDOW = 50
const ROW_LIMIT = 500

/**
 * Fönstret är dimensionerat för ROW_WINDOW recents *plus* PINNED_BUDGET pinnade
 * rader. `rows` kapar aldrig pinnade rader, så varje pinnad rad utöver budgeten
 * tas från recents i stället (`pageRows`): summan — och därmed svarets storlek —
 * står stilla även när antalet pinnade växer. MIN_PAGE_WINDOW är golvet, så en
 * extremt stor pin-lista ger fler klick men aldrig ett tomt svar.
 */
const PINNED_BUDGET = 12
const MIN_PAGE_WINDOW = 10

/**
 * Cron-körningar hämtas i ett eget, mindre fönster. De är hundratals per dygn
 * i en aktiv profil; i samma 500-radsfönster som konversationerna skulle de
 * tränga ut varje riktig tråd. Egen hämtning = listan är oförändrad tills
 * användaren slår på cron, och då räcker 200 rader för att se vad som körts.
 */
const CRON_LIMIT = 200

/** Svaret panelen låtsas få när cron-hämtningen är avstängd. */
const EMPTY_PAYLOAD = { pinned: [], recents: [], errors: [], total: 0 }

/**
 * Backendens kompakta svarsform (se `encode_payload` i dashboard/plugin_api.py).
 *
 * Raderna kommer som positionella arrayer med en kolumnrad som huvud: 503 rader
 * med 18 fältnamn var kostade 113 KB rena namn, och en obuffrad läsartråd i
 * plugin-värden betalar det en byte i taget. Formen vecklas ut här, en gång, så
 * resten av panelen ser precis samma radobjekt som förut. Ett svar i den gamla
 * formen (en backend som inte känner `wire=2`) går rakt igenom — panelen kan
 * därför aldrig bli tom av att halvorna uppdateras vid olika tillfällen.
 */
const WIRE_VERSION = 2

const FLAG_PINNED = 1
const FLAG_UNREAD = 2
const FLAG_ACTIVE = 4
const KANBAN_BITS = 10
const KANBAN_MASK = (1 << KANBAN_BITS) - 1

function decodeRow(row, at) {
  if (!Array.isArray(row)) return {}

  const value = key => row[at[key]]
  const flags = Number(value('f') || 0)
  const kanban = Number(value('k') || 0)
  const title = typeof value('t') === 'string' ? value('t') : ''
  const preview = typeof value('v') === 'string' ? value('v') : ''

  return {
    id: String(value('i') || ''),
    title: title || null,
    preview: preview || null,
    profile: value('p') || 'default',
    source: value('s') || null,
    handoff_platform: value('h') || null,
    handoff_state: null,
    _lineage_root_id: value('l') || null,
    // Gren-relationen: följer bara med från en backend som känner wire-kolumnerna
    // (n/b/r); en äldre backend ger tomma värden och då ritas ingen nästning.
    parent_session_id: value('n') || null,
    _branched_from: value('b') || null,
    _reset_from: value('r') || null,
    // Revisionen som namnbytets fence skickar; saknas den (äldre backend) är
    // den 0 och då får servern svara med sitt nuvarande värde.
    runtime_revision: Number(value('x') || 0),
    last_active: Number(value('a') || 0),
    started_at: 0,
    message_count: Number(value('m') || 0),
    pinned: (flags & FLAG_PINNED) === FLAG_PINNED,
    unread: (flags & FLAG_UNREAD) === FLAG_UNREAD,
    is_active: (flags & FLAG_ACTIVE) === FLAG_ACTIVE,
    archived: false,
    kanban: {
      open: kanban & KANBAN_MASK,
      running: (kanban >> KANBAN_BITS) & KANBAN_MASK,
      waiting: (kanban >> (KANBAN_BITS * 2)) & KANBAN_MASK
    },
    turn: value('u') || null,
    subagents: Number(value('g') || 0)
  }
}

function decodePayload(payload) {
  if (!payload || payload.v !== WIRE_VERSION || !Array.isArray(payload.c)) return payload

  const at = {}
  payload.c.forEach((key, position) => {
    at[key] = position
  })

  const decode = list => (Array.isArray(list) ? list.map(row => decodeRow(row, at)) : [])

  return {
    ...payload,
    pinned: decode(payload.pinned),
    recents: decode(payload.recents),
    count: Number(payload.count || 0),
    recents_total: Number(payload.recents_total || 0),
    has_more: payload.has_more === true
  }
}

/**
 * Hämtar sessionslistan i den kompakta formen och vecklar ut den. Varje anrop
 * (poll, cron, städning) går genom den här, så en halv uppdatering aldrig kan
 * lämna en väg kvar på den stora formen.
 */
function fetchSessions(query) {
  return Promise.resolve(_ctx.rest(`/sessions?${query}&wire=${WIRE_VERSION}`)).then(decodePayload)
}

/**
 * Frågan för nästa sida: nästa offset, men alltid samma `rows`-tak som pollen.
 * Sidorna får aldrig växa, för då är de tillbaka över plugin-hostens pipe.
 * `rows` är den aktiva vyns fönster (`pageRows`), så en växande pin-lista tar
 * plats från recents i stället för att göra svaret större.
 * Ren funktion, så gränsen kan testas utan att rendera panelen.
 */
function pageQuery(offset, wantsCron, rows = ROW_WINDOW) {
  return (
    `limit=${wantsCron ? CRON_LIMIT : ROW_LIMIT}&offset=${offset}` +
    `&rows=${rows}${wantsCron ? '&sources=cron' : ''}&fresh=1`
  )
}

/** Hur många recents ett svar får be om, givet hur många pinnade rader som
 *  följer med i samma svar utan att `rows` rör dem. */
function pageRows(pinnedCount) {
  const pinned = Number(pinnedCount)
  const extra = Number.isFinite(pinned) ? Math.max(0, pinned - PINNED_BUDGET) : 0

  return Math.max(MIN_PAGE_WINDOW, ROW_WINDOW - extra)
}

/** Vyernas `limit`: cron hämtas i ett mindre fönster än huvudlistan, så deras
 *  sista sida ligger på olika offset. */
function viewLimit(wantsCron) {
  return wantsCron ? CRON_LIMIT : ROW_LIMIT
}

/**
 * Sidläget är nyckat per vy, inte per panel.
 *
 * Huvudlistan och cron-listan är två egna frågor med egna `limit`-fönster. En
 * gemensam `nextOffset` lät den ena vyns sidor flytta den andras startpunkt —
 * efter en huvud-sida (offset 100) började första cron-sidan på 100, så
 * cron-raderna 50–99 hämtades aldrig — och en gemensam `extraPages` lade
 * cron-sidorna kvar i den sammanslagna listan när vyn byttes. En nyckel per vy
 * gör båda omöjliga, och en vy som man byter tillbaka till har kvar sina sidor.
 */
const PAGING_EMPTY = {}

function pagingView(paging, wantsCron) {
  const view = paging && paging[wantsCron ? 'cron' : 'main']

  return view && Array.isArray(view.pages) ? view : { nextOffset: null, pages: [] }
}

/** Var vyns nästa sida börjar: efter de rader vyns egen poll faktiskt gav. */
function pagingNext(paging, wantsCron, pollRecents) {
  const view = pagingView(paging, wantsCron)

  if (typeof view.nextOffset === 'number') return view.nextOffset

  return Math.max(0, Number(pollRecents) || 0)
}

/** Lägger en hämtad sida i den vys fack som *bad* om den. */
function pagingAdd(paging, wantsCron, page, nextOffset) {
  const view = pagingView(paging, wantsCron)

  return {
    ...PAGING_EMPTY,
    ...(paging || {}),
    [wantsCron ? 'cron' : 'main']: {
      nextOffset: Math.max(0, Number(nextOffset) || 0),
      pages: [...view.pages, page]
    }
  }
}

/**
 * Svaren panelen får slå ihop: huvudlistans poll och dess sidor, plus
 * cron-listans poll och sidor bara när vyn ber om cron. Pinnade rader följer
 * med i varje svar, så listan är komplett även utan sidorna.
 */
function pagingPayloads(paging, data, cronData, wantsCron) {
  const payloads = [data, ...pagingView(paging, false).pages]

  return wantsCron ? [...payloads, cronData, ...pagingView(paging, true).pages] : payloads
}

/**
 * Hur många rader vyn har kvar att hämta: vyns egen `recents_total` minus de
 * *unika* id:n som redan laddats ur samma vy.
 *
 * Sidorna kan överlappa — listan skiftar när en session får aktivitet — och en
 * dubblett får aldrig räknas som ny data. Gjorde den det stannade knappen med en
 * ofullständig lista som såg fullständig ut.
 */
function pagingRemaining(payload, pages) {
  const total = Math.max(0, Number(payload?.recents_total) || 0)
  const seen = new Set()

  for (const list of [payload?.recents, ...(pages || []).map(page => page?.recents)]) {
    for (const row of Array.isArray(list) ? list : []) {
      const id = String(row?.id || '')

      if (id) seen.add(id)
    }
  }

  return Math.max(0, total - seen.size)
}


/**
 * Städningen (bulk-arkivering) sveper listan i sidor i stället för att bara
 * titta på det som råkar synas: annars skulle "30 dagar" arkivera 200 av 585
 * cron-körningar utan att säga det. Taket håller ett svep bounded även om
 * listan växer; panelen säger till när taket nåddes.
 */
const CLEANUP_PAGE = 50
const CLEANUP_MAX_PAGES = 120

/** Projektlistan är profil-scopad och ändras sällan: en kort cache räcker. */
const PROJECT_CACHE_TTL_MS = 60_000

/**
 * Sessionsstatus. `session.active_list` är gatewayns egen sanning om vilka
 * turer som lever just nu (den svarar `waiting` när ett kort väntar på ett
 * svar). Den pollas oftare än listan eftersom en fråga som väntar på Filip
 * ska synas inom några sekunder, inte efter en halv minut.
 */
const LIVE_POLL_MS = 8_000

/** Appens egen tystnadströskel (`SESSION_WATCHDOG_TIMEOUT_MS`): 5 minuter. */
const STALL_SECONDS = 300

/** Svaret panelen låtsas få när den levande hämtningen inte kan köras. */
const EMPTY_LIVE = new Map()

/**
 * Listans vy-inställningar (filter + sortering) sparas per maskin, precis som
 * panelens synlighet. De hör till användarens arbetssätt, inte till sessionen.
 */
const VIEW_KEY = 'hermes.desktop.session-view.view.v1'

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
    ageMonth: 'mo',
    attention: 'Needs you',
    attentionHint: 'Waiting for your answer or decision',
    branch: 'Branch chat',
    branched: 'Branch created',
    branchFailed: 'Could not branch the chat',
    clearFilter: 'Clear filter',
    cleanupArchive: 'Archive',
    cleanupCancel: 'Cancel',
    cleanupCapped: 'The scan stopped at its ceiling, so a few older ones may remain.',
    cleanupCategory: 'Archive a category',
    cleanupCategoryKanban: 'Kanban',
    cleanupCategoryNone: 'Nothing to archive by category',
    cleanupConfirmCategory: (count, label) =>
      `Archive ${count} ${label} session${count === 1 ? '' : 's'}?`,
    cleanupConfirmCron: (count, window) =>
      `Archive ${count} cron run${count === 1 ? '' : 's'} from ${window}?`,
    cleanupConfirmEmpty: count =>
      `Archive ${count} empty session${count === 1 ? '' : 's'} that were started but never got a message?`,
    cleanupCounting: label => `Counting ${label}…`,
    cleanupCountingPages: (pages, rows) => `${pages} page(s), ${rows} row(s)`,
    cleanupCronMonth: 'Archive cron from 30 days',
    cleanupCronToday: 'Archive cron from today',
    cleanupCronWeek: 'Archive cron from 7 days',
    cleanupDone: count => `${count} session${count === 1 ? '' : 's'} archived`,
    cleanupEmpty: 'Archive empty sessions',
    cleanupError: 'The cleanup stopped.',
    cleanupFailed: count => `${count} could not be archived`,
    cleanupKeeps: 'Messages are kept; the row leaves the list. Pinned sessions and sessions with a live turn are never archived.',
    cleanupNone: 'Nothing to archive.',
    cleanupRunning: (done, total) => `Archiving ${done}/${total}…`,
    empty: 'No sessions yet.',
    filterCron: 'Show cron runs',
    filterHint: 'Right-click for filters and sorting',
    filterToday: 'Today only',
    filterUnread: 'Unread only',
    flagAnswer: 'Answer needed',
    flagQuiet: age => `Quiet ${age}`,
    focusedHint: 'The session open in this window',
    loadError: 'Could not read the sessions',
    moveBusy: 'This session is working right now. Move it when it finishes.',
    moveFailed: 'Could not move the session',
    moveLoading: 'Loading projects…',
    moveNoProjects: 'No other projects',
    moveToProject: 'Move to project',
    moved: label => `Moved to ${label}`,
    noMatches: 'No sessions match the filter.',
    showMore: count => `Show ${count} more`,
    showMoreHint: count => `${count} older session(s) are not in the list yet`,
    noPlatforms: 'No platforms in the list',
    now: 'now',
    onlyPlatform: label => `Show only ${label}`,
    rename: 'Rename…',
    renameFailed: 'Could not rename the chat',
    renamed: 'Chat renamed',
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
    kanbanCards: count => `${count} card${count === 1 ? '' : 's'}`,
    kanbanWaiting: count => `${count} card${count === 1 ? '' : 's'} waiting on you`,
    sort: 'Sort',
    sortOldest: 'Oldest first',
    sortRecent: 'Newest first',
    sortUnread: 'Unread first',
    subagents: count => `${count} agent${count === 1 ? '' : 's'}`,
    tab: 'SessionView',
    title: 'SessionView',
    today: 'Today',
    unread: 'Unread',
    unpin: 'Unpin',
    unpinAction: title => `Unpin ${title}`,
    unpinFailed: 'Could not unpin the session',
    untitled: 'Untitled session',
    windowMonth: 'the last 30 days',
    windowToday: 'today',
    windowWeek: 'the last 7 days',
    working: 'Working'
  },
  sv: {
    allPlatforms: 'Alla plattformar',
    archive: 'Arkivera',
    archiveFailed: 'Kunde inte arkivera sessionen',
    archived: 'Sessionen arkiverad',
    ageMonth: 'mån',
    attention: 'Behöver dig',
    attentionHint: 'Väntar på ditt svar eller beslut',
    branch: 'Förgrena chatten',
    branched: 'Gren skapad',
    branchFailed: 'Kunde inte förgrena chatten',
    clearFilter: 'Rensa filter',
    cleanupArchive: 'Arkivera',
    cleanupCancel: 'Avbryt',
    cleanupCapped: 'Sökningen stannade vid taket, så några äldre kan återstå.',
    cleanupCategory: 'Arkivera en kategori',
    cleanupCategoryKanban: 'Kanban',
    cleanupCategoryNone: 'Inget att arkivera per kategori',
    cleanupConfirmCategory: (count, label) =>
      `Arkivera ${count} ${label}-${count === 1 ? 'session' : 'sessioner'}?`,
    cleanupConfirmCron: (count, window) =>
      `Arkivera ${count} ${count === 1 ? 'cron-körning' : 'cron-körningar'} från ${window}?`,
    cleanupConfirmEmpty: count =>
      `Arkivera ${count} ${count === 1 ? 'tom session' : 'tomma sessioner'} som startats men aldrig fick ett meddelande?`,
    cleanupCounting: label => `Räknar ${label}…`,
    cleanupCountingPages: (pages, rows) => `${pages} sidor, ${rows} rader`,
    cleanupCronMonth: 'Arkivera cron från 30 dagar',
    cleanupCronToday: 'Arkivera cron från i dag',
    cleanupCronWeek: 'Arkivera cron från 7 dagar',
    cleanupDone: count => `${count} ${count === 1 ? 'session' : 'sessioner'} arkiverade`,
    cleanupEmpty: 'Arkivera tomma sessioner',
    cleanupError: 'Städningen stannade.',
    cleanupFailed: count => `${count} kunde inte arkiveras`,
    cleanupKeeps: 'Meddelandena sparas, raden lämnar listan. Pinnade sessioner och sessioner med en pågående tur arkiveras aldrig.',
    cleanupNone: 'Inget att arkivera.',
    cleanupRunning: (done, total) => `Arkiverar ${done}/${total}…`,
    empty: 'Inga sessioner än.',
    filterCron: 'Visa cron-körningar',
    filterHint: 'Högerklicka för filter och sortering',
    filterToday: 'Visa endast i dag',
    filterUnread: 'Visa endast oläst',
    flagAnswer: 'Svar krävs',
    flagQuiet: age => `Tyst ${age}`,
    focusedHint: 'Sessionen du har öppen i fönstret',
    loadError: 'Kunde inte läsa sessionerna',
    moveBusy: 'Sessionen arbetar just nu. Flytta den när den är klar.',
    moveFailed: 'Kunde inte flytta sessionen',
    moveLoading: 'Läser projekt…',
    moveNoProjects: 'Inga andra projekt',
    moveToProject: 'Flytta till projekt',
    moved: label => `Flyttad till ${label}`,
    noMatches: 'Inga sessioner matchar filtret.',
    showMore: count => `Visa ${count} fler`,
    showMoreHint: count => `${count} äldre session(er) finns ännu inte i listan`,
    noPlatforms: 'Inga plattformar i listan',
    now: 'nu',
    onlyPlatform: label => `Visa bara ${label}`,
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
    rename: 'Byt namn…',
    renameFailed: 'Kunde inte byta namn',
    renamed: 'Namnet ändrat',
    refresh: 'Uppdatera',
    refreshLabel: 'Uppdatera listan',
    kanbanCards: count => `${count} kort`,
    kanbanWaiting: count => `${count} kort väntar`,
    sort: 'Sortera',
    sortOldest: 'Äldsta först',
    sortRecent: 'Senaste först',
    sortUnread: 'Olästa först',
    subagents: count => `${count} ${count === 1 ? 'agent' : 'agenter'}`,
    tab: 'SessionView',
    title: 'SessionView',
    today: 'I dag',
    unread: 'Olästa',
    unpin: 'Avpinna',
    unpinAction: title => `Avpinna ${title}`,
    unpinFailed: 'Kunde inte avpinna sessionen',
    untitled: 'Namnlös session',
    windowMonth: 'de senaste 30 dagarna',
    windowToday: 'i dag',
    windowWeek: 'de senaste 7 dagarna',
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
function formatAge(seconds, nowLabel, t) {
  const delta = Date.now() - Number(seconds || 0) * 1000

  if (!Number.isFinite(delta) || delta < 60_000) return nowLabel

  const minutes = Math.floor(delta / 60_000)
  if (minutes < 60) return `${minutes}m`

  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h`

  const days = Math.floor(hours / 24)
  if (days < 30) return `${days}d`

  return `${Math.floor(days / 30)}${t('ageMonth')}`
}

function titleOf(row, t) {
  const title = typeof row?.title === 'string' ? row.title.trim() : ''
  if (title) return title

  const preview = typeof row?.preview === 'string' ? row.preview.replace(/\s+/g, ' ').trim() : ''
  if (preview) return preview

  return t('untitled')
}

function profileLabel(profile) {
  // Ingen kuraterad namnlista: profilnamnen är användarens egna, och en
  // hårdkodad tabell gissar fel hos alla andra användare. Versal + resten räcker.
  const key = String(profile || 'default').toLowerCase()

  return key.charAt(0).toUpperCase() + key.slice(1)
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

// ── fokus: sessionen som är öppen i det här fönstret ────────────────────────

/**
 * Appen håller den fokuserade sessionen i `host.state.focusedStoredSessionId`
 * (och den körande sessionen i `activeSessionId`; äldre builds har bara den).
 * Läses vid modulladdning: atomen finns när pluginmodulen evalueras, och en
 * build utan den ska bara ge en panel utan markering — aldrig en krasch.
 */
const FOCUSED_ATOM = host?.state?.focusedStoredSessionId || host?.state?.activeSessionId || null

function readFocusedSessionId() {
  try {
    if (typeof FOCUSED_ATOM?.get !== 'function') return null

    const value = FOCUSED_ATOM.get()

    return typeof value === 'string' && value ? value : null
  } catch {
    return null
  }
}

/** Följer fokus-atomen. `listen` är appens egen väg; `subscribe` är reserven. */
function useFocusedSessionId() {
  const [id, setId] = useState(readFocusedSessionId)

  useEffect(() => {
    let alive = true
    const update = () => {
      const next = readFocusedSessionId()
      if (alive) setId(next)
    }

    update()

    let stop = null

    try {
      if (typeof FOCUSED_ATOM?.listen === 'function') stop = FOCUSED_ATOM.listen(update)
      else if (typeof FOCUSED_ATOM?.subscribe === 'function') stop = FOCUSED_ATOM.subscribe(update)
    } catch {
      stop = null
    }

    return () => {
      alive = false
      if (typeof stop === 'function') stop()
    }
  }, [])

  return id
}

/** Raden är den fokuserade sessionen, även när raden är en gren av tråden. */
function isFocusedRow(row, focusedId) {
  if (!focusedId) return false

  return String(row?.id || '') === focusedId || String(durableId(row) || '') === focusedId
}

/** "Lumi · Discord · 2h" — agenten, plattformen och senaste aktivitet. */
function noteFor(row, t) {
  return [
    profileLabel(row?.profile),
    platformLabel(platformOf(row), t),
    formatAge(row?.last_active, t('now'), t)
  ].join(' · ')
}

// ── status: vad sessionen gör just nu ──────────────────────────────────────

/**
 * `session.active_list` → Map<lagrat sessions-id, {lastActive, status}>.
 * Gatewayn svarar bara för de turer som lever i den här processen, så ett tomt
 * svar är normalt: resten av listan faller då tillbaka på turens lease på disk.
 */
function normalizeLive(payload) {
  const map = new Map()
  const sessions = Array.isArray(payload?.sessions) ? payload.sessions : []

  for (const item of sessions) {
    const id = String(item?.session_key || item?.id || '').trim()
    const status = typeof item?.status === 'string' ? item.status : ''
    if (!id || !status) continue

    map.set(id, { lastActive: Number(item?.last_active || 0), status })
  }

  return map
}

/** Sekunder sedan radens senaste aktivitet. */
function ageSeconds(row, nowMs = Date.now()) {
  const stamp = Number(row?.last_active || 0)
  if (!Number.isFinite(stamp) || stamp <= 0) return 0

  return Math.max(0, nowMs / 1000 - stamp)
}

/**
 * Radens tillstånd: `waiting`, `working`, `stalled` eller null.
 *
 * Ordningen är medveten. Det levande svaret väger tyngst — bara det vet att ett
 * kort står och väntar på ett svar. Annars gäller turens lease (som backend
 * läser för ALLA profiler, inte bara den här gatewayn). Sist: en tur som varit
 * tyst i fem minuter kallas tyst, samma ord som appens egen prick använder.
 */
function statusOf(row, live, nowMs = Date.now()) {
  const id = String(row?.id || '')
  const hit = live?.get?.(id) || live?.get?.(durableId(row)) || null
  const liveStatus = hit?.status === 'starting' ? 'working' : hit?.status

  // Gatewayn vet bäst: den ser den pågående turen och en fråga som håller den.
  // Ett långt verktygsanrop skriver inget nytt meddelande, så tystnaden får
  // aldrig nedgradera ett svar som faktiskt säger `working`.
  if (liveStatus === 'waiting' || liveStatus === 'working') return liveStatus

  let status = row?.turn === 'working' || row?.turn === 'stalled' ? row.turn : null
  if (status === 'working' && ageSeconds(row, nowMs) >= STALL_SECONDS) status = 'stalled'

  return status
}

/** Sessionen behöver ett svar: en blockerad fråga, eller ett kort som väntar. */
function needsAnswer(row, status) {
  return status === 'waiting' || Number(row?.kanban?.waiting || 0) > 0
}

/**
 * Förälderraden en gren hör under, eller null för en rot.
 *
 * `/new` och den dagliga rotationen bär `parent_session_id` för släktskapet men
 * sätter `_reset_from`: de är nya samtal, inte grenar. En riktig `/branch`
 * skriver `_branched_from`. Underagenter är aldrig grenar i listan.
 */
function branchParentOf(row) {
  if (!row) return null
  if (row.source === 'subagent' || row.is_internal_child === true) return null
  if (String(row._reset_from || '').trim()) return null

  const branched = String(row._branched_from || '').trim()
  if (branched) return branched

  return String(row.parent_session_id || '').trim() || null
}

/**
 * Raderna i sina tre sektioner, med grenar indragna under sin förälder.
 *
 * En gren är alltid under förälder-chatten: föräldern bestämmer sektionen, så
 * en pinnad förälder bär sina grenar i Pinnade och en gren som väntar på svar
 * lyfter hela trädet till "Behöver dig" i stället för att rivas loss från sin
 * förälder. Trädet sorteras som en enhet efter sin friskaste aktivitet, så en
 * ny gren lyfter hela grenen och inte bara sin egen rad.
 *
 * En cykel i förälderlänkarna (trasig data) bryts: den raden blir rot.
 */
function groupRows(rows, view, live) {
  const decorated = applyView(rows, view).map(row => ({ row, status: statusOf(row, live) }))
  const byId = new Map()

  for (const item of decorated) {
    const id = String(item.row?.id || '')
    if (id) byId.set(id, item)
  }

  // Barn per förälder, men bara när föräldern finns i samma lista. En gren vars
  // förälder ligger utanför fönstret (eller är filtrerad) ritas som rot.
  const childrenByParent = new Map()
  const attached = new Set()

  for (const item of decorated) {
    const id = String(item.row?.id || '')
    const parentId = branchParentOf(item.row)
    if (!id || !parentId || parentId === id || !byId.has(parentId)) continue

    const trail = new Set([id])
    let cursor = parentId
    let cyclic = false

    while (cursor) {
      if (trail.has(cursor)) {
        cyclic = true
        break
      }
      trail.add(cursor)
      cursor = branchParentOf(byId.get(cursor)?.row)
    }

    if (cyclic) continue

    const siblings = childrenByParent.get(parentId) || []
    siblings.push(item)
    childrenByParent.set(parentId, siblings)
    attached.add(id)
  }

  const sort = view?.sort || VIEW_DEFAULT.sort
  const facts = new Map()

  const measure = item => {
    const id = String(item.row?.id || '')
    const known = facts.get(id)
    if (known) return known

    const active = Number(item.row?.last_active || 0)
    const fact = {
      newest: active,
      oldest: active,
      unread: item.row?.unread === true,
      waiting: needsAnswer(item.row, item.status)
    }

    facts.set(id, fact)

    for (const child of childrenByParent.get(id) || []) {
      const below = measure(child)
      fact.newest = Math.max(fact.newest, below.newest)
      fact.oldest = Math.min(fact.oldest, below.oldest)
      fact.unread = fact.unread || below.unread
      fact.waiting = fact.waiting || below.waiting
    }

    return fact
  }

  const roots = decorated.filter(item => !attached.has(String(item.row?.id || '')))
  roots.forEach(measure)

  const rank = item =>
    facts.get(String(item.row?.id || '')) || { newest: 0, oldest: 0, unread: false, waiting: false }

  const ordered = [...roots].sort((left, right) => {
    const a = rank(left)
    const b = rank(right)

    if (sort === 'oldest') return a.oldest - b.oldest
    if (sort === 'unread') return Number(b.unread) - Number(a.unread) || b.newest - a.newest

    return b.newest - a.newest
  })

  const attention = []
  const pinned = []
  const recents = []

  for (const root of ordered) {
    const entries = []

    const walk = (item, depth) => {
      entries.push({ ...item, depth, rootRow: root.row })

      for (const child of childrenByParent.get(String(item.row?.id || '')) || []) {
        walk(child, depth + 1)
      }
    }

    walk(root, 0)

    const fact = rank(root)
    if (fact.waiting) attention.push(...entries)
    else if (root.row.pinned) pinned.push(...entries)
    else recents.push(...entries)
  }

  return { all: rows.length, attention, pinned, recents, total: decorated.length }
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

/**
 * Sektionerna går att fälla ihop. `Pinned` kan bli lång i en profil med många
 * pinnade sessioner, och då vill man kunna komma åt `Recent` utan att scrolla.
 * Tillståndet sparas per maskin, som vyn: det är en layoutvana, inte data.
 */
const COLLAPSED_KEY = 'hermes.desktop.session-view.collapsed.v1'

function readCollapsed() {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(COLLAPSED_KEY) || '{}')

    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

function writeCollapsed(next) {
  try {
    window.localStorage.setItem(COLLAPSED_KEY, JSON.stringify(next))
  } catch {
    /* lagringen kan vara otillgänglig; fällningen gäller då bara den här sessionen */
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

// ── städning: bulk-arkivering ──────────────────────────────────────────────

/** Sekundgräns för städfönstren. "I dag" betyder lokal midnatt, inte 24 h. */
function cleanupCutoff(windowId) {
  const now = new Date()

  if (windowId === 'today') {
    return new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime() / 1000
  }

  return now.getTime() / 1000 - (windowId === 'week' ? 7 : 30) * 86_400
}

function cleanupWindowLabel(windowId, t) {
  if (windowId === 'today') return t('windowToday')
  if (windowId === 'week') return t('windowWeek')

  return t('windowMonth')
}

/**
 * Har raden kanban-kort? Backend skickar `{open, running, waiting}`; ett tal
 * eller `true` förekommer bara i äldre svar och i testfixturer, så båda formerna
 * läses. `Number({...})` är NaN, vilket gjorde att kategorin Kanban aldrig
 * räknades.
 */
function hasKanban(row) {
  const kanban = row?.kanban
  if (kanban === true) return true
  if (typeof kanban === 'number') return kanban > 0
  if (!kanban || typeof kanban !== 'object') return false

  return Number(kanban.open || 0) + Number(kanban.running || 0) + Number(kanban.waiting || 0) > 0
}

/**
 * Får raden städas i ett svep? Tre saker utesluter den alltid: en session som
 * arbetar just nu (`is_active`), en session med en levande turn i
 * `session_turn_leases` (`turn` är `working` eller `stalled` — en körande
 * session kan vara tyst mer än fem minuter och är ändå igång), och en pinnad
 * session, som användaren uttryckligen har valt att behålla. Svepet arkiverar
 * aldrig eller avpinnar en pinnad rad.
 */
function cleanupEligible(row) {
  if (!row || row.is_active === true) return false
  if (row.pinned === true) return false
  if (row.turn) return false

  return true
}

/**
 * Vilka rader som får städas. En session som arbetar just nu lämnas alltid
 * utanför: att arkivera en pågående körning gömmer den under fötterna på sig
 * själv. Cron fönsterfiltreras på senaste aktivitet, tomma på meddelandecount.
 */
function cleanupTargets(rows, { category, kind, window: windowId }) {
  const cutoff = cleanupCutoff(windowId)

  return rows.filter(row => {
    if (!cleanupEligible(row)) return false
    if (kind === 'category') {
      // En kategori är antingen en källfamilj (cron, desktop, cli, discord,
      // photon, api, webhook …) eller de sessioner som har kanban-kort.
      // Kanban är ingen källa, det är ett tillstånd på raden.
      if (category === 'kanban') return hasKanban(row)

      return familyOf(row) === category
    }
    if (kind === 'cron') return row?.source === 'cron' && Number(row?.last_active || 0) >= cutoff

    return Number(row?.message_count || 0) === 0
  })
}

/** Etiketten för en städad kategori. Kanban är ingen källfamilj, så den har
 *  en egen sträng; allt annat läses ur plattformsetiketterna. */
function categoryLabel(category, t) {
  return category === 'kanban' ? t('cleanupCategoryKanban') : platformLabel(category, t)
}

/**
 * Kategorierna som går att arkivera i ett svep, med antal rader var. Byggs ur
 * listan som redan är hämtad, så menyn kan aldrig erbjuda en tom kategori.
 */
function cleanupCategories(rows, t) {
  const counts = new Map()

  for (const row of rows) {
    if (!cleanupEligible(row)) continue
    const id = familyOf(row)
    counts.set(id, (counts.get(id) || 0) + 1)
    if (hasKanban(row)) counts.set('kanban', (counts.get('kanban') || 0) + 1)
  }

  return [...counts.entries()]
    .map(([id, count]) => ({ count, id, label: categoryLabel(id, t) }))
    .sort((a, b) => a.label.localeCompare(b.label, 'sv'))
}

/**
 * Sveper hela session listan i sidor och returnerar varje rad en gång.
 * `minMessages: 0` tar med sessioner som startats utan ett enda meddelande —
 * det är dem "tomma sessioner" städar. Svepningen är bounded av
 * CLEANUP_MAX_PAGES och kan avbrytas genom att `isCancelled` svarar true.
 */
async function collectForCleanup({ includeCron, isCancelled, minMessages, onProgress, sources }) {
  const found = new Map()
  let pages = 0
  let total = 0

  while (pages < CLEANUP_MAX_PAGES) {
    const query =
      `limit=${CLEANUP_PAGE}&offset=${pages * CLEANUP_PAGE}` +
      `&min_messages=${minMessages}&fresh=1` +
      `${sources ? `&sources=${sources}` : ''}${includeCron ? '&include_cron=1' : ''}`
    const payload = await fetchSessions(query)

    if (isCancelled?.()) return { cancelled: true, pages, rows: [], total }

    const rows = [...(payload?.pinned || []), ...(payload?.recents || [])]
    total = Number(payload?.total || 0)

    for (const row of rows) if (row?.id) found.set(String(row.id), row)

    pages += 1
    onProgress?.({ pages, rows: found.size, total })

    if (rows.length < CLEANUP_PAGE) break
  }

  return { capped: pages >= CLEANUP_MAX_PAGES, pages, rows: [...found.values()], total }
}

/**
 * Arkiverar raderna en i taget. `request` skickas in, så panelen och testet
 * delar samma regel utan att gå via host-objektet. Ingen rad i svepet är pinnad
 * (`cleanupEligible` har redan uteslutit dem), så pin-storen rörs aldrig.
 */
async function archiveMany({ isCancelled, onProgress, request, rows }) {
  let failed = 0
  const archived = []

  for (let index = 0; index < rows.length; index += 1) {
    if (isCancelled?.()) break

    const row = rows[index]

    try {
      await request(row)
      archived.push(durableId(row) || String(row.id))
    } catch {
      failed += 1
    }

    onProgress?.({ done: index + 1, failed, total: rows.length })
  }

  return { archived, failed }
}

/**
 * Radmenyns "Visa bara X": en plattform, eller tillbaka till alla.
 * Returnerar nästa `sources`-värde så panelen bara behöver spara det.
 */
function onlyPlatformSources(row, view) {
  const family = familyOf(row)
  const current = Array.isArray(view?.sources) ? view.sources : null
  const already = current !== null && current.length === 1 && current[0] === family

  return already ? null : [family]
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
function ViewMenu({ categories, families, onChange, onCleanup, onClear, onToggleFamily, t, view }) {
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

  /** Städningens fyra poster. De öppnar en bekräftelse i panelen, aldrig direkt. */
  const cleanupItem = (label, action, id) =>
    jsx(
      ContextMenuItem,
      {
        onSelect: action,
        children: jsxs('span', {
          className: 'flex items-center gap-2',
          children: [
            jsx(Codicon, { name: 'trash', size: '0.8125rem' }),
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

  /** En arkiverbar kategori med sitt radantal, så man ser vad ett klick tar. */
  const categoryItem = category =>
    jsx(
      ContextMenuItem,
      {
        onSelect: () => onCleanup({ category: category.id, kind: 'category' }),
        children: jsxs('span', {
          className: 'flex w-full items-center justify-between gap-3',
          children: [
            jsx('span', { className: 'truncate', children: category.label }),
            jsx('span', {
              className: 'shrink-0 text-[0.6875rem] text-(--ui-text-quaternary)',
              children: String(category.count)
            })
          ]
        })
      },
      `cleanup-category-${category.id}`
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
      }),
      jsx(ContextMenuSeparator, {}),
      cleanupItem(t('cleanupCronToday'), () => onCleanup({ kind: 'cron', window: 'today' }), 'cleanup-today'),
      cleanupItem(t('cleanupCronWeek'), () => onCleanup({ kind: 'cron', window: 'week' }), 'cleanup-week'),
      cleanupItem(t('cleanupCronMonth'), () => onCleanup({ kind: 'cron', window: 'month' }), 'cleanup-month'),
      cleanupItem(t('cleanupEmpty'), () => onCleanup({ kind: 'empty' }), 'cleanup-empty'),
      jsx(ContextMenuSeparator, {}),
      jsxs(ContextMenuSub, {
        children: [
          jsx(ContextMenuSubTrigger, {
            children: jsxs('span', {
              className: 'flex items-center gap-2',
              children: [
                jsx(Codicon, { name: 'archive', size: '0.8125rem' }),
                jsx('span', { children: t('cleanupCategory') })
              ]
            })
          }),
          jsx(ContextMenuSubContent, {
            className: 'w-56',
            children: categories.length
              ? categories.map(categoryItem)
              : jsx(ContextMenuItem, { disabled: true, children: t('cleanupCategoryNone') })
          })
        ]
      })
    ]
  })
}

function SectionLabel({ categories, children, collapsed, count, families, onChange, onCleanup, onClear, onToggleCollapse, onToggleFamily, t, tone, view }) {
  // "Behöver dig" bär samma varma färg som radens etikett; övriga sektioner
  // använder temaaccenten som appens egna sektionsrubriker.
  const attention = tone === 'attention'

  return jsxs(ContextMenu, {
    children: [
      jsx(ContextMenuTrigger, {
        asChild: true,
        children: jsxs('div', {
          // Vänsterklick fäller sektionen, högerklick öppnar vyns meny — samma
          // uppdelning som appens egna sektionsrubriker.
          className:
            'flex shrink-0 cursor-default items-center gap-1.5 rounded-[4px] px-2 pb-1 pt-3 leading-none hover:bg-(--ui-control-hover-background)',
          onClick: onToggleCollapse,
          title: attention ? t('attentionHint') : t('filterHint'),
          children: [
            jsx(Codicon, {
              name: collapsed ? 'chevron-right' : 'chevron-down',
              size: '0.6875rem',
              className: 'shrink-0 text-(--ui-text-quaternary)'
            }),
            jsx('span', {
              'aria-hidden': 'true',
              className: `inline-block size-2 shrink-0 rounded-[1px] ${attention ? 'bg-amber-500' : 'bg-(--theme-primary)'}`
            }),
            jsx('span', {
              className: `min-w-0 truncate text-[0.64rem] font-semibold uppercase tracking-[0.16em] ${
                attention ? 'text-amber-600 dark:text-amber-400' : 'text-(--theme-primary)'
              }`,
              children
            }),
            typeof count === 'number'
              ? jsx('span', {
                  className: `shrink-0 text-[0.6875rem] font-medium ${
                    attention ? 'text-amber-600 dark:text-amber-400' : 'text-(--ui-text-quaternary)'
                  }`,
                  children: String(count)
                })
              : null
          ]
        })
      }),
      jsx(ViewMenu, { categories, families, onChange, onCleanup, onClear, onToggleFamily, t, view })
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

function SessionMenu({ onArchive, onBranch, onMove, onOnlyPlatform, onOpen, onRename, onTogglePin, onlyThis, pinRow, row, t }) {
  const pinnedRow = pinRow || row
  const pinned = Boolean(pinnedRow.pinned)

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
        onSelect: () => onBranch(row),
        children: jsxs('span', {
          className: 'flex items-center gap-2',
          children: [
            jsx(Codicon, { name: 'repo-forked', size: '0.8125rem' }),
            jsx('span', { children: t('branch') })
          ]
        })
      }),
      jsx(ContextMenuItem, {
        onSelect: () => onRename(row),
        children: jsxs('span', {
          className: 'flex items-center gap-2',
          children: [
            jsx(Codicon, { name: 'edit', size: '0.8125rem' }),
            jsx('span', { children: t('rename') })
          ]
        })
      }),
      jsx(ContextMenuItem, {
        onSelect: () => onOnlyPlatform(row),
        children: jsxs('span', {
          className: 'flex items-center gap-2',
          children: [
            jsx(Codicon, { name: 'filter', size: '0.8125rem' }),
            jsx('span', {
              children: onlyThis
                ? t('allPlatforms')
                : t('onlyPlatform', platformLabel(platformOf(row), t))
            })
          ]
        })
      }),
      jsx(ContextMenuSeparator, {}),
      jsx(ContextMenuItem, {
        onSelect: () => onTogglePin(pinnedRow),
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

/**
 * Radens tillstånd som en etikett. Pricken i listen är 6 px och säger samma sak
 * för den som redan kan färgspråket; den här etiketten säger det med ord, och
 * bara `Svar krävs` får en fylld, varm färg — det är det enda som kräver Filip.
 */
function StatusFlag({ row, status, t }) {
  if (status === 'waiting') {
    return jsx('span', {
      className:
        'shrink-0 rounded-full bg-amber-500 px-1.5 py-[1px] text-[0.5625rem] font-semibold leading-[1.5] text-amber-950',
      children: t('flagAnswer')
    })
  }

  if (status === 'working') {
    return jsxs('span', {
      className: 'flex shrink-0 items-center gap-0.5 rounded-full px-1.5 py-[1px] text-[0.5625rem] font-medium leading-[1.5]',
      // Temats accent, blandad med genomskinlighet, så etiketten följer valt
      // tema i stället för att låsa en färg som krockar med det.
      style: {
        backgroundColor: 'color-mix(in srgb, var(--theme-primary) 18%, transparent)',
        color: 'var(--theme-primary)'
      },
      children: [
        jsx('span', {
          'aria-hidden': 'true',
          className: 'grid shrink-0 place-items-center animate-spin',
          children: jsx(Codicon, { name: 'loading', size: '0.5rem' })
        }),
        jsx('span', { children: t('working') })
      ]
    })
  }

  if (status === 'stalled') {
    return jsx('span', {
      className:
        'shrink-0 rounded-full border border-(--ui-stroke-secondary) px-1.5 py-[1px] text-[0.5625rem] font-medium leading-[1.5] text-(--ui-text-tertiary)',
      children: t('flagQuiet', formatAge(row?.last_active, t('now'), t))
    })
  }

  return null
}

/** En räknare på radens tredje linje: kort eller underagenter. */
function CountFlag({ icon, label, title, tone }) {
  return jsxs('span', {
    title,
    className: `flex shrink-0 items-center gap-0.5 rounded-full border px-1 py-[1px] text-[0.5625rem] leading-[1.5] ${
      tone || 'border-(--ui-stroke-secondary) text-(--ui-text-quaternary)'
    }`,
    children: [
      jsx(Codicon, { name: icon, size: '0.5rem' }),
      jsx('span', { children: label })
    ]
  })
}

/**
 * Radens kopplingar: öppna kanban-kort som skapades från sessionen, och
 * underagenter som fortfarande arbetar åt den. Raden blir bara högre när det
 * faktiskt finns något att räkna.
 */
function RowCounts({ row, t }) {
  const cards = Number(row?.kanban?.open || 0)
  const waiting = Number(row?.kanban?.waiting || 0)
  const agents = Number(row?.subagents || 0)

  if (!cards && !agents) return null

  return jsxs('span', {
    className: 'mt-0.5 flex min-w-0 flex-wrap items-center gap-1',
    children: [
      cards
        ? jsx(
            CountFlag,
            {
              icon: 'project',
              label: waiting ? t('kanbanWaiting', waiting) : t('kanbanCards', cards),
              title: t('kanbanCards', cards),
              tone: waiting ? 'border-amber-500/60 text-amber-600 dark:text-amber-400' : null
            },
            'kanban'
          )
        : null,
      agents
        ? jsx(
            CountFlag,
            {
              icon: 'git-branch',
              label: t('subagents', agents),
              title: t('subagents', agents),
              tone: 'border-violet-400/50 text-violet-500 dark:text-violet-400'
            },
            'subagents'
          )
        : null
    ]
  })
}

function SessionRow({ depth = 0, focusedId, onArchive, onBranch, onMove, onOnlyPlatform, onOpen, onRename, onRenameCancel, onRenameChange, onRenameCommit, onTogglePin, renameValue, rootRow, row, status, t, view }) {
  // En gren hör till sin förälder: pin-statusen är trädets, så Pinnade bär
  // hela grenen och en pin-knapp på en gren pinner förälder-chatten.
  const pinRow = rootRow || row
  const pinned = Boolean(pinRow.pinned)
  const unread = row?.unread === true
  const focused = isFocusedRow(row, focusedId)
  const source = platformOf(row)
  const icon = PLATFORM_ICONS[source] || 'comment'
  const color = platformColor(source)
  const title = titleOf(row, t)
  const note = noteFor(row, t)
  const onlyThis =
    Array.isArray(view?.sources) &&
    view.sources.length === 1 &&
    view.sources[0] === familyOf(row)

  // Väntar sessionen på ett svar är raden varmtonad: etiketten säger det med
  // ord, tonen gör den synlig i en lista man scrollar förbi.
  const waiting = status === 'waiting'
  const stateHint =
    status === 'waiting'
      ? t('attentionHint')
      : status === 'working'
        ? t('working')
        : status === 'stalled'
          ? t('flagQuiet', formatAge(row?.last_active, t('now'), t))
          : null
  const tooltip = [title, note, stateHint, focused ? t('focusedHint') : null].filter(Boolean).join('\n')

  // Namnbyte från radmenyn: raden blir ett textfält på samma plats, så man ser
  // vad man döper om medan man skriver. Enter och klick utanför sparar, Escape
  // ångrar — och en titel som inte ändrats skickar inget anrop alls.
  if (renameValue !== null && renameValue !== undefined) {
    return jsx('div', {
      className: 'relative flex items-stretch',
      children: jsxs('div', {
        className: 'flex w-full min-w-0 items-center gap-1.5 rounded-[6px] py-1 pl-2 pr-2',
        children: [
          depth > 0
            ? jsx('span', {
                'aria-hidden': 'true',
                className: 'shrink-0 rounded-bl-[3px] border-b border-l border-(--ui-stroke-secondary)',
                style: { height: 10, marginLeft: (depth - 1) * 12, width: 7 }
              })
            : null,
          jsx('input', {
            autoFocus: true,
            'aria-label': t('rename'),
            'data-rename-input': row.id,
            className:
              'min-w-0 flex-1 rounded-[4px] border border-(--ui-stroke-secondary) bg-transparent px-1.5 py-0.5 text-[0.8125rem] text-foreground outline-none focus:border-(--theme-primary)',
            value: renameValue,
            onBlur: event => onRenameCommit(row, event.target.value),
            onChange: event => onRenameChange(event.target.value),
            onKeyDown: event => {
              if (event.key === 'Enter') {
                event.preventDefault()
                onRenameCommit(row, event.target.value)
              } else if (event.key === 'Escape') {
                event.preventDefault()
                onRenameCancel()
              }
            }
          })
        ]
      })
    })
  }

  return jsxs(ContextMenu, {
    children: [
      jsx(ContextMenuTrigger, {
        asChild: true,
        children: jsxs('div', {
          className: 'group/row relative flex items-stretch',
          children: [
            jsxs('button', {
              type: 'button',
              'aria-current': focused ? 'true' : undefined,
              'data-focused': focused ? 'true' : undefined,
              'data-status': status || undefined,
              'data-branch-depth': depth > 0 ? String(depth) : undefined,
              'data-session-id': row.id,
              className: `relative flex w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-[6px] py-1 pl-2 text-left ${
                waiting ? '' : 'hover:bg-(--ui-control-hover-background)'
              } ${pinned ? 'pr-2' : 'pr-6'}`,
              style: waiting
                ? { backgroundColor: 'color-mix(in srgb, #f59e0b 13%, transparent)' }
                : undefined,
              title: tooltip,
              onClick: event =>
                onOpen(row, event.metaKey || event.ctrlKey ? 'tab' : 'in-place'),
              children: [
                // Fokuserad rad: en tonad botten i temaaccenten och en fast
                // vänsterkant. Två tecken, så raden syns även när listan är
                // lång och ögat letar efter var man är.
                focused
                  ? jsx('span', {
                      'aria-hidden': 'true',
                      className:
                        'pointer-events-none absolute inset-0 rounded-[6px]',
                      style: {
                        // Appens egen "öppen rad"-ton, så markeringen ser ut som
                        // en del av appen och följer temat. Reserven är en svag
                        // accentton för en build som saknar variabeln.
                        backgroundColor:
                          'var(--ui-row-open-background, color-mix(in srgb, var(--theme-primary) 14%, transparent))'
                      }
                    })
                  : null,
                focused
                  ? jsx('span', {
                      'aria-hidden': 'true',
                      className: 'pointer-events-none absolute left-0 rounded-full',
                      style: {
                        backgroundColor: 'var(--theme-primary)',
                        bottom: 3,
                        top: 3,
                        width: 2
                      }
                    })
                  : null,
                // Gren: ett litet hörn som leder in under förälderraden, och
                // ett indrag per nivå — samma läsning som en tråd under en
                // kanal i Discord. Hörnet är dekor, aldrig en egen rad.
                depth > 0
                  ? jsx('span', {
                      'aria-hidden': 'true',
                      className: 'shrink-0 rounded-bl-[3px] border-b border-l border-(--ui-stroke-secondary)',
                      style: { height: 10, marginLeft: (depth - 1) * 12, width: 7 }
                    })
                  : null,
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
                    jsxs('span', {
                      className: 'flex min-w-0 items-center gap-1',
                      children: [
                        jsx('span', {
                          className: `min-w-0 flex-1 truncate text-[0.8125rem] ${unread || focused ? 'font-medium text-foreground' : 'text-(--ui-text-secondary)'} group-hover/row:text-foreground ${SIDEBAR_TRUNCATED_LEADING}`,
                          children: title
                        }),
                        jsx(StatusFlag, { row, status, t })
                      ]
                    }),
                    jsx('span', {
                      className: 'block truncate text-[0.6875rem] leading-[1.3] text-(--ui-text-quaternary)',
                      children: note
                    }),
                    jsx(RowCounts, { row, t })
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
                    onTogglePin(pinRow)
                  },
                  children: jsx(Codicon, { name: 'pin', size: '0.75rem' })
                })
          ]
        })
      }),
      jsx(SessionMenu, { onArchive, onBranch, onMove, onOnlyPlatform, onOpen, onRename, onTogglePin, onlyThis, pinRow, row, t })
    ]
  })
}

function RowSkeleton({ key }) {
  return jsx('div', {
    key,
    className: 'mx-2 my-1 h-8 animate-pulse rounded-[6px] bg-(--ui-control-hover-background)'
  })
}

/**
 * Städningens rad ovanför listan: räknar, frågar, arkiverar, kvitterar.
 * Bekräftelsen ligger i panelen i stället för i en meny, så antalet syns
 * tillsammans med vad som faktiskt händer och ingenting arkiveras av misstag.
 */
function CleanupStrip({ cleanup, onArchive, onCancel, t }) {
  const counting = cleanup.phase === 'counting'
  const running = cleanup.phase === 'running'
  const busy = counting || running
  const label =
    cleanup.kind === 'cron'
      ? cleanupWindowLabel(cleanup.window, t)
      : cleanup.kind === 'category'
        ? categoryLabel(cleanup.category, t)
        : t('cleanupEmpty')

  let body = ''
  let detail = null

  if (counting) {
    body = t('cleanupCounting', label)
    detail = cleanup.progress?.pages
      ? t('cleanupCountingPages', cleanup.progress.pages, cleanup.progress.rows)
      : null
  } else if (running) {
    body = t('cleanupRunning', cleanup.progress?.done || 0, cleanup.progress?.total || 0)
  } else if (cleanup.phase === 'done') {
    body = t('cleanupDone', cleanup.archived || 0)
    detail = cleanup.failed ? t('cleanupFailed', cleanup.failed) : null
  } else if (cleanup.phase === 'error') {
    body = t('cleanupError')
    detail = String(cleanup.error?.message || cleanup.error || '')
  } else {
    const count = cleanup.rows?.length || 0

    body = count
      ? cleanup.kind === 'cron'
        ? t('cleanupConfirmCron', count, label)
        : cleanup.kind === 'category'
          ? t('cleanupConfirmCategory', count, label)
          : t('cleanupConfirmEmpty', count)
      : t('cleanupNone')
    detail = count
      ? [t('cleanupKeeps'), cleanup.capped ? t('cleanupCapped') : null].filter(Boolean).join(' ')
      : null
  }

  const canConfirm = cleanup.phase === 'confirm' && (cleanup.rows?.length || 0) > 0

  return jsxs('div', {
    className:
      'mx-1 mt-1 shrink-0 rounded-[6px] border border-(--ui-stroke-secondary) px-2 py-1.5',
    children: [
      jsxs('div', {
        className: 'flex items-start gap-1.5',
        children: [
          jsx('span', {
            className: `mt-[2px] shrink-0 text-(--ui-text-tertiary)${busy ? ' animate-spin' : ''}`,
            children: jsx(Codicon, {
              name: busy ? 'loading' : cleanup.phase === 'done' ? 'check' : 'trash',
              size: '0.75rem'
            })
          }),
          jsxs('div', {
            className: 'min-w-0 flex-1',
            children: [
              jsx('div', {
                className: 'text-[0.6875rem] leading-[1.35] text-(--ui-text-secondary)',
                children: body
              }),
              detail
                ? jsx('div', {
                    className: 'mt-0.5 break-words text-[0.625rem] leading-[1.3] text-(--ui-text-quaternary)',
                    children: detail
                  })
                : null
            ]
          })
        ]
      }),
      canConfirm || busy
        ? jsxs('div', {
            className: 'mt-1 flex items-center gap-1',
            children: [
              canConfirm
                ? jsx('button', {
                    type: 'button',
                    className:
                      'rounded-[4px] border border-(--ui-stroke-secondary) px-1.5 py-0.5 text-[0.625rem] font-medium text-foreground hover:bg-(--ui-control-hover-background)',
                    onClick: () => onArchive(cleanup.rows, cleanup.token),
                    children: t('cleanupArchive')
                  })
                : null,
              jsx('button', {
                type: 'button',
                className:
                  'rounded-[4px] px-1.5 py-0.5 text-[0.625rem] text-(--ui-text-tertiary) hover:bg-(--ui-control-hover-background) hover:text-foreground',
                onClick: onCancel,
                children: t('cleanupCancel')
              })
            ]
          })
        : null
    ]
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
  const [collapsed, setCollapsed] = useState(readCollapsed)

  /** Fäll/ihoppfällning per sektion, sparad per maskin. */
  const toggleSection = useCallback(id => {
    setCollapsed(current => {
      const next = { ...current, [id]: !current[id] }
      writeCollapsed(next)

      return next
    })
  }, [])
  // Städningen (bulk-arkivering) är en liten tillståndsmaskin: räkna, bekräfta,
  // arkivera, kvittera. Ingenting arkiveras förrän användaren tryckt Arkivera.
  const [cleanup, setCleanup] = useState(null)
  // Raden som just nu döps om (id + texten i fältet). `renameActiveRef` skiljer
  // Enter från Escape innan fältet hunnit försvinna, `renamingRef` stänger
  // dörren mot ett andra anrop medan det första är i luften.
  const [renameDraft, setRenameDraft] = useState(null)
  const renameActiveRef = useRef(null)
  const renamingRef = useRef(null)

  // Sessionen som är öppen i det här fönstret markeras i listan, så man ser
  // var man är någonstans bland alla hundratals trådar.
  const focusedSessionId = useFocusedSessionId()
  const scrollRef = useRef(null)
  const handledFocusRef = useRef(null)

  // Fler rader hämtas som egna sidor, aldrig genom att pollfönstret växer:
  // varje svar måste rymmas i plugin-hostens 16 KB-pipe (se ROW_WINDOW), och en
  // poll som plötsligt bär 500 rader är precis det som wedgade hosts:en.
  // Sidläget är nyckat per vy (`pagingView`), så en sida kan aldrig flytta den
  // andra vyns startpunkt eller ligga kvar i en vy den inte hör till.
  const [paging, setPaging] = useState(PAGING_EMPTY)
  const [loadingMore, setLoadingMore] = useState(false)
  const loadingMoreRef = useRef(false)

  // Panelen ligger som en flik i sidomenyn. Den pollar var 20:e sekund och
  // hämtar om när fönstret får fokus; backendcachen (8 s) ser till att flera
  // fönster inte mängdubblar profilskanningen.
  //
  // `rows` är hur många icke-pinnade rader som får följa med över plugin-värden;
  // `limit` är fortfarande hela 500-radsfönstret, så det som räknas är
  // oförändrat.
  const query = useQuery({
    queryKey: [...QUERY_KEY, bust],
    queryFn: () =>
      fetchSessions(`limit=${ROW_LIMIT}&rows=${ROW_WINDOW}${bust ? '&fresh=1' : ''}`),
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
        ? fetchSessions(`limit=${CRON_LIMIT}&rows=${ROW_WINDOW}&sources=cron${bust ? '&fresh=1' : ''}`)
        : Promise.resolve(EMPTY_PAYLOAD),
    enabled: wantsCron,
    staleTime: 10_000,
    refetchInterval: 20_000,
    refetchOnWindowFocus: true
  })

  const data = query.data || null
  const errors = Array.isArray(data?.errors) ? data.errors : []

  // Levande status: gatewayns egen lista över de turer som lever just nu, med
  // `waiting` när ett kort väntar på ett svar. Den pollas oftare än listan
  // eftersom en fråga ska synas inom några sekunder. Ett tomt eller misslyckat
  // svar är ofarligt — raderna faller då tillbaka på turens lease på disk.
  const liveQuery = useQuery({
    queryKey: [...QUERY_KEY, 'live'],
    queryFn: () =>
      Promise.resolve(host.request('session.active_list', {}))
        .then(normalizeLive)
        .catch(() => EMPTY_LIVE),
    staleTime: 4_000,
    refetchInterval: LIVE_POLL_MS,
    refetchOnWindowFocus: true
  })

  // Kartan kan komma från en annan realm (plugin-modulen evalueras i sin egen
  // kontext), så kontrollera formen i stället för `instanceof Map`.
  const live = liveQuery.data && typeof liveQuery.data.get === 'function' ? liveQuery.data : EMPTY_LIVE

  // Alla hämtade rader, utan vy-filter: pinnade överstyrningar och arkiverade
  // rader tillämpas här, en gång. Dubbletter slås bort på rad-id, så en
  // kronrad som även råkat ligga i huvudfönstret aldrig renderas två gånger.
  const allRows = useMemo(() => {
    const seen = new Set()
    const merged = []

    for (const payload of pagingPayloads(paging, data, cronQuery.data, wantsCron)) {
      for (const row of [...(payload?.pinned || []), ...(payload?.recents || [])]) {
        const id = String(row?.id || '')

        if (!id || seen.has(id)) continue
        seen.add(id)

        const override = pendingPin[durableId(row)]
        merged.push(typeof override === 'boolean' ? { ...row, pinned: override } : row)
      }
    }

    return merged.filter(row => !hidden[durableId(row)])
  // `paging` (sidorna) ingår i sammanslagningen ovan, så beroendelistan måste
  // nämna den — annars ritas listan om först vid nästa poll.
  }, [cronQuery.data, data, hidden, paging, pendingPin, wantsCron])

  const rows = useMemo(() => groupRows(allRows, view, live), [allRows, live, view])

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

  /** Kategorierna som går att arkivera i ett svep. Samma lista som menyn visar
   *  räknas ur de rader som redan är hämtade, så antalet stämmer med det man ser. */
  const categories = useMemo(() => cleanupCategories(allRows, t), [allRows, t])

  // Följ fokus: när en annan session öppnas i fönstret scrollar listan fram
  // dess rad om den ligger utanför det synliga fältet. Bara en gång per
  // fokusbyte, så en lista man själv scrollat i stannar där den är.
  useEffect(() => {
    if (!focusedSessionId || handledFocusRef.current === focusedSessionId) return

    const container = scrollRef.current
    if (!container) return

    let row = null

    try {
      row = container.querySelector(`[data-session-id="${CSS.escape(focusedSessionId)}"]`)
    } catch {
      row = null
    }

    // Raden kan komma först med nästa hämtning; då försöker vi igen.
    if (!row) return

    handledFocusRef.current = focusedSessionId

    const box = row.getBoundingClientRect()
    const frame = container.getBoundingClientRect()

    if (box.top < frame.top || box.bottom > frame.bottom) {
      row.scrollIntoView({ block: 'nearest' })
    }
  }, [data, focusedSessionId])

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

  /** Radmenyns "Visa bara X": en plattform, eller tillbaka till alla. */
  const onlyPlatform = useCallback(row => setView({ sources: onlyPlatformSources(row, readView()) }), [setView])

  /**
   * Steg 1 av städningen: räkna vad som skulle arkiveras, i hela listan och
   * inte bara i det som råkar synas. Cron sveps billigt (källfilter), tomma
   * sessioner kräver ett svep över allt med `min_messages=0` och tar därför
   * några sekunder. Resultatet är en bekräftelse, aldrig en arkivering.
   */
  const startCleanup = useCallback(async request => {
    const token = { cancelled: false }
    const { category, kind, window: windowId } = request
    const progress = { pages: 0, rows: 0 }

    setCleanup(current => {
      // En ny städning avbryter den föregående räkningen. Utan detta skrev den
      // gamla klart sitt svar efter den nya och bytte ut bekräftelsen.
      if (current?.token) current.token.cancelled = true

      return { category, kind, phase: 'counting', progress, token, window: windowId }
    })

    const onProgress = next => {
      if (!token.cancelled) {
        setCleanup(current => (current?.token === token ? { ...current, progress: next } : current))
      }
    }

    try {
      const sweep =
        kind === 'cron'
          ? await collectForCleanup({ isCancelled: () => token.cancelled, minMessages: 1, onProgress, sources: 'cron' })
          : // Tomma sessioner och kategorier finns i alla källor, även cron: en
            // cron-körning som aldrig fick ett meddelande är också en tom tråd,
            // och en kategori ska räknas över hela listan. Därför `include_cron`
            // här, annars skulle de tomma cron-raderna i en aktiv profil aldrig
            // hittas. Kategorin filtreras i `cleanupTargets`, inte i anropet:
            // källfamiljen `cli` består av flera råa källor (cli, local, tui)
            // som ett `sources=`-filter inte fångar.
            await collectForCleanup({
              includeCron: true,
              isCancelled: () => token.cancelled,
              minMessages: 0,
              onProgress
            })

      if (token.cancelled || sweep.cancelled) return

      const rows = cleanupTargets(sweep.rows, { category, kind, window: windowId })

      setCleanup(current =>
        current?.token !== token
          ? current
          : { capped: sweep.capped === true, category, kind, phase: 'confirm', rows, token, window: windowId }
      )
    } catch (error) {
      setCleanup(current =>
        token.cancelled || current?.token !== token
          ? current
          : { category, error, kind, phase: 'error', token, window: windowId }
      )
    }
  }, [])

  const cancelCleanup = useCallback(() => {
    setCleanup(current => {
      if (current?.token) current.token.cancelled = true

      return null
    })
  }, [])

  /**
   * Steg 2: arkivera varje rad genom appens egen dörr (`session.archive`), en
   * i taget. Sekventiellt med flit: samma profil kan få flera skrivningar och
   * en serie undviker låskonflikter i profilens state.db. Raderna lämnar listan
   * direkt när de är arkiverade, och en misslyckad rad räknas och rapporteras.
   */
  const archiveRows = useCallback(
    async (rows, token) => {
      setCleanup(current =>
        current?.token === token
          ? { ...current, phase: 'running', progress: { done: 0, total: rows.length } }
          : current
      )

      const result = await archiveMany({
        isCancelled: () => token?.cancelled === true,
        onProgress: ({ done, failed, total }) => {
          if (done % 5 !== 0 && done !== total) return

          setCleanup(current =>
            current?.token === token ? { ...current, progress: { done, failed, total } } : current
          )
        },
        request: row =>
          host.request('session.archive', { archived: true, session_id: row.id, ...profileArg(row) }),
        rows
      })

      setHidden(current => {
        const next = { ...current }
        for (const id of result.archived) if (id) next[id] = true

        return next
      })
      refresh()
      setCleanup({ archived: result.archived.length, failed: result.failed, phase: 'done', token })
    },
    [refresh]
  )

  // Kvittot stänger sig självt; en ny städning avbryter timern.
  useEffect(() => {
    if (cleanup?.phase !== 'done') return undefined

    const token = cleanup.token
    const timer = setTimeout(
      () => setCleanup(current => (current?.token === token && current?.phase === 'done' ? null : current)),
      6_000
    )

    return () => clearTimeout(timer)
  }, [cleanup])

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

  /**
   * Förgrena chatten: appens egen väg för en lagrad session är
   * `session.branch_stored` — servern läser och kopierar hela historiken, så
   * transkriptet går aldrig över tråden. Samma anropsform som appens egen
   * "Branch from here" (`source: 'desktop'`, stabilit idempotency-nyckel), så
   * ett tappat svar aldrig ger två grenar. Grenen öppnas direkt, precis som
   * appens egen radmeny gör, och listan hämtas om så den nya raden syns under
   * föräldern.
   */
  const branchingRef = useRef(null)

  const branch = useCallback(
    row => {
      const id = row?.id
      if (!id || branchingRef.current) return

      branchingRef.current = id

      const key = `branch-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`

      Promise.resolve(
        host.request('session.branch_stored', {
          cols: 96,
          source: 'desktop',
          parent_session_id: id,
          idempotency_key: key,
          ...profileArg(row)
        })
      )
        .then(result => {
          const child = result?.stored_session_id || result?.session_id
          if (!child) throw new Error('no branch session was created')

          host.notify?.({ durationMs: 2_000, kind: 'success', message: tr('branched') })
          refresh()
          host.openSession?.(child, {
            ...(row.profile ? { profile: row.profile } : {}),
            intent: 'in-place'
          })
        })
        .catch(error => host.notifyError?.(error, tr('branchFailed')))
        .finally(() => {
          branchingRef.current = null
        })
    },
    [refresh]
  )

  /**
   * Byt namn från radmenyn: samma skrivning som appens egen rename, den fencade
   * `session.mutate` med operation `rename`. Servern avvisar en föråldrad
   * revision med ett rent `revision_conflict` som namnger sin nuvarande, så ett
   * enda försök med den räcker — ett namnbyte kan därför aldrig skriva över
   * någon annans ändring. En titel som inte ändrats skickar inget anrop alls.
   */
  const startRename = useCallback(
    row => {
      const id = row?.id
      if (!id) return

      renameActiveRef.current = id
      setRenameDraft({ id, value: titleOf(row, t) })
    },
    [t]
  )

  const changeRename = useCallback(value => {
    setRenameDraft(current => (current ? { ...current, value } : current))
  }, [])

  const cancelRename = useCallback(() => {
    renameActiveRef.current = null
    setRenameDraft(null)
  }, [])

  const commitRename = useCallback(
    (row, rawValue) => {
      if (renameActiveRef.current !== row?.id) return

      renameActiveRef.current = null
      setRenameDraft(null)

      const id = row?.id
      const next = String(rawValue ?? '').trim()
      const before = titleOf(row, t).trim()

      if (!id || !next || next === before || renamingRef.current) return

      renamingRef.current = id

      const request = (revision, retried) =>
        Promise.resolve(
          host.request('session.mutate', {
            session_id: id,
            request_id: `rename-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
            expected_revision: revision,
            operation: 'rename',
            payload: { title: next },
            ...profileArg(row)
          })
        ).catch(error => {
          const data = error?.data
          if (!retried && data?.reason === 'revision_conflict' && typeof data.revision === 'number') {
            return request(data.revision, true)
          }

          throw error
        })

      request(Number(row.runtime_revision) || 0, false)
        .then(() => {
          host.notify?.({ durationMs: 2_000, kind: 'success', message: tr('renamed') })
          refresh()
        })
        .catch(error => host.notifyError?.(error, tr('renameFailed')))
        .finally(() => {
          renamingRef.current = null
        })
    },
    [refresh, t]
  )

  const retry = useCallback(() => {
    setBust(value => value + 1)
  }, [])

  // "Visa fler": hämtar nästa sida i samma storlek som pollen och lägger den
  // under de rader som redan syns. Pollfönstret växer aldrig — varje svar måste
  // rymmas i plugin-hostens 16 KB-pipe (se ROW_WINDOW), och det som göms är
  // aldrig tyst: knappen står kvar tills hela 500-radsfönstret är hämtat, och
  // badgen visar totalen.
  // Den aktiva vyns egna svar och sidläge. Cron-vyn räknar cron-listan och
  // cron-listans total — aldrig huvudlistans. Pollens fönster är ROW_WINDOW;
  // sidorna ber om `pageRows`, så en växande pin-lista tar plats från recents i
  // stället för att göra svaret större än pollen.
  const activeData = wantsCron ? cronQuery.data || null : data
  const activePages = pagingView(paging, wantsCron).pages
  const activeRows = pageRows(Array.isArray(activeData?.pinned) ? activeData.pinned.length : 0)
  const nextPage = pagingNext(
    paging,
    wantsCron,
    Array.isArray(activeData?.recents) ? activeData.recents.length : 0
  )
  const remaining = pagingRemaining(activeData, activePages)
  const hasMore = remaining > 0 && nextPage < viewLimit(wantsCron)

  const showMore = useCallback(() => {
    if (loadingMoreRef.current) return

    loadingMoreRef.current = true
    setLoadingMore(true)

    // Offseten och fönstret läses upp, och sidan landar i den vys fack som bad
    // om den — även om vyn byttes medan svaret var på väg. Ett misslyckat klick
    // får inte tysta knappen: nästa klick försöker igen.
    const offset = nextPage
    const rows = activeRows

    fetchSessions(pageQuery(offset, wantsCron, rows))
      .then(page => {
        setPaging(current => pagingAdd(current, wantsCron, page, offset + rows))
      })
      .catch(() => {})
      .finally(() => {
        loadingMoreRef.current = false
        setLoadingMore(false)
      })
  }, [activeRows, nextPage, wantsCron])

  const total = rows.total
  const loading = query.isLoading && !data
  const filtering = isFiltering(view)
  const platformFilterLabel =
    view.sources === null
      ? null
      : view.sources.length > 2 || view.sources.length === 0
        ? t('platformsCount', view.sources.length)
        : view.sources.map(id => platformLabel(id, t)).join(', ')
  const filterLabel = [
    platformFilterLabel,
    view.onlyUnread ? t('unread') : null,
    view.onlyToday ? t('today') : null
  ]
    .filter(Boolean)
    .join(' · ')

  const rowProps = {
    families,
    focusedId: focusedSessionId,
    onArchive: archive,
    onBranch: branch,
    onChange: setView,
    onCleanup: startCleanup,
    onClear: clearView,
    onMove: moveToProject,
    onOnlyPlatform: onlyPlatform,
    onOpen: open,
    onRename: startRename,
    onRenameCancel: cancelRename,
    onRenameChange: changeRename,
    onRenameCommit: commitRename,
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
                categories,
                families,
                onChange: setView,
                onCleanup: startCleanup,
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
      cleanup
        ? jsx(CleanupStrip, { cleanup, onArchive: archiveRows, onCancel: cancelCleanup, t })
        : null,
      jsxs('div', {
        className: 'min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-1 pb-3',
        ref: scrollRef,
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
          rows.attention.length
            ? jsxs('div', {
                children: [
                  jsx(SectionLabel, {
                    children: t('attention'),
                    collapsed: Boolean(collapsed.attention),
                    count: rows.attention.length,
                    categories,
                    families,
                    onChange: setView,
                    onCleanup: startCleanup,
                    onClear: clearView,
                    onToggleCollapse: () => toggleSection('attention'),
                    onToggleFamily: toggleFamily,
                    t,
                    tone: 'attention',
                    view
                  }),
                  !collapsed.attention &&
                    rows.attention.map(item =>
                      jsx(SessionRow, { depth: item.depth, renameValue: renameDraft && renameDraft.id === item.row.id ? renameDraft.value : null, rootRow: item.rootRow, row: item.row, status: item.status, ...rowProps }, durableId(item.row))
                    )
                ]
              })
            : null,
          rows.pinned.length
            ? jsxs('div', {
                children: [
                  jsx(SectionLabel, {
                    children: t('pinned'),
                    collapsed: Boolean(collapsed.pinned),
                    count: rows.pinned.length,
                    categories,
                    families,
                    onChange: setView,
                    onCleanup: startCleanup,
                    onClear: clearView,
                    onToggleCollapse: () => toggleSection('pinned'),
                    onToggleFamily: toggleFamily,
                    t,
                    view
                  }),
                  !collapsed.pinned &&
                    rows.pinned.map(item =>
                      jsx(SessionRow, { depth: item.depth, renameValue: renameDraft && renameDraft.id === item.row.id ? renameDraft.value : null, rootRow: item.rootRow, row: item.row, status: item.status, ...rowProps }, durableId(item.row))
                    )
                ]
              })
            : null,
          rows.recents.length
            ? jsxs('div', {
                children: [
                  jsx(SectionLabel, {
                    children: t('recents'),
                    collapsed: Boolean(collapsed.recents),
                    count: rows.recents.length,
                    categories,
                    families,
                    onChange: setView,
                    onCleanup: startCleanup,
                    onClear: clearView,
                    onToggleCollapse: () => toggleSection('recents'),
                    onToggleFamily: toggleFamily,
                    t,
                    view
                  }),
                  !collapsed.recents &&
                    rows.recents.map(item =>
                      jsx(SessionRow, { depth: item.depth, renameValue: renameDraft && renameDraft.id === item.row.id ? renameDraft.value : null, rootRow: item.rootRow, row: item.row, status: item.status, ...rowProps }, durableId(item.row))
                    )
                ]
              })
            : null,
          data && hasMore
            ? jsx('button', {
                type: 'button',
                disabled: loadingMore,
                className:
                  'mx-2 mt-1 mb-1 rounded-[4px] border border-(--ui-stroke-secondary) px-2 py-1 text-[0.6875rem] text-(--ui-text-tertiary) hover:bg-(--ui-control-hover-background) hover:text-foreground disabled:opacity-50',
                title: t('showMoreHint', remaining),
                onClick: showMore,
                children: t('showMore', Math.min(remaining, activeRows))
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
 * Panelen öppnar aldrig sig själv. En uppdatering får inte visa fliken för en
 * användare som valde att dölja den; den nås med ⌘⇧E, kommandopaletten eller
 * zonområdets meny. `revealPane` finns bara för de uttryckliga kommandona.
 */
function revealPane() {
  if (typeof host?.revealPane === 'function') {
    host.revealPane(PANE_ID)
  }
}

/** Appens egen chattlista. Panelen ligger som flik i samma grupp, så den här
 *  id:n är vägen tillbaka. */
const CHAT_PANE_ID = 'sessions'

/**
 * ⌘⇧E växlar i stället för att bara visa. `paneVisibility` svarar sant när
 * panelen är den AKTIVA fliken i sin grupp (inte bara o-hidden), så ett tryck
 * när panelen står framme går tillbaka till chatten och nästa tryck tar fram
 * panelen igen. Finns inte API:t i en äldre desktop behåller kommandot det
 * gamla beteendet: visa panelen.
 */
function togglePane() {
  if (typeof host?.paneVisibility === 'function') {
    let visible = false

    try {
      visible = Boolean(host.paneVisibility(PANE_ID)?.get?.())
    } catch {
      /* en trasig visibility-atom får inte blockera visningen */
      visible = false
    }

    if (visible) {
      host.revealPane(CHAT_PANE_ID)
      return
    }
  }

  revealPane()
}

export default {
  id: 'session-view',
  // Visningsnamnet i Inställningar. Raderna paras ihop med paketet via
  // markören `.hermes-package.json` som Hermes skriver när den publicerar
  // `desktop/` — inte via namnet. Heter halvan samma sak som paketet tappar
  // listan produktnamnet, så det står kvar här.
  name: 'SessionView',
  defaultEnabled: true,
  register(ctx) {
    _ctx = ctx

    // Panelens egna strängar; appens aktiva språk väljer bundle.
    ctx.i18n?.register(MESSAGES)

    const label = () => (_ctx?.i18n?.t ? _ctx.i18n.t('tab') : 'All')
    const longTitle = () => (_ctx?.i18n?.t ? _ctx.i18n.t('title') : 'SessionView')

    ctx.register({
      id: 'list',
      area: PANES_AREA,
      // `title` läses vid registreringen (zonmenyns visa/dölj-rad och ⌘K-raden
      // "Visa <title>"); fliken själv renderar `tabTitle` med kort etikett.
      title: longTitle(),
      data: {
        placement: 'left',
        // Fliken hör hemma i appens egen sessionsgrupp. Utan dock-hinten
        // adopteras panelen som en egen vänsterkolumn och hamnar bakom
        // appens Chats-panel: `revealPane` frontar bara inom panelens egen
        // grupp, så ⌘⇧E såg ut att inte göra något. `pos: 'center'` staplar
        // den som flik i sessionsgruppen, och då byter reveal aktiv flik i
        // stället — samma synliga resultat som att fälla Chats, men genom
        // appens eget stöd i stället för att röra en panel vi inte äger.
        // `enforce` krävs för ett redan sparat layoutläge: bara saknade
        // paneler adopteras annars, så en gammal placering blev kvar.
        dock: { pane: 'sessions', pos: 'center', enforce: true },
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
    // Tangenten VÄXLAR mellan chatten och panelen, eftersom de delar grupp;
    // palettraden visar panelen (ett "gå till" ska inte gömma den man söker).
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
        run: togglePane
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

/**
 * Testbar yta. Appen ser bara `default`; de här funktionerna finns för
 * testsviten, som annars måste rendera hela React-trädet för att komma åt
 * städningens regler (svepning, arkiveringsserie, fönstergränser).
 */
export const __test = {
  CleanupStrip,
  RowCounts,
  StatusFlag,
  applyView,
  archiveMany,
  branchParentOf,
  cleanupCategories,
  cleanupCutoff,
  cleanupTargets,
  categoryLabel,
  collectForCleanup,
  decodePayload,
  decodeRow,
  familyOf,
  groupRows,
  needsAnswer,
  normalizeLive,
  onlyPlatformSources,
  pageQuery,
  pageRows,
  pagingAdd,
  pagingNext,
  pagingPayloads,
  pagingRemaining,
  pagingView,
  statusOf
}
