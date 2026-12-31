import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'

const pluginUrl = new URL('../desktop/plugin.js', import.meta.url)
const source = fs.readFileSync(pluginUrl, 'utf8')
const contributions = []
const calls = []
// Skriptade svar för enskilda RPC:er; ett test sätter den och nollar den igen.
let requestScript = null

// Uppstartshealen läser `window.localStorage` och schemalägger sina försök med
// `setTimeout`. Testet äger båda: lagringen är en Map och timers samlas i en
// kö som testet kör självt, så inga riktiga 400/1500/4000 ms förflyter.
const store = new Map()
const timers = []
const window = {
  localStorage: {
    getItem: key => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => void store.set(key, String(value))
  }
}
const context = vm.createContext({
  console,
  Date,
  window,
  setTimeout: (fn, delay) => {
    timers.push({ delay, fn })

    return timers.length
  }
})

function synthetic(identifier, names, initialize) {
  if (typeof vm.SyntheticModule !== 'function') {
    throw new Error('vm.SyntheticModule saknas: kör med --experimental-vm-modules (scripts/verify.sh gör det)')
  }

  return new vm.SyntheticModule(names, function () { initialize(this) }, { context, identifier })
}

const rows = {
  pinned: [
    {
      id: 'pinned-1',
      _lineage_root_id: null,
      title: 'Pinnad konversation',
      preview: 'pinnad preview',
      profile: 'lumi',
      source: 'desktop',
      handoff_platform: null,
      pinned: true,
      unread: false,
      last_active: Date.now() / 1000 - 3600,
      is_active: false
    }
  ],
  recents: [
    {
      id: 'recent-1',
      _lineage_root_id: 'root-recent-1',
      title: 'Discord-tråd',
      preview: 'hej',
      profile: 'igor',
      source: 'desktop',
      handoff_platform: 'discord',
      pinned: false,
      unread: true,
      last_active: Date.now() / 1000 - 120,
      is_active: true,
      turn: 'working'
    },
    {
      id: 'recent-2',
      _lineage_root_id: 'root-recent-2',
      title: 'Mejltråd',
      preview: 'angående offerten',
      profile: 'lumi',
      source: 'email',
      handoff_platform: null,
      pinned: false,
      unread: false,
      last_active: Date.now() / 1000 - 7200,
      is_active: false
    },
    {
      // Väntar på ett svar: gatewayns levande lista säger `waiting`, och ett
      // kanban-kort skapat från sessionen står på Filip.
      id: 'recent-3',
      _lineage_root_id: null,
      title: 'Väntande tråd',
      preview: 'kan du välja',
      profile: 'lumi',
      source: 'discord',
      handoff_platform: null,
      pinned: false,
      unread: true,
      last_active: Date.now() / 1000 - 60,
      is_active: true,
      turn: 'working',
      subagents: 2,
      kanban: { open: 3, running: 0, waiting: 1 }
    }
  ],
  total: 4,
  errors: [],
  count: 4
}

// Cron-hämtningen är en egen begäran med eget, mindre fönster. Testet svarar
// med en cron-rad bara på den vägen, så sammanslagningen går att bevisa.
const cronRows = {
  pinned: [],
  recents: [
    {
      id: 'cron-1',
      _lineage_root_id: null,
      title: 'Cron-körning',
      preview: 'nattpass',
      profile: 'lumi',
      source: 'cron',
      handoff_platform: null,
      pinned: false,
      unread: false,
      last_active: Date.now() / 1000 - 60,
      is_active: false
    }
  ],
  total: 1,
  errors: [],
  count: 1
}

// Radmenyns komponenter är rena stubbar: testet bryr sig om vilka val som
// renderas och vad de gör, inte om Radix interna livscykel.
const passthrough = name => function Stub(props) { return props.children }

// Fokus-atomen: appen säger vilken session som är öppen i fönstret. Testet
// flyttar värdet och renderar om, så markeringen bevisas följa fokus — inte en
// konstant.
let focusedSession = 'recent-1'

// Den levande statusen: gatewayn säger att `recent-3` står och väntar på ett
// svar. Testet äger kartan, så ett `waiting` kan bevisas utan en gateway.
const liveMap = new Map([['recent-3', { lastActive: Date.now() / 1000 - 60, status: 'waiting' }]])

// Minimal i18n-spegel: panelen registrerar sv + en, testet växlar språk och
// läser upp slår upp samma dot-paths som appens translator.
const bundles = {}
let locale = 'sv'

function lookup(loc, key) {
  let node = bundles[loc]

  for (const part of key.split('.')) {
    node = node && typeof node === 'object' ? node[part] : undefined
  }

  return node
}

function translate(key, ...args) {
  const value = lookup(locale, key) ?? lookup('en', key)

  if (typeof value === 'function') return value(...args)
  if (typeof value === 'string') return value

  return key
}

const sdk = synthetic(
  'sdk',
  [
    'Codicon',
    'ContextMenu',
    'ContextMenuCheckboxItem',
    'ContextMenuContent',
    'ContextMenuItem',
    'ContextMenuSeparator',
    'ContextMenuSub',
    'ContextMenuSubContent',
    'ContextMenuSubTrigger',
    'ContextMenuTrigger',
    'KEYBINDS_AREA',
    'PALETTE_AREA',
    'PANES_AREA',
    'SIDEBAR_TRUNCATED_LEADING',
    'SessionStatusDot',
    'host',
    'usePluginI18n',
    'useQuery',
    'useQueryClient'
  ],
  module => {
    module.setExport('Codicon', function Codicon() {})
    module.setExport('PANES_AREA', 'panes')
    module.setExport('KEYBINDS_AREA', 'keybinds')
    module.setExport('PALETTE_AREA', 'palette')
    module.setExport('SIDEBAR_TRUNCATED_LEADING', 'leading-[1.35]')
    module.setExport('usePluginI18n', () => translate)
    module.setExport('SessionStatusDot', function SessionStatusDot(props) {
      calls.push({ kind: 'status-dot', storedSessionId: props.storedSessionId })
    })
    module.setExport('ContextMenu', passthrough('ContextMenu'))
    module.setExport('ContextMenuCheckboxItem', function ContextMenuCheckboxItem(props) {
      return props.children
    })
    module.setExport('ContextMenuContent', passthrough('ContextMenuContent'))
    module.setExport('ContextMenuItem', passthrough('ContextMenuItem'))
    module.setExport('ContextMenuSeparator', passthrough('ContextMenuSeparator'))
    module.setExport('ContextMenuSub', passthrough('ContextMenuSub'))
    module.setExport('ContextMenuSubContent', passthrough('ContextMenuSubContent'))
    module.setExport('ContextMenuSubTrigger', passthrough('ContextMenuSubTrigger'))
    module.setExport('ContextMenuTrigger', passthrough('ContextMenuTrigger'))
    module.setExport('host', {
      notify(payload) {
        calls.push({ kind: 'notify', payload })
      },
      notifyError(error, message) {
        calls.push({ kind: 'notify-error', error: String(error), message })
      },
      openSession(id, options) {
        calls.push({ kind: 'open', id, options })
      },
      revealPane(id) {
        calls.push({ kind: 'reveal-pane', id })
      },
      request(method, params) {
        calls.push({ kind: 'request', method, params })

        if (requestScript) {
          const scripted = requestScript(method, params)
          if (scripted !== undefined) return Promise.resolve(scripted)
        }

        return Promise.resolve(
          method === 'session.branch_stored'
            ? { session_id: 'branch-live-1', stored_session_id: 'branch-1' }
            : { ok: true, projects: [] }
        )
      },
      state: {
        profile: { get: () => 'lumi' },
        focusedStoredSessionId: {
          get: () => focusedSession,
          listen: () => () => {}
        }
      },
      sessions: {
        pin(id, pinned) {
          calls.push({ kind: 'pin', id, pinned })
        }
      }
    })
    module.setExport('useQuery', options => {
      calls.push({ kind: 'query', queryKey: options.queryKey })

      // Den levande statusen är en egen hämtning med eget svar: testet kan
      // flytta en session till `waiting` utan att röra sessionlistan.
      if (options.queryKey.includes('live')) {
        return { data: liveMap, error: null, isFetching: false, isLoading: false }
      }

      // Cron-frågan får sitt eget svar, så testet kan bevisa att raderna slås
      // ihop — och att de inte dyker upp när vyn inte ber om cron.
      // Kör queryFn så testet ser vilken backend-väg panelen faktiskt hämtar.
      Promise.resolve(options.queryFn()).catch(() => {})

      // Panel-sessionen för sidläget skriptar pollens svar också, så varje vy
      // kan börja med sin egen, kända lista.
      if (sessionBackend) {
        if (options.queryKey.includes('cron')) {
          return {
            data: options.enabled ? sessionBackend.cronPoll : EMPTY_CRON,
            error: null,
            isFetching: false,
            isLoading: false
          }
        }

        return { data: sessionBackend.mainPoll, error: null, isFetching: false, isLoading: false }
      }

      const payload = options.queryKey.includes('cron') ? cronRows : rows

      return { data: payload, error: null, isFetching: false, isLoading: false }
    })
    module.setExport('useQueryClient', () => ({ invalidateQueries() {} }))
  }
)

const react = synthetic('react', ['useCallback', 'useEffect', 'useMemo', 'useRef', 'useState'], module => {
  module.setExport('useCallback', fn => fn)
  module.setExport('useEffect', () => {})
  module.setExport('useMemo', fn => fn())
  // React behåller samma ref-objekt mellan omritningar; stubben gör det med,
  // nycklad per komponent-chain och hook-position, så en ref inte nollställs
  // bara för att panelen ritar om sig (namnbytets Escape-vakt hänger på det).
  module.setExport('useRef', value => {
    if (!sessionState) return { current: value }

    const slot = `ref:${sessionChain.map(fn => fn.name).join('>')}:${sessionCursor++}`

    if (!sessionState.has(slot)) sessionState.set(slot, { current: value })

    return sessionState.get(slot)
  })
  module.setExport('useState', useStateStub)
})

const runtime = synthetic('jsx-runtime', ['jsx', 'jsxs'], module => {
  const jsx = (type, props, key) => ({ type, props: props || {}, key })
  module.setExport('jsx', jsx)
  module.setExport('jsxs', jsx)
})

const pluginModule = new vm.SourceTextModule(source, { context, identifier: pluginUrl.href })
await pluginModule.link(specifier => {
  if (specifier === '@hermes/plugin-sdk') return sdk
  if (specifier === 'react') return react
  if (specifier === 'react/jsx-runtime') return runtime

  throw new Error(`unexpected import: ${specifier}`)
})
await pluginModule.evaluate()

const plugin = pluginModule.namespace.default
assert.equal(plugin.id, 'session-view')
assert.equal(plugin.name, 'SessionView')
assert.equal(plugin.defaultEnabled, true)

plugin.register({
  i18n: {
    register(messages) {
      for (const [id, bundle] of Object.entries(messages)) {
        bundles[id] = { ...(bundles[id] || {}), ...bundle }
      }

      return () => {}
    },
    t: translate
  },
  onDispose() {},
  register(item) {
    contributions.push(item)

    return () => {}
  },
  registerMany(items) {
    contributions.push(...items)
  },
  rest(path) {
    calls.push({ kind: 'rest', path })

    // Provet för sidläget skriptar sitt eget backend-svar, så en sidhämtning har
    // något att komma hem med; panel-sessionen nedan äger anropen.
    const scripted = sessionBackend?.(path)

    return Promise.resolve(scripted || (path.includes('sources=cron') ? cronRows : rows))
  }
})

// Panel-sessionens tillstånd. `sessionState === null` är standardläget: färsk
// state per render — vilket alla tidigare prov bygger på. Deklareras tidigt, så
// stubbarna kan läsa dem redan vid den första renderingen.
let sessionBackend = null
let sessionState = null
let sessionCursor = 0
let sessionDirty = false

// Ingen självöppning: panelen visas aldrig av sig själv, varken vid
// registrering eller efter en uppdatering. En användare som dolde fliken
// behåller den dold tills hen själv öppnar den (⌘⇧E, paletten, zonen).
assert.equal(timers.length, 0, 'inga timers schemalagda vid registrering')
assert.equal(
  calls.filter(call => call.kind === 'reveal-pane').length,
  0,
  'panelen visas inte av sig själv vid registrering'
)

// En omladdning (samma version igen) får inte heller tvinga fram fliken.
timers.length = 0
plugin.register({
  i18n: { register: () => () => {}, t: translate },
  onDispose() {},
  register: () => () => {},
  registerMany() {},
  rest(path) {
    calls.push({ kind: 'rest', path })

    return Promise.resolve(rows)
  }
})
assert.equal(timers.length, 0, 'ingen schemalagd självöppning vid omladdning')
assert.equal(
  calls.filter(call => call.kind === 'reveal-pane').length,
  0,
  'omladdning visar inte panelen'
)

// Panel + tangentbord + kommandopalett.
assert.equal(contributions.length, 3)

const pane = contributions.find(c => c.area === 'panes')
const keybind = contributions.find(c => c.area === 'keybinds')
const palette = contributions.find(c => c.area === 'palette')
assert.ok(pane && keybind && palette, 'panes + keybinds + palette registrerade')
assert.equal(pane.id, 'list')
assert.equal(pane.area, 'panes')
assert.equal(pane.data.placement, 'left')
assert.equal(pane.title, 'SessionView')
assert.ok(pane.data.width)

// Fliken är stängfri men alltid återöppningsbar (hideOnly + zonens meny/⌘K).
assert.equal(pane.data.hideOnly, true, 'hideOnly-flik')
assert.equal(pane.data.collapsible, true, 'följer sidomenyns kollaps')

// Båda språken är registrerade och skiljer sig åt.
assert.ok(bundles.sv && bundles.en, 'sv + en registrerade')
assert.equal(bundles.sv.tab, 'SessionView')
assert.equal(bundles.en.tab, 'SessionView')
assert.equal(bundles.sv.archive, 'Arkivera')
assert.equal(bundles.en.archive, 'Archive')
assert.equal(bundles.en.tool, undefined)
assert.equal(bundles.en.platform.tool, 'Tools')
assert.equal(bundles.sv.platform.tool, 'Verktyg')

// Rendera hela trädet: Pane returnerar element för SessionRow, och noteringen
// skapas inuti den komponenten.
//
// I panel-sessionen har varje komponent sin egen chain: funktionskomponenten
// är slotten identiteten, så Pane's hooks och ett syskons (eller dotters)
// hooks aldrig delar position. Det är precis Reacts per-komponent-index.
let sessionChain = []

function runComponent(node, run) {
  if (!sessionState) return run(node.type({ ...node.props }))

  sessionChain.push(node.type)

  try {
    sessionCursor = 0
    return run(node.type({ ...node.props }))
  } finally {
    sessionChain.pop()
  }
}

function renderText(node, out = []) {
  if (node === null || node === undefined || node === false || node === true) return out
  if (typeof node === 'string' || typeof node === 'number') {
    out.push(String(node))

    return out
  }
  if (Array.isArray(node)) {
    for (const child of node) renderText(child, out)

    return out
  }
  if (typeof node === 'object' && node.type) {
    if (typeof node.type === 'function') return runComponent(node, element => renderText(element, out))

    return renderText(node.props?.children, out)
  }

  return out
}

/** Samla renderelement (efter att funktionskomponenter körts) som matchar. */
function collect(node, predicate, out = []) {
  if (node === null || node === undefined || node === false || node === true) return out
  if (Array.isArray(node)) {
    for (const child of node) collect(child, predicate, out)

    return out
  }
  if (typeof node === 'object' && node.type) {
    if (predicate(node)) out.push(node)
    if (typeof node.type === 'function') return runComponent(node, element => collect(element, predicate, out))
    else collect(node.props?.children, predicate, out)
  }

  return out
}

const tree = pane.render()
const text = renderText(tree).join(' | ')
assert.ok(text.includes('Pinnade'), 'pinnad sektion')
assert.ok(text.includes('Senaste'), 'senaste sektion')
assert.ok(text.includes('Pinnad konversation'))
assert.ok(text.includes('Discord-tråd'))
assert.ok(text.includes('Lumi'), 'agentnamn i noteringen')
assert.ok(text.includes('Discord'), 'ursprungsplattform i noteringen')
assert.ok(text.includes('Igor'), 'agentnamn för opinnad rad')
assert.ok(text.includes('1h'), 'ålder i noteringen')
assert.ok(text.includes('2m'), 'ålder i noteringen för färsk rad')
assert.ok(text.includes('Arbetar'), 'en levande tur visar Arbetar')

// Status: en session som väntar på svar ligger i sin egen sektion överst, med
// en etikett som säger det med ord — inte bara en 6 px prick.
assert.ok(text.includes('Behöver dig'), 'sektionen för väntande sessioner')
assert.ok(text.includes('Svar krävs'), 'väntande session får en etikett')
const attentionLabel = collect(tree, node => node.props?.className?.includes?.('text-amber-600'))
assert.ok(attentionLabel.length >= 1, 'sektionsrubriken är varm, inte temaaccent')
const flagged = collect(tree, node => node.props?.['data-status'] === 'waiting')
assert.equal(flagged.length, 1, 'exakt en rad är markerad som väntande')
assert.match(String(flagged[0].props.style?.backgroundColor), /f59e0b/, 'väntande rad är varmtonad')

// Kort och underagenter räknas på radens tredje linje.
assert.ok(text.includes('1 kort väntar'), 'kort som väntar på beslut')
assert.ok(text.includes('2 agenter'), 'underagenter som arbetar')

// Tidsangivelsen finns EN gång per rad — den högra kolumnen är borta.
const flat = renderText(tree).join(' | ')
// Raden visas EN gång: den flyttar till "Behöver dig" i stället för att också
// ligga kvar i Senaste.
assert.equal(flat.split('Väntande tråd').length - 1, 1, 'väntande rad visas en gång')
const ageHits = flat.split('2m').length - 1
assert.equal(ageHits, 1, 'åldern renderas bara under titeln')
const pinnedAgeHits = flat.split('1h').length - 1
assert.equal(pinnedAgeHits, 1, 'pinnad rad visar åldern en gång')

// Native statusprick per rad, keyad på radens stored-id.
const dotIds = new Set(calls.filter(call => call.kind === 'status-dot').map(call => call.storedSessionId))
assert.equal(dotIds.size, 4, 'en statusprick per rad')
assert.ok(dotIds.has('recent-1'))

// Fokuserad session: exakt en rad är märkt, och det är sessionen som är öppen i
// fönstret — inte en rad som råkade vara aktiv eller oläst.
const focusedRows = collect(tree, node => node.props?.['aria-current'] === 'true')
assert.equal(focusedRows.length, 1, 'exakt en rad är märkt som fokuserad')
assert.equal(focusedRows[0].props['data-session-id'], 'recent-1')
assert.equal(focusedRows[0].props['data-focused'], 'true')
assert.match(String(focusedRows[0].props.title), /öppen i fönstret/, 'tooltip namnger fokus')

// Märkningen har två tecken (tonad botten + vänsterkant) och fetare titel.
const marked = collect(
  tree,
  node =>
    node.type === 'span' &&
    node.props?.['aria-hidden'] === 'true' &&
    node.props?.style?.backgroundColor &&
    node.props?.style?.width === undefined
)
assert.equal(marked.length, 1, 'en tonad botten på den fokuserade raden')
assert.match(marked[0].props.style.backgroundColor, /var\(--ui-row-open-background/)
const bar = collect(tree, node => node.props?.style?.width === 2)
assert.equal(bar.length, 1, 'en fast vänsterkant på den fokuserade raden')
assert.match(bar[0].props.style.backgroundColor, /var\(--theme-primary\)/)
assert.match(String(bar[0].props.className), /absolute left-0/, 'kanten ligger mot radens vänsterkant')
assert.match(source, /unread \|\| focused \? 'font-medium/, 'fokuserad rad får fetare titel')

// Fokus flyttar sig: samma panel renderar om och märker den nya sessionen.
focusedSession = 'recent-2'
const moved = collect(pane.render(), node => node.props?.['aria-current'] === 'true')
assert.equal(moved.length, 1)
assert.equal(moved[0].props['data-session-id'], 'recent-2')

// En session som inte finns i listan (t.ex. filtrerad) ger ingen markering.
focusedSession = 'not-in-list'
assert.equal(collect(pane.render(), node => node.props?.['aria-current'] === 'true').length, 0)
focusedSession = 'recent-1'

// Plattformsikonen har en egen färg per plattform.
const colored = collect(
  tree,
  node => typeof node.props?.style?.color === 'string' && String(node.props?.className).includes('size-4')
).map(node => node.props.style.color)
assert.ok(colored.length >= 2, 'plattformsikonerna färgas')
assert.ok(new Set(colored).size >= 3, 'plattformarna har egna färger')
for (const color of colored) assert.match(color, /^#[0-9a-f]{6}$/i)

// Radmenyn: pinna, flytta till projekt, arkivera.
assert.ok(text.includes('Arkivera'), 'arkivera i radmenyn')
assert.ok(text.includes('Flytta till projekt'), 'projektval i radmenyn')
assert.ok(text.includes('Avpinna'), 'avpinna för pinnad rad')
assert.ok(text.includes('Pinna'), 'pinna för opinnad rad')
assert.ok(text.includes('Öppna i ny flik'), 'öppna i flik i radmenyn')
assert.ok(text.includes('Öppna i eget fönster'), 'öppna i eget fönster i radmenyn')
assert.match(source, /size-4/, 'plattformsikonen är större')
assert.match(source, /0\.9375rem/, 'plattformsikonens glyph är större')

// Pinnade rader bär ingen pin-knapp på högersidan: sektionen säger redan att de
// är pinnade, och knappen tog plats från långa titlar. Avpinna finns i radmenyn,
// så den opinnade radens hover-knapp är den enda kvarvarande pin-knappen.
const pinToggles = collect(
  tree,
  node => node.type === 'button' && /pinna/i.test(String(node.props?.['aria-label'] || ''))
)
assert.equal(pinToggles.length, 3, 'bara de opinnade raderna har en pin-knapp')
assert.match(String(pinToggles[0].props['aria-label']), /^Pinna\s/, 'hover-knappen pinnar')

const pinnedRowButton = collect(
  tree,
  node => node.type === 'button' && node.props?.['data-session-id'] === 'pinned-1'
)[0]
assert.ok(pinnedRowButton, 'den pinnade radknappen finns')
assert.ok(
  !String(pinnedRowButton.props.className).includes('pr-6'),
  'pinnad rad reserverar ingen ikonkolumn till höger'
)

// Pinnade rader behåller plattformsikon och färg: desktop-raden är gråblå,
// handoff-raden använder ursprungsplattformens färg.
assert.deepEqual(
  [...colored].sort(),
  ['#8b93ff', '#8b93ff', '#94a3b8', '#fbbf24'],
  'en färgad plattformsikon per rad, inklusive den pinnade'
)

// Cmd/Ctrl-klick öppnar i en ny flik; vanligt klick behåller in-place.
const rowButton = collect(
  tree,
  node => node.type === 'button' && node.props?.['data-session-id'] === 'recent-1'
)[0]
assert.ok(rowButton, 'radknappen finns')
calls.length = 0
rowButton.props.onClick({ metaKey: true, ctrlKey: false })
const opened = calls.find(call => call.kind === 'open')
assert.equal(opened?.options.profile, 'igor')
assert.equal(opened?.options.intent, 'tab')
calls.length = 0
rowButton.props.onClick({ metaKey: false, ctrlKey: false })
assert.equal(calls.find(call => call.kind === 'open')?.options.intent, 'in-place')


// ── Vy: filter och sortering ────────────────────────────────────────────────
// Samma meny ligger på panelhuvudet och på båda sektionsrubrikerna. Vyn sparas
// per maskin, så testet skriver och läser samma lagringsnyckel som panelen.
const VIEW_KEY = 'hermes.desktop.session-view.view.v1'
const VIEW_DEFAULT_JSON = { cron: false, onlyToday: false, onlyUnread: false, sort: 'recent', sources: null }

function rowOrder(node) {
  return collect(node, item => item.type === 'button' && item.props?.['data-session-id']).map(
    item => item.props['data-session-id']
  )
}

function flatText(node) {
  return renderText(node).join(' | ')
}

/** Ett kryss i vyn, hittat på sin synliga etikett (plattformskryssen bär antal). */
function boxByLabel(node, label) {
  return collect(
    node,
    item =>
      typeof item.props?.onCheckedChange === 'function' &&
      flatText(item).includes(label)
  )[0]
}

/** Ett aktivt menyval, t.ex. "Alla plattformar" eller "Rensa filter". */
function itemByLabel(node, label) {
  return collect(
    node,
    item =>
      item.props?.disabled !== true &&
      typeof item.props?.onSelect === 'function' &&
      flatText(item).includes(label)
  )[0]
}

assert.deepEqual(
  rowOrder(tree),
  ['recent-3', 'pinned-1', 'recent-1', 'recent-2'],
  'väntande session överst, sedan pinnade, sedan nyaste aktivitet'
)

assert.ok(text.includes('Visa endast oläst'), 'olästfiltret finns i menyn')
assert.ok(text.includes('Visa endast i dag'), 'dagsfiltret finns i menyn')
assert.ok(text.includes('Visa cron-körningar'), 'cron-valet finns i menyn')
assert.ok(text.includes('Plattformar'), 'plattformsundermenyn finns')
assert.ok(text.includes('Alla plattformar'), 'alla-plattformar-raden finns')
assert.ok(text.includes('Sortera'), 'sorteringsundermenyn finns')
assert.ok(
  text.includes('Senaste först') && text.includes('Äldsta först') && text.includes('Olästa först'),
  'tre sorteringar'
)
assert.ok(text.includes('Rensa filter'), 'rensa-valet finns')
assert.ok(
  collect(tree, node => node.props?.title === 'Högerklicka för filter och sortering').length >= 3,
  'huvudet och båda sektionsrubrikerna öppnar menyn'
)

// Plattformslistan byggs av raderna som faktiskt finns, inte av en statisk
// katalog: Desktop, Discord och Mail här — cron först när cron hämtats.
for (const label of ['Desktop', 'Discord', 'Mail']) {
  assert.ok(boxByLabel(tree, label), `plattformen ${label} finns i filtret`)
}

// Standardvyn rör aldrig cron-fönstret.
assert.ok(
  !calls.some(call => call.kind === 'rest' && call.path.includes('sources=cron')),
  'cron hämtas inte förrän vyn ber om det'
)

// Fyra filterval + tre plattformar i var och en av de fyra menyerna (huvudet
// och de tre sektionsrubrikerna).
const checkboxes = collect(tree, node => typeof node.props?.onCheckedChange === 'function')
assert.equal(checkboxes.length, 24, 'fyra filterval och tre plattformar per meny')
assert.equal(
  boxByLabel(tree, 'Visa endast oläst').props.checked,
  false,
  'olästfiltret är av som standard'
)
assert.equal(boxByLabel(tree, 'Visa cron-körningar').props.checked, false, 'cron är av som standard')
assert.equal(boxByLabel(tree, 'Discord').props.checked, true, 'plattformarna är valda som standard')

// Ett val skriver vyn till lagringen och rör ingen backend.
const unreadBox = boxByLabel(tree, 'Visa endast oläst')
calls.length = 0
unreadBox.props.onCheckedChange(true)
assert.deepEqual(
  JSON.parse(store.get(VIEW_KEY)),
  { ...VIEW_DEFAULT_JSON, onlyUnread: true },
  'filtret sparas per maskin'
)
assert.equal(calls.length, 0, 'filtret hämtar inget nytt')

// Olästfiltret visar bara den olästa raden; huvudet visar filtrerat/total.
const unreadTree = pane.render()
const unreadText = flatText(unreadTree)
assert.ok(unreadText.includes('Discord-tråd'))
assert.ok(!unreadText.includes('Pinnad konversation'), 'läst rad filtreras bort')
assert.ok(!unreadText.includes('Mejltråd'), 'äldre läst rad filtreras bort')
assert.ok(unreadText.includes('2/4'), 'räknaren visar filtrerat/total')
assert.ok(unreadText.includes('Olästa'), 'chip visar aktivt filter')

// Sortering: äldsta först vänder ordningen, olästa först lyfter den olästa raden.
store.set(VIEW_KEY, JSON.stringify({ ...VIEW_DEFAULT_JSON, sort: 'oldest' }))
assert.deepEqual(
  rowOrder(pane.render()),
  ['recent-3', 'pinned-1', 'recent-2', 'recent-1'],
  'äldsta först'
)
store.set(VIEW_KEY, JSON.stringify({ ...VIEW_DEFAULT_JSON, sort: 'unread' }))
assert.deepEqual(
  rowOrder(pane.render()),
  ['recent-3', 'pinned-1', 'recent-1', 'recent-2'],
  'olästa först'
)

// ── Plattformsfiltret ───────────────────────────────────────────────────────
// En lista i vyn är en allow-list: bara de valda plattformarna visas. Här är
// Discord bortvald, så handoff-raden försvinner medan Desktop och Mail står kvar.
store.set(VIEW_KEY, JSON.stringify({ ...VIEW_DEFAULT_JSON, sources: ['desktop', 'email'] }))
const platformTree = pane.render()
const platformText = flatText(platformTree)
assert.deepEqual(rowOrder(platformTree), ['pinned-1', 'recent-2'], 'Discord filtreras bort')
assert.ok(!platformText.includes('Discord-tråd'), 'bortvald plattform syns inte')
assert.ok(platformText.includes('2/4'), 'räknaren visar filtrerat/total')
assert.ok(platformText.includes('Desktop, Mail'), 'chip visar valda plattformar')
assert.equal(
  boxByLabel(platformTree, 'Discord').props.checked,
  false,
  'bortvald plattform är okryssad'
)

// Ett kryss i en tom lista är ett riktigt undantag: hela listan materialiseras
// minus den plattform man klickar bort.
store.delete(VIEW_KEY)
const untouched = pane.render()
const discordBox = boxByLabel(untouched, 'Discord')
calls.length = 0
discordBox.props.onCheckedChange()
assert.deepEqual(
  JSON.parse(store.get(VIEW_KEY)).sources,
  ['desktop', 'email'],
  'från "alla" blir ett kryss ett undantag'
)
assert.equal(calls.length, 0, 'plattformsfiltret hämtar inget nytt')

// Tillbaka igen lägger familjen sist i listan.
boxByLabel(pane.render(), 'Discord').props.onCheckedChange()
assert.deepEqual(JSON.parse(store.get(VIEW_KEY)).sources, ['desktop', 'email', 'discord'])

// "Alla plattformar" släpper hela filtret.
store.set(VIEW_KEY, JSON.stringify({ ...VIEW_DEFAULT_JSON, sources: ['desktop'] }))
const allPlatforms = itemByLabel(pane.render(), 'Alla plattformar')
assert.ok(allPlatforms, 'alla-plattformar-raden är aktiv när ett filter gäller')
allPlatforms.props.onSelect()
assert.equal(JSON.parse(store.get(VIEW_KEY)).sources, null, 'alla plattformar valda igen')

// Inget val alls är ett giltigt, tomt läge — och det går att ta sig ur.
store.set(VIEW_KEY, JSON.stringify({ ...VIEW_DEFAULT_JSON, sources: [] }))
const emptyTree = pane.render()
assert.equal(rowOrder(emptyTree).length, 0, 'tomt plattformsval visar inga rader')
assert.ok(flatText(emptyTree).includes('0 plattformar'), 'chip säger hur många som är valda')
assert.ok(
  flatText(emptyTree).includes('Inga sessioner matchar filtret.'),
  'tomt läge förklarar varför listan är tom'
)

// ── Cron ────────────────────────────────────────────────────────────────────
// Cron är ett eget val: först då hämtas cron-fönstret (eget, mindre limit) och
// raderna sorteras in bland de andra på senaste aktivitet.
store.set(VIEW_KEY, JSON.stringify({ ...VIEW_DEFAULT_JSON, cron: true }))
const cronTree = pane.render()
const cronText = flatText(cronTree)
assert.ok(
  calls.some(call => call.kind === 'rest' && call.path.includes('limit=200&rows=50&sources=cron')),
  'cron hämtas i eget fönster'
)
assert.ok(cronText.includes('Cron-körning'), 'cron-raden renderas')
assert.ok(boxByLabel(cronTree, 'Cron'), 'cron blir en egen plattform i filtret')
assert.deepEqual(
  rowOrder(cronTree),
  ['recent-3', 'pinned-1', 'cron-1', 'recent-1', 'recent-2'],
  'cron-raden sorteras in på aktivitet'
)
assert.equal(
  collect(cronTree, node => typeof node.props?.onCheckedChange === 'function').length,
  28,
  'cron lägger till en plattform i varje meny'
)

// Cron kan kombineras med plattformsfiltret: cron bortvald = inga cron-rader.
store.set(VIEW_KEY, JSON.stringify({ ...VIEW_DEFAULT_JSON, cron: true, sources: ['discord'] }))
assert.deepEqual(
  rowOrder(pane.render()),
  ['recent-3', 'recent-1'],
  'plattform och cron kombineras'
)

// Rensa filter återställer standardvyn, cron inkluderat.
store.set(
  VIEW_KEY,
  JSON.stringify({ cron: true, onlyToday: true, onlyUnread: true, sort: 'oldest', sources: ['discord'] })
)
const filteredTree = pane.render()
const clearItem = itemByLabel(filteredTree, 'Rensa filter')
assert.ok(clearItem, 'rensa-valet är aktivt när ett filter gäller')
clearItem.props.onSelect()
assert.deepEqual(JSON.parse(store.get(VIEW_KEY)), VIEW_DEFAULT_JSON, 'rensning återställer standardvyn')
store.delete(VIEW_KEY)

// Flikens etikett: språkstyrd och med panelens märke.
const tabNode = pane.data.tabTitle()
assert.equal(renderText(tabNode).join(''), 'SessionView')
assert.ok(
  collect(tabNode, node => node.type === 'svg').length === 1,
  'fliken bär panelens märke'
)

// Engelska: samma panel, engelska strängar (appens språk styr).
locale = 'en'
const english = renderText(pane.render()).join(' | ')
assert.ok(english.includes('SessionView'), 'engelsk panelrubrik')
assert.ok(english.includes('Pinned'), 'engelsk sektion')
assert.ok(english.includes('Recent'), 'engelsk sektion')
assert.ok(english.includes('Archive'), 'engelsk meny')
assert.ok(english.includes('Move to project'), 'engelsk meny')
assert.ok(english.includes('Unpin'), 'engelsk pin-etikett')
assert.ok(english.includes('Unread only'), 'engelsk filteretikett')
assert.ok(english.includes('Today only'), 'engelsk dagsfilteretikett')
assert.ok(english.includes('Show cron runs'), 'engelsk cron-etikett')
assert.ok(english.includes('Platforms'), 'engelsk plattformsmeny')
assert.ok(english.includes('All platforms'), 'engelsk alla-plattformar-rad')
assert.ok(english.includes('Archive empty sessions'), 'engelsk städpost')
assert.ok(english.includes('Show only Discord'), 'engelsk radfilter')
assert.ok(english.includes('Newest first'), 'engelsk sortering')
assert.ok(english.includes('Clear filter'), 'engelskt rensa-val')
assert.equal(renderText(pane.data.tabTitle()).join(''), 'SessionView')
locale = 'sv'

// Panelen hämtar allt från pluginets egen backend, aldrig sidomenyns store.
assert.ok(calls.some(call => call.kind === 'rest' && call.path.startsWith('/sessions?limit=')))

// Menyhandlingarna går genom gateway-RPC, inte genom egna kopior av appens
// stores. SessionMenu-elementet bär Pane:ens riktiga handlers.
const rowMenu = collect(
  tree,
  node => node.props?.onMove && node.props?.onArchive && node.props?.row?.id === 'recent-1'
)[0]
assert.ok(rowMenu, 'radmenyn är kopplad till panelens handlers')

const recent = rowMenu.props.row
calls.length = 0
rowMenu.props.onOpen(recent, 'window')
assert.equal(calls.find(call => call.kind === 'open')?.options.intent, 'window')
calls.length = 0
rowMenu.props.onArchive(recent)
await new Promise(resolve => setTimeout(resolve, 0))
assert.ok(
  calls.some(call => call.kind === 'pin' && call.id === 'recent-1' && call.pinned === false),
  'arkivering släpper pinnningen'
)
const archiveCall = calls.find(call => call.kind === 'request' && call.method === 'session.archive')
assert.ok(archiveCall, 'arkivering går via session.archive')
assert.equal(archiveCall.params.session_id, 'recent-1')
assert.equal(archiveCall.params.archived, true)
assert.equal(archiveCall.params.profile, 'igor', 'främmande profil skickas med')

calls.length = 0
rowMenu.props.onMove(recent, { cwd: '/tmp/projekt-x', id: 'p1', label: 'Projekt X' })
await new Promise(resolve => setTimeout(resolve, 0))
const moveCall = calls.find(call => call.kind === 'request' && call.method === 'session.workspace.move')
assert.ok(moveCall, 'projektflytt går via session.workspace.move')
assert.equal(moveCall.params.session_key, 'recent-1')
assert.equal(moveCall.params.cwd, '/tmp/projekt-x')
assert.equal(moveCall.params.profile, 'igor')

// Projektlistan hämtas profilscopat via RPC när undermenyn öppnas.
assert.match(source, /host\s*\.\s*request\('projects\.list'|host\.request\('projects\.list'/)

// ── SessionView-kommandot ───────────────────────────────────────────────────
// Fliken är hideOnly och kan döljas per maskin. Både tangentbordet och
// kommandopaletten måste därför gå genom host.revealPane med panelens
// scoped-id, annars kan panelen aldrig tas tillbaka på den maskinen.
assert.equal(keybind.id, 'open')
assert.equal(keybind.data.id, 'sessionview.open')
assert.equal(keybind.data.label, 'SessionView')
assert.equal(keybind.data.category, 'view')
assert.equal(keybind.data.defaults.join(','), 'mod+shift+e', 'standardkommando')
assert.equal(typeof keybind.data.run, 'function')

calls.length = 0
keybind.data.run()
assert.ok(
  calls.some(call => call.kind === 'reveal-pane' && call.id === 'session-view:list'),
  'tangentbordet visar panelen via scoped pane-id'
)

assert.equal(palette.id, 'open-command')
assert.equal(palette.data.label, 'SessionView')
assert.equal(palette.data.action, 'sessionview.open', '⌘K-raden visar live-kombon')
assert.ok(palette.data.keywords.includes('sessioner'))

calls.length = 0
palette.data.run()
assert.ok(
  calls.some(call => call.kind === 'reveal-pane' && call.id === 'session-view:list'),
  'kommandopaletten visar samma panel'
)

// Panelen kan aldrig bli permanent osynlig: reveal är feature-detectad.
assert.match(source, /typeof host\?\.revealPane === 'function'/)

// Inga mallrester kvar efter scaffoldingen.
assert.doesNotMatch(source, /\{\{[A-Z_]+\}\}/)
assert.doesNotMatch(source, /from '@\/(?!hermes\/plugin-sdk)/)

// ── Städning: bulk-arkivering ───────────────────────────────────────────────
// Svepning, arkiveringsserie och fönstergränser testas direkt via modulens
// testyta; panelen själv har inte en stateful React i den här riggen.
const {
  CleanupStrip,
  archiveMany,
  categoryLabel,
  cleanupCategories,
  cleanupCutoff,
  cleanupTargets,
  collectForCleanup,
  onlyPlatformSources
} = pluginModule.namespace.__test

const cleanupMenu = flatText(pane.render())
for (const label of [
  'Arkivera cron från i dag',
  'Arkivera cron från 7 dagar',
  'Arkivera cron från 30 dagar',
  'Arkivera tomma sessioner',
  'Arkivera en kategori'
]) {
  assert.ok(cleanupMenu.includes(label), `städposten "${label}" finns i menyn`)
}
assert.ok(cleanupMenu.includes('Visa bara Discord'), 'radmenyn kan filtrera på radens plattform')

// Ett klick i menyn räknar. Ingenting arkiveras förrän bekräftelsen.
const cronItem = itemByLabel(pane.render(), 'Arkivera cron från 7 dagar')
calls.length = 0
await cronItem.props.onSelect()
const cronSweep = calls.filter(call => call.kind === 'rest').map(call => call.path)
assert.ok(cronSweep.length >= 1, 'städningen sveper listan')
assert.ok(
  cronSweep.every(path => path.includes('sources=cron') && path.includes('min_messages=1')),
  'cron sveps med källfilter'
)
assert.ok(
  !calls.some(call => call.kind === 'request' && call.method === 'session.archive'),
  'inget arkiveras före bekräftelse'
)

// Tomma sessioner kräver min_messages=0 och söks över alla källor.
const emptyItem = itemByLabel(pane.render(), 'Arkivera tomma sessioner')
calls.length = 0
await emptyItem.props.onSelect()
const emptySweep = calls.filter(call => call.kind === 'rest').map(call => call.path)
assert.ok(emptySweep.some(path => path.includes('min_messages=0')), 'tomma sessioner hittas med min_messages=0')
assert.ok(
  emptySweep.every(path => path.includes('include_cron=1')),
  'tomma söks även bland cron: en cron-körning utan meddelanden är också tom'
)
assert.ok(!emptySweep.some(path => path.includes('sources=')), 'tomma söks över alla källor')
assert.ok(
  !calls.some(call => call.kind === 'request' && call.method === 'session.archive'),
  'fortfarande inget arkiverat'
)

// Fönstren: i dag är lokal midnatt, inte "24 timmar".
const midnight = new Date()
midnight.setHours(0, 0, 0, 0)
assert.equal(cleanupCutoff('today'), midnight.getTime() / 1000, 'i dag = lokal midnatt')
assert.ok(Math.abs(cleanupCutoff('week') - (Date.now() / 1000 - 7 * 86_400)) < 60, '7 dagar')
assert.ok(Math.abs(cleanupCutoff('month') - (Date.now() / 1000 - 30 * 86_400)) < 60, '30 dagar')

// Städningen rör aldrig en session som arbetar just nu.
const midnightSec = midnight.getTime() / 1000
const recentSec = Math.max(midnightSec + 1, Date.now() / 1000 - 60)
const fixture = [
  { id: 'aktiv', is_active: true, last_active: recentSec, message_count: 0, source: 'cron' },
  { id: 'tom', is_active: false, last_active: recentSec, message_count: 0, source: 'cron' },
  { id: 'prat', is_active: false, last_active: recentSec, message_count: 4, source: 'cron' },
  { id: 'igar', is_active: false, last_active: midnightSec - 60, message_count: 3, source: 'cron' },
  { id: 'pinnad', is_active: false, pinned: true, last_active: recentSec, message_count: 0, source: 'cron' },
  { id: 'tyst-tur', is_active: false, turn: 'stalled', last_active: midnightSec - 600, message_count: 0, source: 'cron' }
]
assert.deepEqual(
  [...cleanupTargets(fixture, { kind: 'empty' })].map(row => row.id),
  ['tom'],
  'tomma sessioner: bara de utan meddelanden, aldrig en aktiv'
)
assert.deepEqual(
  [...cleanupTargets(fixture, { kind: 'cron', window: 'today' })].map(row => row.id),
  ['tom', 'prat'],
  'i dag räknas från lokal midnatt, inte 24 timmar'
)
assert.deepEqual(
  [...cleanupTargets(fixture, { kind: 'cron', window: 'week' })].map(row => row.id),
  ['tom', 'prat', 'igar'],
  'veckofönstret tar med gårdagen'
)

// En pinnad session och en session med en levande turn (även tyst i mer än
// fem minuter) får aldrig ingå i ett svep: pin-storen rörs inte och en körande
// session arkiveras inte under fötterna på sig själv.
const excluded = [...cleanupTargets(fixture, { kind: 'cron', window: 'week' }), ...cleanupTargets(fixture, { kind: 'empty' })].map(row => row.id)
assert.ok(!excluded.includes('pinnad'), 'en pinnad session städas aldrig i ett svep')
assert.ok(!excluded.includes('tyst-tur'), 'en session med levande turn städas aldrig i ett svep')

// Kategoriarkivering: en källfamilj i taget, eller raderna med kanban-kort.
// `kanban` har backendens objektform — ett tal döljer att `Number({...})` är NaN.
const categoryFixture = [
  { id: 'cron1', is_active: false, kanban: { open: 0 }, message_count: 3, source: 'cron' },
  { id: 'gui1', is_active: false, kanban: { open: 2 }, message_count: 5, source: 'gui' },
  { id: 'local1', is_active: false, kanban: { open: 0 }, message_count: 1, source: 'local' },
  { id: 'tui1', is_active: false, kanban: { open: 0, waiting: 1, running: 0 }, message_count: 1, source: 'tui' },
  { id: 'discord1', is_active: false, kanban: { open: 0 }, message_count: 9, source: 'discord' },
  { id: 'busy', is_active: true, kanban: { open: 4 }, message_count: 2, source: 'cron' },
  { id: 'pinnad', is_active: false, pinned: true, kanban: { open: 3 }, message_count: 2, source: 'cron' },
  { id: 'tyst-tur', is_active: false, turn: 'stalled', kanban: { open: 1 }, message_count: 2, source: 'discord' }
]
assert.deepEqual(
  [...cleanupTargets(categoryFixture, { category: 'cli', kind: 'category' })].map(row => row.id),
  ['local1', 'tui1'],
  'cli-familjen räknar både local och tui, aldrig en aktiv rad'
)
assert.deepEqual(
  [...cleanupTargets(categoryFixture, { category: 'kanban', kind: 'category' })].map(row => row.id),
  ['gui1', 'tui1'],
  'kanban-kategorin är rader med kort, inte en källa'
)
assert.deepEqual(
  [...cleanupTargets(categoryFixture, { category: 'discord', kind: 'category' })].map(row => row.id),
  ['discord1'],
  'en ensam källfamilj'
)

const categoryCounts = cleanupCategories(categoryFixture, key => key)
assert.deepEqual(
  Object.fromEntries(categoryCounts.map(entry => [entry.id, entry.count])),
  { cli: 2, cron: 1, desktop: 1, discord: 1, kanban: 2 },
  'menyn räknar varje familj en gång, kanban som eget tillstånd'
)
assert.ok(categoryCounts.every(entry => typeof entry.label === 'string' && entry.label.length > 0), 'varje kategori har en etikett')
assert.equal(categoryLabel('kanban', key => key), 'cleanupCategoryKanban', 'kanban har en egen etikettnyckel')

// Arkiveringsserien: en rad i taget, ingen pin-stor rörs, fel räknas.
const order = []
const archivedAll = await archiveMany({
  onProgress: () => {},
  request: row => {
    order.push(`archive:${row.id}`)

    return Promise.resolve({})
  },
  rows: [{ id: 'a' }, { id: 'b' }]
})
assert.deepEqual([...archivedAll.archived], ['a', 'b'], 'varje rad arkiveras')
assert.equal(archivedAll.failed, 0, 'ingen rad misslyckades')
assert.deepEqual(order, ['archive:a', 'archive:b'], 'arkiveringen rör bara session.archive')

const partial = await archiveMany({
  onProgress: () => {},
  request: row => (row.id === 'b' ? Promise.reject(new Error('låst')) : Promise.resolve({})),
  rows: [{ id: 'a' }, { id: 'b' }, { id: 'c' }]
})
assert.deepEqual([...partial.archived], ['a', 'c'], 'en misslyckad rad stoppar inte resten')
assert.equal(partial.failed, 1, 'misslyckad rad räknas')

const stopped = await archiveMany({
  isCancelled: () => true,
  onProgress: () => {},
  request: () => {
    throw new Error('ska inte köras')
  },
  rows: [{ id: 'a' }]
})
assert.deepEqual([...stopped.archived], [], 'avbruten städning arkiverar inget')
assert.equal(stopped.failed, 0)

// Svepningen paginerar tills sidan är kortare än limit, och har ett tak.
plugin.register({
  i18n: { register: () => () => {}, t: translate },
  onDispose() {},
  register: () => () => {},
  registerMany() {},
  rest: path => {
    const offset = Number((path.match(/offset=(\d+)/) || [])[1] || 0)
    const limit = Number((path.match(/limit=(\d+)/) || [])[1] || 0)
    const size = Math.max(0, Math.min(limit, 503 - offset))
    const pageRows = Array.from({ length: size }, (_, index) => ({
      id: `p${offset + index}`,
      source: 'desktop'
    }))

    return Promise.resolve({ pinned: [], recents: pageRows, total: 503 })
  }
})
const sweep = await collectForCleanup({ minMessages: 0 })
assert.equal(sweep.pages, 11, 'sveper tills sidan är kortare än limit')
assert.equal(sweep.rows.length, 503, 'varje rad en gång')
assert.equal(sweep.capped, false, 'taket nåddes inte')

// Bekräftelseraden: antal, fönster, att inget raderas, och en ärlig kvittens.
const pressed = []
const stripProps = {
  onArchive: (rows, token) => pressed.push({ rows, token }),
  onCancel: () => pressed.push({ cancel: true }),
  t: translate
}

const confirmCron = CleanupStrip({
  cleanup: { kind: 'cron', phase: 'confirm', rows: [{ id: 'cron-1' }], token: { cancelled: false }, window: 'week' },
  ...stripProps
})
const confirmCronText = renderText(confirmCron).join(' | ')
assert.ok(
  confirmCronText.includes('Arkivera 1 cron-körning från de senaste 7 dagarna?'),
  'bekräftelsen säger antal och fönster'
)
assert.ok(confirmCronText.includes('Meddelandena sparas'), 'bekräftelsen säger att inget raderas')

const archiveButton = collect(
  confirmCron,
  node => node.type === 'button' && renderText(node).join('').includes('Arkivera')
)[0]
assert.ok(archiveButton, 'arkivera-knappen finns i bekräftelsen')
archiveButton.props.onClick()
assert.equal(pressed.length, 1, 'knappen arkiverar')
assert.deepEqual(pressed[0].rows, [{ id: 'cron-1' }], 'knappen skickar exakt de räknade raderna')

const confirmEmpty = CleanupStrip({
  cleanup: { kind: 'empty', phase: 'confirm', rows: [{ id: 'a' }, { id: 'b' }], token: {} },
  ...stripProps
})
assert.ok(
  renderText(confirmEmpty).join(' ').includes('2 tomma sessioner'),
  'tomma sessioner får eget tal'
)

const counting = CleanupStrip({
  cleanup: { kind: 'empty', phase: 'counting', progress: { pages: 2, rows: 900 }, token: {} },
  ...stripProps
})
assert.ok(renderText(counting).join(' | ').includes('Räknar'), 'räkningen syns')
assert.ok(renderText(counting).join(' | ').includes('2 sidor, 900 rader'), 'räkningen visar fart')

const done = CleanupStrip({ cleanup: { archived: 12, failed: 0, phase: 'done', token: {} }, ...stripProps })
assert.ok(renderText(done).join(' ').includes('12 sessioner arkiverade'), 'kvittot säger hur många')
assert.equal(
  collect(done, node => node.type === 'button' && renderText(node).join('').includes('Arkivera')).length,
  0,
  'kvittot har ingen arkivera-knapp'
)

// Radmenyns plattformsfilter: en familj, och samma val igen släpper det.
assert.deepEqual(
  [...onlyPlatformSources({ handoff_platform: 'discord', source: 'desktop' }, { sources: null })],
  ['discord'],
  'handoff-raden filtrerar på ursprunget'
)
assert.equal(
  onlyPlatformSources({ handoff_platform: 'discord', source: 'desktop' }, { sources: ['discord'] }),
  null,
  'samma plattform igen släpper filtret'
)
assert.deepEqual(
  [...onlyPlatformSources({ source: 'gui' }, { sources: ['discord'] })],
  ['desktop'],
  'gui hör till Desktop-familjen'
)

store.delete(VIEW_KEY)
rowMenu.props.onOnlyPlatform(recent)
assert.deepEqual(
  JSON.parse(store.get(VIEW_KEY)).sources,
  ['discord'],
  'radmenyn visar bara radens plattform'
)
rowMenu.props.onOnlyPlatform(recent)
assert.equal(JSON.parse(store.get(VIEW_KEY)).sources, null, 'samma val igen visar alla plattformar')
store.delete(VIEW_KEY)

// ── Status ─────────────────────────────────────────────────────────────────
// Reglerna bakom etiketterna, testade direkt: det levande svaret väger
// tyngst, turen på disk gäller alla profiler, och en tur som varit tyst i
// appens egen watchdog-tid (5 min) kallas tyst — inte klar.

const { groupRows, needsAnswer, normalizeLive, statusOf } = pluginModule.namespace.__test
const nowMs = Date.now()

const normalized = normalizeLive({
  sessions: [{ id: 'a', session_key: 'a', status: 'waiting', last_active: 1 }]
})
assert.equal(normalized.size, 1, 'active_list keyas på lagrat sessions-id')
assert.equal(normalized.get('a').status, 'waiting')
assert.equal(normalized.get('a').lastActive, 1)
assert.equal(normalizeLive(null).size, 0, 'inget svar är en tom karta')
assert.equal(normalizeLive({ sessions: [{ id: 'x' }] }).size, 0, 'en rad utan status hoppas över')

const fresh = { id: 's1', last_active: nowMs / 1000 - 30 }
const quiet = { id: 's2', last_active: nowMs / 1000 - 600 }

assert.equal(
  statusOf({ ...fresh, turn: 'working' }, new Map(), nowMs),
  'working',
  'en hållen tur är Arbetar'
)
assert.equal(
  statusOf({ ...quiet, turn: 'working' }, new Map(), nowMs),
  'stalled',
  'en tur utan aktivitet i fem minuter är Tyst'
)
assert.equal(
  statusOf({ ...quiet, turn: 'working' }, new Map([['s2', { status: 'waiting' }]]), nowMs),
  'waiting',
  'ett väntande svar vinner över tystnaden'
)
assert.equal(statusOf({ ...fresh, turn: 'working' }, new Map([['s1', { status: 'starting' }]]), nowMs), 'working')
assert.equal(
  statusOf({ ...quiet, turn: 'working' }, new Map([['s2', { status: 'working' }]]), nowMs),
  'working',
  'ett långt verktygsanrop är fortfarande Arbetar, inte Tyst'
)
assert.equal(statusOf(fresh, new Map(), nowMs), null, 'en rad utan tur har ingen etikett')

assert.equal(needsAnswer({ kanban: { waiting: 2 } }, null), true, 'ett kort som väntar räcker')
assert.equal(needsAnswer({ kanban: { open: 3 } }, 'working'), false, 'öppna kort utan beslut väntar inte')
assert.equal(needsAnswer({}, 'waiting'), true)

const grouped = groupRows(
  [
    { id: 'v', last_active: nowMs / 1000 - 10, kanban: { waiting: 1 } },
    { id: 'p', last_active: nowMs / 1000 - 20, pinned: true },
    { id: 'r', last_active: nowMs / 1000 - 30 }
  ],
  { ...VIEW_DEFAULT_JSON },
  new Map()
)
assert.equal(grouped.attention.map(item => item.row.id).join(','), 'v', 'Behöver dig tar över raden även när den är pinnad')
assert.equal(grouped.pinned.map(item => item.row.id).join(','), 'p')
assert.equal(grouped.recents.map(item => item.row.id).join(','), 'r')
assert.equal(grouped.total, 3)
assert.equal(grouped.all, 3)

// ── Wire v2: den kompakta formen ───────────────────────────────────────────
// Backendens svar är positionella arrayer med en kolumnrad som huvud (se
// encode_payload i dashboard/plugin_api.py). Panelen vecklar ut dem en gång,
// och ett svar i den gamla formen måste gå rakt igenom — annars blir panelen
// tom när bara ena halvan är uppdaterad.

const { branchParentOf, decodePayload, decodeRow } = pluginModule.namespace.__test

const wireColumns = ['i', 't', 'v', 'p', 's', 'h', 'l', 'a', 'm', 'f', 'k', 'u', 'g']
const wireBody = {
  v: 2,
  c: wireColumns,
  pinned: [['pinned-1', 'Pinnad', '', 'lumi', 'desktop', '', '', 1796000000, 4, 1, 0, '', 0]],
  recents: [
    ['recent-1', '', 'rubrik från preview', 'igor', 'discord', 'discord', '', 1796000100, 9, 2 | 4, 3 | (1 << 20), 'working', 2],
    ['recent-2', 'Mejltråd', '', 'lumi', 'email', '', 'root-2', 1796000200, 1, 0, 0, '', 0]
  ],
  total: 3891,
  errors: [],
  count: 3,
  recents_total: 491,
  has_more: true,
  generated_at: 1796000300
}

const decoded = decodePayload(wireBody)

assert.equal(decoded.v, 2, 'versionen behålls')
assert.equal(decoded.total, 3891, 'total räknas av backend, inte av raderna')
assert.equal(decoded.recents_total, 491)
assert.equal(decoded.has_more, true)
assert.equal(decoded.pinned.length, 1)
assert.equal(decoded.recents.length, 2)

const [first, second] = decoded.recents
assert.equal(first.id, 'recent-1')
assert.equal(first.title, null, 'tom rubrik blir null, som i den gamla formen')
assert.equal(first.preview, 'rubrik från preview', 'preview bärs när den är reservrubrik')
assert.equal(first.profile, 'igor')
assert.equal(first.source, 'discord')
assert.equal(first.handoff_platform, 'discord', 'handoff avgör plattformsikonen')
assert.equal(first.last_active, 1796000100)
assert.equal(first.message_count, 9)
assert.equal(first.unread, true, 'flagga 2 = oläst')
assert.equal(first.is_active, true, 'flagga 4 = aktiv')
assert.equal(first.pinned, false)
assert.equal(first.kanban.open, 3, 'kanban packas upp igen: open')
assert.equal(first.kanban.running, 0, 'kanban: running')
assert.equal(first.kanban.waiting, 1, 'kanban: waiting')
assert.equal(first.turn, 'working')
assert.equal(first.subagents, 2)

assert.equal(second.title, 'Mejltråd')
assert.equal(second.preview, null, 'preview följer inte med när rubriken finns')
assert.equal(second._lineage_root_id, 'root-2')
assert.equal(second.kanban.open + second.kanban.running + second.kanban.waiting, 0,
  'en rad utan kort har noll kort')

// Den gamla formen (en backend utan wire=2) får aldrig tolkas som v2.
const legacyPayload = { pinned: [], recents: [{ id: 'x' }], total: 1, errors: [] }
assert.equal(decodePayload(legacyPayload), legacyPayload, 'okänd form går rakt igenom')
assert.equal(decodePayload(null), null)
assert.equal(Object.keys(decodeRow('inte en rad', { i: 0 })).length, 0, 'en trasig rad blir en tom rad')

// Nästa sida ("Visa fler") har alltid pollens tak: offset flyttas, `rows` gör
// det inte. Ett växande fönster skulle lägga svaret över plugin-hostens 16 KB-pipe.
const { pageQuery } = pluginModule.namespace.__test
assert.equal(pageQuery(50, false), 'limit=500&offset=50&rows=50&fresh=1')
assert.equal(pageQuery(100, true), 'limit=200&offset=100&rows=50&sources=cron&fresh=1')
assert.equal(pageQuery(100, true, 40), 'limit=200&offset=100&rows=40&sources=cron&fresh=1', 'sidans fönster är en parameter')
assert.ok(pageQuery(450, false).includes('rows=50'), 'sidan växer aldrig över pollens tak')


// ── Sidläget: en vy per fack och en ärlig räkning ──────────────────────────
//
// Kort t_09cb4baa (review t_1fc0d68a krav 3): extraPages och nextOffset delades
// mellan huvudlistan och cron-listan. Efter en huvud-sida (offset 100) började
// första cron-sidan på 100, så cron-raderna 50–99 hämtades aldrig; cron-sidor
// låg kvar i den sammanslagna listan när vyn byttes tillbaka; och `remaining`
// räknade rå sidlängd, så dubbletter förde knappen fel.
//
// Provet går en hel session genom panelens riktiga klick — Visa fler, visa cron,
// tillbaka — och kräver därför att hooks överlever mellan renderingar. Standard-
// stubben ger färsk state per render (vilket alla andra prov bygger på och
// samtidigt döljer just den här buggen), så sessionen slår på en riktig store.

const EMPTY_CRON = { pinned: [], recents: [], total: 0, errors: [], count: 0 }

/** En rad som pollen redan får: samma form, annat id och annan ålder. */
function sessionRow(id, secondsAgo) {
  return {
    id,
    _lineage_root_id: null,
    title: id,
    preview: null,
    profile: 'lumi',
    source: 'desktop',
    handoff_platform: null,
    pinned: false,
    unread: false,
    last_active: Date.now() / 1000 - secondsAgo,
    is_active: false
  }
}

/** Runge av id:n i rubrik ordning: `n` rader från `start`, äldst sist. */
function run(start, count) {
  return Array.from({ length: count }, (_, at) => sessionRow(`r-${start + at}`, 3_600 + at))
}

function sessionPayload({ pinned = [], recents = [], recentsTotal = recents.length, total }) {
  return {
    pinned,
    recents,
    total: total === undefined ? pinned.length + recents.length : total,
    recents_total: recentsTotal,
    errors: [],
    count: pinned.length + recents.length
  }
}

/** En rad som huvudlistan och cron-listan delar form, inte innehåll. */
const PINNED = [sessionRow('pinned-1', 120)]

// Panelens backend, skriptat: pollens svar är fast, sidorna kommer i tur och
// ordning oavsett vilka offset panelen ber om. Det är medvetet: den skriptade
// listan skiftar — en session får aktivitet och sidorna överlappar — och det är
// just den dubbletten som `remaining` ska tåla. Kortet ska klara skiftet, inte
// förutsätta att offsets råkar stämma.
const LIST_TOTAL = 137
const CRON_TOTAL = 75

/** Riktiga hooks: en slotten per komponents chain och hook-position, och en
 *  sätter som triggar omritning. */
function useStateStub(initial) {
  if (!sessionState) return [typeof initial === 'function' ? initial() : initial, () => {}]

  const slot = `${sessionChain.map(fn => fn.name).join('>')}:${sessionCursor++}`

  if (!sessionState.has(slot)) {
    // React tillåter lat initial: `useState(fn)` kör fn. Stubben gör samma sak,
    // annars blir panelens fokus-läsning en funktion i stället för ett id.
    sessionState.set(slot, typeof initial === 'function' ? initial() : initial)
  }

  return [
    sessionState.get(slot),
    value => {
      const current = sessionState.get(slot)
      // React tillåter lat initial: `useState(fn)` kör fn. Stubben gör samma sak,
      // annars blir panelens fokus-läsning en funktion i stället för ett id.
      sessionState.set(slot, typeof value === 'function' ? value(current) : value)
      sessionDirty = true
    }
  ]
}

/** Byter till skriptat svar och binder om panelens ctx till det.
 *
 * Plugin-omladdningstestet längre upp registrerade panelen med en ctx som bara
 * svarar `rows` oavsett fråga. Pane'n läser `_ctx` vid varje anrop, så sessionen
 * registrerar honom igen — panelen får då skriptade sidor att jobba mot.
 */
function installBackend({ mainPages = [], cronPages = [] }) {
  const queues = {
    main: [...mainPages],
    cron: [...cronPages]
  }

  sessionBackend = {
    main: path => {
      const queue = queues.main

      return /[?&]offset=\d+/.test(path)
        ? queue.length ? queue.shift() : sessionPayload({ recents: [], recentsTotal: 0 })
        : sessionPayload({ pinned: PINNED, recents: run(0, 50), recentsTotal: LIST_TOTAL, total: LIST_TOTAL })
    },
    cron: path => {
      const queue = queues.cron

      return /[?&]offset=\d+/.test(path)
        ? queue.length ? queue.shift() : sessionPayload({ recents: [], recentsTotal: 0 })
        : sessionPayload({ recents: run(2000, 50), recentsTotal: CRON_TOTAL, total: CRON_TOTAL })
    },
    // Pollens svar, så useQuery-stubben kan svara dem som en riktig backend.
    mainPoll: sessionPayload({ pinned: PINNED, recents: run(0, 50), recentsTotal: LIST_TOTAL, total: LIST_TOTAL }),
    cronPoll: sessionPayload({ recents: run(2000, 50), recentsTotal: CRON_TOTAL, total: CRON_TOTAL })
  }

  sessionBackend = Object.assign(path => sessionBackend[path.includes('sources=cron') ? 'cron' : 'main'](path), sessionBackend)

  plugin.register({
    i18n: { register: () => () => {}, t: translate },
    onDispose() {},
    register: () => () => {},
    registerMany() {},
    rest(path) {
      calls.push({ kind: 'rest', path })
      const scripted = sessionBackend?.(path)

      return Promise.resolve(scripted || (path.includes('sources=cron') ? cronRows : rows))
    }
  })
}

function beginSession() {
  assert.equal(sessionState, null, 'nästlade panel-sessioner är inte stödda')

  sessionState = new Map()
  calls.length = 0
  store.delete(VIEW_KEY)
}

function endSession() {
  sessionBackend = null
  sessionState = null
  sessionDirty = false
  store.delete(VIEW_KEY)
}

/** Ritar panelen och kör sätter som triggats under ritningen, tills det är lugnt. */
function renderSession() {
  assert.ok(sessionState, 'renderSession kräver att sessionen är påslagen')

  let guard = 0
  let tree = null

  while (guard++ < 30) {
    sessionDirty = false
    sessionCursor = 0
    tree = pane.render()
    // Elementträdet kör inte Pane förrän någon går det: renderText kör
    // funktionskomponenterna (samma sak som alla tidigare prov gör), och först
    // då ritar pane'n och ställer sina frågor.
    renderText(tree)

    if (!sessionDirty) break
  }

  assert.ok(!sessionDirty, 'renderingen konvergerar')
  return tree
}

/** Sidhämtningen landar i panelens state via mikrotasks; en macrotask tömmer alla. */
const drainPage = () => new Promise(resolve => setTimeout(resolve, 0))

function showMoreButton(node) {
  return collect(
    node,
    item =>
      typeof item.props?.onClick === 'function' &&
      /finns ännu inte i listan|are not in the list yet/.test(String(item.props?.title || ''))
  )[0]
}

/** `remaining` står i knappens tooltip: "N äldre session(er) finns ännu inte...". */
function remainingOf(node) {
  const button = showMoreButton(node)

  if (!button) return null

  const hit = /^(\d+) (äldre|older)/.exec(String(button.props.title))

  return hit ? Number(hit[1]) : null
}

function idSet(node) {
  return new Set(rowOrder(node))
}

function pageCalls(source) {
  return calls.filter(call => call.kind === 'rest' && call.path.includes(`offset=`) && call.path.includes(source))
}

const testables = pluginModule.namespace.__test
for (const name of ['pageRows', 'pagingView', 'pagingNext', 'pagingAdd', 'pagingPayloads', 'pagingRemaining']) {
  assert.equal(typeof testables[name], 'function', `${name} finns i panelens testyta`)
}

// Fönstret växer inte med pin-listan: pinnade rader kapas inte av `rows`, så
// varje pinnad rad utöver budgeten tas från recents i stället — totalen (och
// därmed svarets storlek) står stilla. Golvet skyddar mot ett tomt svar.
assert.equal(testables.pageRows(12), 50, 'inom budget: pollen och sidorna är orörda')
assert.equal(testables.pageRows(13), 49, 'en pinnad utöver budgeten tar en recent')
assert.equal(testables.pageRows(70), 10, 'golvet: extrem pin-lista ger fler klick, aldrig mindre')
assert.equal(testables.pageRows(undefined), 50, 'okänt antal pinnade är inget undantag')
assert.equal(viewLimitCheck(testables), true, 'vyerna har egna limit-fönster')

// Dubbletter får inte räknas: en sida vars fem sista rader redan laddats är
// fem nya, inte tio.
const overlap = sessionPayload({ recents: [...run(50, 5), ...run(55, 7)], recentsTotal: 17 })
assert.equal(
  testables.pagingRemaining(overlap, [sessionPayload({ recents: run(0, 12) })]),
  0,
  'överlappande sidor räknas en gång'
)
assert.equal(testables.pagingRemaining(sessionPayload({ recents: [] }), []), 0)
assert.equal(testables.pagingRemaining(null, []), 0)

// En sida hamnar i den vys fack som bad om den, och nästa offset är den som
// faktiskt användes — inte en siffra någon annan vy lämnade kvar.
const unitMainPaging = testables.pagingAdd({}, false, { recents: [] }, 100)
assert.deepEqual(Object.keys(unitMainPaging), ['main'], 'huvudsidan skapar bara huvudvyns fack')
assert.equal(testables.pagingNext(unitMainPaging, false, 50), 100)
assert.equal(testables.pagingNext(unitMainPaging, true, 50), 50, 'cron-vyn börjar där cron-vyns poll slutade')
assert.equal(testables.pagingAdd(unitMainPaging, true, { recents: [] }, 100).main.nextOffset, 100,
  'cron-sidan rör inte huvudvyns offset')

function viewLimitCheck(testables) {
  // vyernas limit skiljer sig: cron-fönstret är 200, huvudlistans 500.
  return testables.pageQuery(150, true, 50).startsWith('limit=200') &&
    testables.pageQuery(450, false, 50).startsWith('limit=500')
}


// ── Session 1: huvudvy → cron → huvudvy → cron ─────────────────────────────
//
// Dagens fel gick bara att nå med state som överlever ett klick: pollfönstret
// gav huvudlistan offset 100, och cron-listan började då på 100 och missade
// raderna 50–99. Provet spelar hela vägen och ser på panelens egna frågor.

installBackend({
  mainPages: [sessionPayload({ pinned: PINNED, recents: run(50, 50), recentsTotal: LIST_TOTAL })],
  cronPages: [sessionPayload({ recents: run(2050, 25), recentsTotal: CRON_TOTAL })]
})
beginSession()

const mainTree = renderSession()
assert.ok(mainTree, 'huvudvyn ritar')
assert.ok(
  calls.some(call => call.kind === 'rest' && call.path.includes('limit=500&rows=50') && !call.path.includes('offset=')),
  'pollen frågar om huvudlistan utan offset'
)
assert.ok(!calls.some(call => call.kind === 'rest' && call.path.includes('sources=cron')), 'cron vilar när vyn är av')
assert.equal(remainingOf(mainTree), 87, 'kvarvarande är vyens total minus det som laddats: 137 − 50')
assert.equal(idSet(mainTree).has('r-49'), true)

// Visa fler: offset flyttas, fönstret gör det inte.
const mainMore = showMoreButton(renderSession())
assert.ok(mainMore, 'knappen finns medan rader finns kvar')
calls.length = 0
mainMore.props.onClick()
await drainPage()
await drainPage()

const afterMainPage = renderSession()
assert.equal(pageCalls('&').length, 1, 'ett sidanrop')
assert.ok(
  pageCalls('limit=500').some(call => call.path.includes('offset=50') && call.path.includes('rows=50')),
  'sidan frågar om offset 50 med pollens fönster'
)
assert.equal(remainingOf(afterMainPage), 37, '137 − 100 unika')
assert.ok(idSet(afterMainPage).has('r-99'), 'sidans rader syns efter klicket')

// Vybyte: cron får ett eget fack, en egen startpunkt och egna sidor.
const cronBox = boxByLabel(renderSession(), 'Visa cron-körningar')
assert.ok(cronBox, 'cron-krysset finns i huvudvyn')
cronBox.props.onCheckedChange(true)
const cronViewTree = renderSession()

assert.ok(
  calls.some(call => call.kind === 'rest' && call.path.includes('limit=200&rows=50&sources=cron') &&
    !call.path.includes('offset=')),
  'cron-pollen frågar om sitt eget fönster utan offset — inte vidare på huvudvyns offset'
)
assert.equal(remainingOf(cronViewTree), 25, '75 − 50 i cron-vyn')
assert.ok(idSet(cronViewTree).has('r-49'), 'huvudlistans rader följer med i cron-vyn')

// Själva läckan: första cron-sidan ska börja på 50, inte där huvudvyn slutade.
calls.length = 0
const cronMore = showMoreButton(cronViewTree)
assert.ok(cronMore, 'cron-vyn har sin egen Visa fler')
cronMore.props.onClick()
await drainPage()
await drainPage()

const afterCronPage = renderSession()
assert.equal(pageCalls('sources=cron').length, 1, 'ett cron-sidanrop')
assert.ok(
  pageCalls('sources=cron').some(call => call.path.includes('offset=50')),
  'första cron-sidan börjar på offset 50 — dagens kod frågade om 100 och missade cron-raderna 50–99'
)
assert.equal(remainingOf(afterCronPage), null, 'cron-listan klar: kvarvarande är 0, knappen tystnar')
assert.ok(idSet(afterCronPage).has('r-2074'), 'cron-sidans sista rad syns')

// Tillbaka: cron-sidorna läcker inte in i huvudvyn.
const backBox = boxByLabel(renderSession(), 'Visa cron-körningar')
assert.ok(backBox, 'cron-krysset finns kvar i cron-vyn')
backBox.props.onCheckedChange(false)
const backToMain = renderSession()

const backIds = idSet(backToMain)
assert.ok(!backIds.has('r-2000'), 'inga cron-rader i huvudvyn')
assert.ok(!backIds.has('r-2074'), 'inte en cron-sida heller')
assert.ok(backIds.has('r-99'), 'huvudlistans sidor ligger kvar där de hör hemma')
assert.equal(remainingOf(backToMain), 37, 'huvudvyns räkning är orörd av cron-gången')

// Och fram igen: cron-vyn har kvar sina sidor och skriver inte om huvudvyns.
calls.length = 0
boxByLabel(renderSession(), 'Visa cron-körningar').props.onCheckedChange(true)
const cronAgain = renderSession()

assert.equal(pageCalls('sources=cron').length, 0, 'cron-vyn hämtar inte sina sidor på nytt')
assert.ok(idSet(cronAgain).has('r-2074'), 'cron-listan är komplett när man kommer tillbaka')
assert.equal(remainingOf(cronAgain), null, 'ingen knäpp när allt är laddat')

endSession()


// ── Session 2: dubbletter räknas inte ──────────────────────────────────────
//
// 9-sidiga gånger gav dubbletter, och rå sidlängd fådde knappen att stanna med
// en ofullständig lista som såg fullständig ut. Här överlappar sidan 2 med fem
// rader, och knappen ska tala om de sju som *verkligen* saknas — inte noll.

installBackend({
  mainPages: [
    sessionPayload({ recents: run(50, 50), recentsTotal: LIST_TOTAL }),
    sessionPayload({ recents: [...run(95, 5), ...run(100, 30)], recentsTotal: LIST_TOTAL }),
    sessionPayload({ recents: run(130, 7), recentsTotal: LIST_TOTAL })
  ]
})
beginSession()

renderSession()
const dupMain = showMoreButton(renderSession())
assert.ok(dupMain, 'knappen finns')

dupMain.props.onClick()
await drainPage()
await drainPage()
renderSession()

calls.length = 0
const dupFirst = showMoreButton(renderSession())
assert.ok(dupFirst, 'knappen finns efter första sidan')
dupFirst.props.onClick()
await drainPage()
await drainPage()

// Sidan 2 fick offset 100: 100 unika rader före sidan 1 var klar (50 i pollens
// fack, 50 på sidan 1).
assert.ok(
  pageCalls('limit=500').some(call => call.path.includes('offset=100')),
  'andra sidan frågar om offset 100'
)

// Sidan 2 kom hem med 35 rader varav 5 redan fanns: 130 unika, 7 kvar.
const dupAfterSecond = renderSession()
assert.equal(remainingOf(dupAfterSecond), 7,
  'kvarvarande räknar unika id:n: 137 − (50 + 50 − 5 dubbletter + 30 nya) = 7')
assert.ok(idSet(dupAfterSecond).has('r-129'), 'sidans nya rader syns')

const dupThird = showMoreButton(dupAfterSecond)
assert.ok(dupThird, 'knappen står kvar med sanningen om vad som saknas')
calls.length = 0
dupThird.props.onClick()
await drainPage()
await drainPage()

const dupDone = renderSession()
assert.ok(
  pageCalls('limit=500').some(call => call.path.includes('offset=150')),
  'sista gången frågar om offset 150'
)
assert.equal(remainingOf(dupDone), null, 'listan är verkligen klar, inte bara tyst')
assert.ok(idSet(dupDone).has('r-136'), 'sista raden syns')
assert.equal(
  rowOrder(dupDone).length,
  new Set(rowOrder(dupDone)).size,
  'ingen rad renderas två gånger, trots överlappande sidor'
)

endSession()


// ── Grenar: alltid under sin förälder, och en knapp som förgrenar ───────────
//
// En gren känns igen på `_branched_from` (eller `parent_session_id` för äldre
// grenar) och hänger alltid under förälder-chatten: föräldern bestämmer
// sektionen, så en pinnad förälder bär sina grenar i Pinnade och en väntande
// gren lyfter hela trädet till "Behöver dig". `/new` och rotation bär
// `_reset_from` och är inga grenar.

assert.equal(branchParentOf({ _branched_from: 'p', parent_session_id: 'p' }), 'p', 'en /branch-gren')
assert.equal(branchParentOf({ parent_session_id: 'p' }), 'p', 'äldre gren utan markör')
assert.equal(branchParentOf({ parent_session_id: 'p', _reset_from: 'p' }), null, '/new och rotation är inga grenar')
assert.equal(branchParentOf({ source: 'subagent', parent_session_id: 'p' }), null, 'underagenter är inga grenar')
assert.equal(branchParentOf({}), null, 'en rot har ingen förälder')

const t0 = nowMs / 1000
const branchRow = (id, parent, extra = {}) => ({
  id,
  last_active: t0 - 100,
  ...(parent ? { parent_session_id: parent, _branched_from: parent } : null),
  ...extra
})

const branchGrouped = groupRows(
  [
    branchRow('gparent', null, { last_active: t0 - 900, pinned: true }),
    branchRow('gchild', 'gparent', { last_active: t0 - 10 }),
    branchRow('ggrand', 'gchild', { last_active: t0 - 5 }),
    branchRow('gloner', null, { last_active: t0 - 60 })
  ],
  { ...VIEW_DEFAULT_JSON },
  new Map()
)
assert.equal(
  branchGrouped.pinned.map(item => item.row.id).join(','),
  'gparent,gchild,ggrand',
  'en pinnad förälder bär hela grenen i Pinnade'
)
assert.equal(branchGrouped.pinned.map(item => item.depth).join(','), '0,1,2', 'djup per nivå')
assert.equal(branchGrouped.pinned[1].rootRow.id, 'gparent', 'raden bär sitt träd')
assert.equal(branchGrouped.recents.map(item => item.row.id).join(','), 'gloner')
assert.equal(branchGrouped.total, 4, 'alla rader räknas en gång')

const waitingBranchTree = groupRows(
  [
    branchRow('wparent', null, { last_active: t0 - 900 }),
    branchRow('wbranch', 'wparent', { last_active: t0 - 5, kanban: { waiting: 1 } })
  ],
  { ...VIEW_DEFAULT_JSON },
  new Map()
)
assert.equal(
  waitingBranchTree.attention.map(item => item.row.id).join(','),
  'wparent,wbranch',
  'en gren som väntar lyfter hela trädet till Behöver dig'
)
assert.equal(waitingBranchTree.attention.map(item => item.depth).join(','), '0,1', 'grenen ritas under sin förälder')
assert.equal(waitingBranchTree.recents.length, 0, 'ingen rad visas i två sektioner')

const orphanBranch = groupRows([branchRow('obranch', 'outside-window', {})], { ...VIEW_DEFAULT_JSON }, new Map())
assert.equal(orphanBranch.recents.length, 1)
assert.equal(orphanBranch.recents[0].depth, 0, 'en gren vars förälder saknas i listan ritas som rot')

const cyclicGrouped = groupRows(
  [
    { id: 'x', last_active: t0 - 10, parent_session_id: 'y', _branched_from: 'y' },
    { id: 'y', last_active: t0 - 20, parent_session_id: 'x', _branched_from: 'x' }
  ],
  { ...VIEW_DEFAULT_JSON },
  new Map()
)
assert.equal(cyclicGrouped.recents.length, 2, 'en cykel tappar ingen rad')
assert.ok(cyclicGrouped.recents.every(item => item.depth === 0), 'cykeln bryts till två rötter')

const liftedGrouped = groupRows(
  [
    branchRow('lpold', null, { last_active: t0 - 5000 }),
    branchRow('lpnewer', null, { last_active: t0 - 100 }),
    branchRow('lpbranch', 'lpold', { last_active: t0 - 1 })
  ],
  { ...VIEW_DEFAULT_JSON },
  new Map()
)
assert.equal(
  liftedGrouped.recents.map(item => item.row.id).join(','),
  'lpold,lpbranch,lpnewer',
  'grenens aktivitet lyfter hela trädet'
)

// Wire v2: gren-kolumnerna n/b/r följer med och en backend utan dem ger noll
// (ingen nästning, ingen krasch).
const branchWire = decodePayload({
  v: 2,
  c: [...wireColumns, 'n', 'b', 'r', 'x'],
  pinned: [],
  recents: [
    ['p', 'Förälder', '', 'lumi', 'desktop', '', '', 1796000000, 3, 0, 0, '', 0, '', '', '', 41],
    ['b', 'Gren', '', 'lumi', 'desktop', '', '', 1796000010, 2, 0, 0, '', 0, 'p', 'p', '', 7]
  ],
  total: 2,
  errors: [],
  count: 2,
  recents_total: 2,
  has_more: false
})
assert.equal(branchWire.recents[0].parent_session_id, null, 'rot utan förälder')
assert.equal(branchWire.recents[1].parent_session_id, 'p', 'förälder ur n')
assert.equal(branchWire.recents[1]._branched_from, 'p', 'grenmarkören ur b')
assert.equal(branchWire.recents[1]._reset_from, null, '_reset_from ur r')
assert.equal(branchWire.recents[0].runtime_revision, 41, 'revisionen ur x')
assert.equal(branchWire.recents[1].runtime_revision, 7, 'radens egen revision följer med')
assert.equal(decodePayload({ v: 2, c: wireColumns, pinned: [], recents: [['old']], total: 1 }).recents[0].runtime_revision, 0, 'en äldre backend utan x ger 0')

// Ritat: grenen står under sin pinnade förälder, och radmenyn förgrenar.
const parentRow = { ...sessionRow('g-parent', 900), pinned: true, title: 'Förälder' }
const childRow = {
  ...sessionRow('g-child', 10),
  title: 'Gren',
  parent_session_id: 'g-parent',
  _branched_from: 'g-parent'
}
const otherRow = { ...sessionRow('g-other', 60), title: 'Annat' }
const branchPayload = sessionPayload({
  pinned: [parentRow],
  recents: [childRow, otherRow],
  recentsTotal: 2,
  total: 3
})

installBackend({})
sessionBackend.mainPoll = branchPayload
sessionBackend.main = () => branchPayload
beginSession()

const branchTree = renderSession()
assert.deepEqual(rowOrder(branchTree), ['g-parent', 'g-child', 'g-other'], 'grenen står direkt under sin förälder')

const childButton = collect(
  branchTree,
  node => node.type === 'button' && node.props?.['data-session-id'] === 'g-child'
)[0]
assert.equal(childButton.props['data-branch-depth'], '1', 'grenen bär sitt djup')
const parentButton = collect(
  branchTree,
  node => node.type === 'button' && node.props?.['data-session-id'] === 'g-parent'
)[0]
assert.equal(parentButton.props['data-branch-depth'], undefined, 'föräldern är ingen gren')

const branchLabel = flatText(branchTree)
assert.ok(branchLabel.includes('Förgrena chatten'), 'radmenyn erbjuder förgrening')
// Pinnad förälder: varken föräldern eller grenen bär pin-knappen (de är pinnade).
const pinButtons = collect(
  branchTree,
  node => typeof node.props?.onClick === 'function' && node.props?.title === 'Pinna' && node.props?.['aria-label']
)
assert.equal(pinButtons.length, 1, 'bara den opinnade raden bär pin-knappen')

calls.length = 0
const branchItems = collect(
  branchTree,
  node =>
    node.props?.disabled !== true &&
    typeof node.props?.onSelect === 'function' &&
    flatText(node).includes('Förgrena chatten')
)
assert.equal(branchItems.length, 3, 'varje rad i listan har menyvalet')
const branchItem = branchItems[1] // raderna ritas i ordning: förälder, gren, annat
assert.ok(branchItem, 'menyvalet finns')
branchItem.props.onSelect()
await drainPage()
await drainPage()

const branchCall = calls.find(call => call.kind === 'request' && call.method === 'session.branch_stored')
assert.ok(branchCall, 'förgreningen använder appens egen lagrade-gren-RPC')
assert.equal(branchCall.params.parent_session_id, 'g-child', 'grenen skapas från raden man valde')
assert.equal(branchCall.params.source, 'desktop')
assert.match(String(branchCall.params.idempotency_key), /^branch-/, 'stabil nyckel per försök')
assert.equal(branchCall.params.profile, undefined, 'samma profil som den aktiva lämnas tom')
const branchOpen = calls.find(call => call.kind === 'open' && call.id === 'branch-1')
assert.ok(branchOpen, 'den nya grenen öppnas direkt')
assert.equal(branchOpen.options.intent, 'in-place')
assert.ok(
  calls.some(call => call.kind === 'notify' && call.payload?.message === 'Gren skapad'),
  'kvittot säger att grenen skapades'
)

// Den egna raden förgrenar i sin tur (gren av en gren).
calls.length = 0
const childItem = collect(
  branchTree,
  node =>
    node.props?.disabled !== true &&
    typeof node.props?.onSelect === 'function' &&
    flatText(node).includes('Förgrena chatten')
)[1]
childItem.props.onSelect()
await drainPage()
await drainPage()
assert.ok(
  calls.some(call => call.kind === 'request' && call.method === 'session.branch_stored'),
  'en gren kan förgrena sig igen'
)

endSession()

// ── Byt namn från radmenyn: samma fencade skrivning som appens toppflik ─────
//
// Menyvalet gör raden till ett textfält (Enter sparar, Escape ångrar) och
// skriver via `session.mutate` med operation `rename`, med radens egen revision
// som fence. Servern svarar `revision_conflict` med sin nuvarande revision om
// raden hunnit ändras — då gör panelen ett enda nytt försök med den, aldrig en
// tyst överskrivning.

{
  const renameRow = { ...sessionRow('rn-1', 30), title: 'Gammalt namn', runtime_revision: 57 }
  const renamePayload = sessionPayload({ pinned: [], recents: [renameRow], recentsTotal: 1, total: 1 })

  installBackend({})
  sessionBackend.mainPoll = renamePayload
  sessionBackend.main = () => renamePayload
  beginSession()

  const findRenameItem = node =>
    collect(
      node,
      item => typeof item.props?.onSelect === 'function' && flatText(item).includes('Byt namn')
    )[0]
  const findRenameInput = node =>
    collect(node, item => item.type === 'input' && item.props?.['data-rename-input'] === 'rn-1')[0]

  const renameTree = renderSession()
  assert.ok(findRenameItem(renameTree), 'radmenyn erbjuder namnbyte')

  calls.length = 0
  findRenameItem(renameTree).props.onSelect()
  const editingTree = renderSession()
  const renameInput = findRenameInput(editingTree)
  assert.ok(renameInput, 'raden blir ett textfält')
  assert.equal(renameInput.props.value, 'Gammalt namn', 'fältet börjar med nuvarande titel')

  renameInput.props.onChange({ target: { value: 'Nytt namn' } })
  const typedInput = findRenameInput(renderSession())
  assert.equal(typedInput.props.value, 'Nytt namn', 'det man skriver blir fältets värde')

  typedInput.props.onKeyDown({ key: 'Enter', preventDefault() {}, target: { value: 'Nytt namn' } })
  await drainPage()
  await drainPage()

  const renameCall = calls.find(call => call.kind === 'request' && call.method === 'session.mutate')
  assert.ok(renameCall, 'namnbytet går via appens fencade session.mutate')
  assert.equal(renameCall.params.operation, 'rename')
  assert.equal(renameCall.params.session_id, 'rn-1')
  assert.equal(renameCall.params.expected_revision, 57, 'radens revision är fencen')
  assert.equal(renameCall.params.payload.title, 'Nytt namn')
  assert.match(String(renameCall.params.request_id), /^rename-/, 'stabil id per försök')
  assert.equal(renameCall.params.profile, undefined, 'samma profil som den aktiva lämnas tom')
  assert.ok(
    calls.some(call => call.kind === 'notify' && call.payload?.message === 'Namnet ändrat'),
    'kvittot säger att namnet ändrats'
  )
  assert.equal(findRenameInput(renderSession()), undefined, 'fältet stängs efter sparningen')

  // Escape ångrar — och en blur som följer efter Escape skickar inget anrop.
  calls.length = 0
  findRenameItem(renderSession()).props.onSelect()
  const escInput = findRenameInput(renderSession())
  escInput.props.onKeyDown({ key: 'Escape', preventDefault() {}, target: { value: 'Inget namn' } })
  assert.equal(findRenameInput(renderSession()), undefined, 'Escape stänger fältet')
  escInput.props.onBlur({ target: { value: 'Inget namn' } })
  await drainPage()
  assert.equal(
    calls.filter(call => call.kind === 'request' && call.method === 'session.mutate').length,
    0,
    'Escape och blur efter Escape skickar inget anrop'
  )

  // En titel som inte ändrats skickar inget anrop alls.
  calls.length = 0
  findRenameItem(renderSession()).props.onSelect()
  const sameInput = findRenameInput(renderSession())
  sameInput.props.onKeyDown({ key: 'Enter', preventDefault() {}, target: { value: 'Gammalt namn' } })
  await drainPage()
  assert.equal(
    calls.filter(call => call.kind === 'request' && call.method === 'session.mutate').length,
    0,
    'samma titel skickar inget anrop'
  )

  // Föråldrad revision: servern namnger sin nuvarande och panelen försöker en gång.
  calls.length = 0
  let attempts = 0
  requestScript = method => {
    if (method !== 'session.mutate') return undefined
    attempts += 1
    if (attempts === 1) {
      return Promise.reject(
        Object.assign(new Error('revision_conflict'), {
          data: { reason: 'revision_conflict', revision: 99 }
        })
      )
    }
    return { ok: true, session_id: 'rn-1', revision: 100 }
  }
  findRenameItem(renderSession()).props.onSelect()
  const retryInput = findRenameInput(renderSession())
  retryInput.props.onKeyDown({ key: 'Enter', preventDefault() {}, target: { value: 'Tredje namnet' } })
  await drainPage()
  await drainPage()
  await drainPage()
  const retryCalls = calls.filter(call => call.kind === 'request' && call.method === 'session.mutate')
  assert.equal(retryCalls.length, 2, 'ett nytt försök efter revision_conflict')
  assert.equal(retryCalls[1].params.expected_revision, 99, 'det nya försöket bär serverns nuvarande revision')
  requestScript = null

  endSession()
}
