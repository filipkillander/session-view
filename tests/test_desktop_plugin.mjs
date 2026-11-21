import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'

const pluginUrl = new URL('../desktop-plugins/all-sessions/plugin.js', import.meta.url)
const source = fs.readFileSync(pluginUrl, 'utf8')
const context = vm.createContext({ console, Date })
const contributions = []
const calls = []

function synthetic(identifier, names, initialize) {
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
      last_active: Date.now() / 1000 - 120,
      is_active: true
    }
  ],
  total: 2,
  errors: [],
  count: 2
}

const sdk = synthetic(
  'sdk',
  ['Codicon', 'PANES_AREA', 'SIDEBAR_ROW_LEAD', 'SIDEBAR_TRUNCATED_LEADING', 'host', 'useQuery', 'useQueryClient', 'useValue'],
  module => {
    module.setExport('Codicon', function Codicon() {})
    module.setExport('PANES_AREA', 'panes')
    module.setExport('SIDEBAR_ROW_LEAD', 'grid size-3.5 shrink-0 place-items-center')
    module.setExport('SIDEBAR_TRUNCATED_LEADING', 'leading-[1.35]')
    module.setExport('host', {
      notifyError() {},
      openSession(id, options) {
        calls.push({ kind: 'open', id, options })
      },
      sessions: {
        pin(id, pinned) {
          calls.push({ kind: 'pin', id, pinned })
        }
      }
    })
    module.setExport('useQuery', options => {
      calls.push({ kind: 'query', queryKey: options.queryKey })
      // Kör queryFn så testet ser vilken backend-väg panelen faktiskt hämtar.
      Promise.resolve(options.queryFn()).catch(() => {})

      return { data: rows, error: null, isFetching: false, isLoading: false }
    })
    module.setExport('useQueryClient', () => ({ invalidateQueries() {} }))
    module.setExport('useValue', atom => (atom && typeof atom.get === 'function' ? atom.get() : true))
  }
)

const react = synthetic('react', ['useCallback', 'useMemo', 'useState'], module => {
  module.setExport('useCallback', fn => fn)
  module.setExport('useMemo', fn => fn())
  module.setExport('useState', initial => [initial, () => {}])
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
assert.equal(plugin.id, 'all-sessions')
assert.equal(plugin.name, 'Alla sessioner')
assert.equal(plugin.defaultEnabled, true)

plugin.register({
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

    return Promise.resolve(rows)
  }
})

assert.equal(contributions.length, 1)

const pane = contributions[0]
assert.equal(pane.id, 'list')
assert.equal(pane.area, 'panes')
assert.equal(pane.data.placement, 'left')
assert.equal(pane.title, 'Alla')
assert.ok(pane.data.width)

// Panelen ska rendera båda sektionerna med agent, plattform och ålder.
// Rendera hela trädet: Pane returnerar element för SessionRow, och noteringen
// skapas inuti den komponenten.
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
    if (typeof node.type === 'function') return renderText(node.type({ ...node.props }), out)

    return renderText(node.props?.children, out)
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

// Panelen hämtar allt från pluginets egen backend, aldrig sidomenyns store.
assert.ok(calls.some(call => call.kind === 'rest' && call.path.startsWith('/sessions?limit=')))

// Inga mallrester kvar efter scaffoldingen.
assert.doesNotMatch(source, /\{\{[A-Z_]+\}\}/)
assert.doesNotMatch(source, /from '@\/(?!hermes\/plugin-sdk)/)
