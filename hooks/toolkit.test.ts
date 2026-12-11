import { expect, mock, test } from 'claude-code/testing'
import { type Choice, asChoice, cmdSafe, costLabel, enabledBySettings, governedServer, isSpare, listingCost, localSettings, mainFromGitFile, mcpCosts, merge, shadowedBy, stateOf, step, sameChoice, toolServer } from './register'

test('a worktree finds its main repo', async () => {
  expect(mainFromGitFile('gitdir: C:/work/web/.git/worktrees/eager\n')).toBe('C:\\work\\web')
  expect(mainFromGitFile('gitdir: C:/work/web/.git/modules/sub')).toBe(undefined)
})

test('old-format choices are treated as none, so the folder asks again', async () => {
  expect(asChoice({ plugins: { 'a@m': true }, mcp: [] })).toBe(undefined)
  expect(asChoice({ plugins: ['a@m'] })).toEqual({ plugins: ['a@m'], skills: [], mcp: [] })
})

test('helpers', async () => {
  expect(sameChoice({ plugins: ['b', 'a'], skills: [], mcp: [] }, { plugins: ['a', 'b'], skills: [], mcp: [] })).toBe(true)
  expect(toolServer('mcp__browsermcp__browser')).toBe('browsermcp')
  expect(toolServer('Bash')).toBe(undefined)
})

test('a desktop-app spare folder is never treated as a project', async () => {
  const cfg = 'C:\\Users\\me\\.claude-work'
  expect(isSpare(cfg, 'C:\\Users\\me\\.claude-work\\spares\\spare-ngwklk')).toBe(true)
  expect(isSpare(cfg, 'c:/users/me/.claude-work/spares/spare-x/')).toBe(true)
  expect(isSpare(cfg, 'C:\\Users\\me\\Desktop\\work\\my-app')).toBe(false)
})

test('a plugin\'s copy of a governed MCP server is governed too', async () => {
  const names = ['context7', 'my.server']
  expect(governedServer('context7', names)).toBe('context7')
  expect(governedServer('plugin_context7_context7', names)).toBe('context7')
  expect(governedServer('plugin_project-toolkit_context7', names)).toBe('context7')
  expect(governedServer('my_server', names)).toBe('my.server')
  expect(governedServer('playwright', names)).toBe(undefined)
  expect(governedServer('notcontext7', names)).toBe(undefined)
})

test('the project settings file sets only what the toolkit decides', async () => {
  const inv = { installed: ['a@m', 'b@m'], shadowed: [] as string[], globalSkills: ['g1', 'g2'], libMcp: { ctx: {}, pw: {} } }
  const existing = {
    permissions: { allow: ['Bash(ls)'] },
    enabledPlugins: { 'other@x': true, 'b@m': true },
    skillOverrides: { g1: 'off', mine: 'name-only' },
    enabledMcpjsonServers: ['pw', 'own'],
  }
  expect(localSettings(existing, inv, { plugins: ['a@m'], skills: ['g1'], mcp: ['ctx'] })).toEqual({
    permissions: { allow: ['Bash(ls)'] },
    enabledPlugins: { 'other@x': true, 'a@m': true, 'b@m': false },
    skillOverrides: { mine: 'name-only', g2: 'off' },
    enabledMcpjsonServers: ['own', 'ctx'],
  })
  // nothing chosen: every plugin off, every global skill off, no approvals added
  expect(localSettings({}, inv, { plugins: [], skills: [], mcp: [] })).toEqual({
    enabledPlugins: { 'a@m': false, 'b@m': false },
    skillOverrides: { g1: 'off', g2: 'off' },
  })
})

test('a plugin that runs a toolkit MCP server again is kept off', async () => {
  expect(shadowedBy('context7@claude-plugins-official', ['context7', 'playwright'])).toBe(true)
  expect(shadowedBy('superpowers@claude-plugins-official', ['context7'])).toBe(false)
  const inv = { installed: ['a@m'], shadowed: ['context7@m'], globalSkills: [], libMcp: { context7: {} } }
  // even a saved choice that lists it, from before, leaves it off
  expect(localSettings({}, inv, { plugins: ['a@m', 'context7@m'], skills: [], mcp: ['context7'] }).enabledPlugins)
    .toEqual({ 'a@m': true, 'context7@m': false })
})

test('Enter steps a row off, on here, on in all projects, off', async () => {
  const E: Choice = { plugins: [], skills: [], mcp: [] }
  let c: Choice = E, d: Choice = E
  expect(stateOf('mcp', 'headroom', c, d)).toBe('off')
  ;[c, d] = step('mcp', 'headroom', c, d)
  expect([stateOf('mcp', 'headroom', c, d), c.mcp, d.mcp]).toEqual(['on', ['headroom'], []])
  ;[c, d] = step('mcp', 'headroom', c, d)
  expect([stateOf('mcp', 'headroom', c, d), c.mcp, d.mcp]).toEqual(['all', [], ['headroom']])
  ;[c, d] = step('mcp', 'headroom', c, d)
  expect([stateOf('mcp', 'headroom', c, d), c.mcp, d.mcp]).toEqual(['off', [], []])
})

test('a default is on in every project, on top of its own choice', async () => {
  expect(merge({ plugins: ['a'], skills: [], mcp: ['x'] }, { plugins: ['a', 'b'], skills: ['s'], mcp: ['headroom'] }))
    .toEqual({ plugins: ['a', 'b'], skills: ['s'], mcp: ['x', 'headroom'] })
})

test('a listing cost counts name and description, and nothing for user-only skills', async () => {
  const d = 'x'.repeat(91)
  expect(listingCost('---\nname: a\ndescription: ' + d + '\nlicense: MIT\n---\nlong body', 'p:abc')).toBe(25) // "- p:abc: " + 91 = 100
  expect(listingCost('---\r\ndescription: >-\r\n  one\r\n  two\r\nname: a\r\n---\r\n', 'a')).toBe(listingCost('---\ndescription: one two\n---\n', 'a'))
  expect(listingCost('---\ndescription: ' + d + '\ndisable-model-invocation: true\n---\n', 'a')).toBe(0)
  expect(listingCost('no frontmatter', 'a')).toBe(0)
})

test('MCP costs add up per server, and say when tools load on demand', async () => {
  const c = mcpCosts([
    { serverName: 'ctx', tokens: 700, isLoaded: false }, { serverName: 'ctx', tokens: 800, isLoaded: false },
    { serverName: 'plugin:a:pw', tokens: 40, isLoaded: true }, { serverName: 'plugin:a:pw', tokens: 2, isLoaded: false },
  ])
  expect(costLabel(c.ctx)).toBe(' · ~1.5k when used')
  expect(costLabel(c.pw)).toBe(' · ~42')
  expect(costLabel(undefined)).toBe('')
  expect(costLabel({ tokens: 2094, hook: true })).toBe(' · ~2.1k +hook')
})

test('the panel shows each cost beside its item', async ($, on) => {
  const H = 'C:\\h\\', L = H + '.claude-toolkit\\', A = H + 'a\\'
  const files: Record<string, string> = {
    [L + 'projects.json']: JSON.stringify({ 'c:\\proj': { plugins: ['a@m'], skills: [], mcp: [] } }),
    [H + '.claude\\plugins\\installed_plugins.json']: JSON.stringify({ plugins: { 'a@m': [{ scope: 'user', installPath: H + 'a' }] } }),
    [A + '.claude-plugin\\plugin.json']: JSON.stringify({ skills: ['./more/s2'] }),
    [A + 'skills\\s1\\SKILL.md']: '---\ndescription: ' + 'x'.repeat(392) + '\n---\n', // "- a:s1: " + 392 = 400 chars
    [A + 'more\\s2\\SKILL.md']: '---\ndescription: ' + 'x'.repeat(392) + '\n---\n',
    [A + 'hooks\\hooks.json']: '{"hooks":{"SessionStart":[]}}',
  }
  const names = Object.keys(files)
  on('session.root', () => ({ value: 'C:\\proj' }))
  on('env.get', (_, e) => ({ value: e.name === 'USERPROFILE' ? 'C:\\h' : undefined }))
  on('fs.read', (_, e) => { const t = files[e.path]; if (t === undefined) throw new Error('ENOENT'); return { value: t } })
  on('fs.exists', (_, e) => ({ value: names.some(n => n === e.path || n.startsWith(e.path + '\\')) }))
  on('fs.list', (_, e) => {
    const kids = new Map<string, 'file' | 'dir'>()
    for (const n of names) if (n.startsWith(e.path + '\\')) { const [k, ...rest] = n.slice(e.path.length + 1).split('\\'); kids.set(k!, rest.length ? 'dir' : 'file') }
    if (!kids.size) throw new Error('ENOENT')
    return { value: [...kids].map(([name, kind]) => ({ name, kind, size: 0, mtimeMs: 0, isLink: false })) }
  })
  const ui = await $.ui.mount({
    plugin: 'project-toolkit', component: 'Pane', requestId: 'project-toolkit', surface: 'desktop',
    props: { title: 'Toolkit', isFocused: false, bodyColumns: 40, placement: 'dock', scroll: { offset: 0, bodyRows: 20 }, view: {} },
  })
  expect((await ui.find({ type: 'Text', text: /\+hook$/ }))?.text).toBe(' · ~200 +hook')
  expect((await ui.find({ type: 'Text', text: /^On here/ }))?.text).toContain('~200 tokens')
  await ui.unmount()
})

test('a new user with no presets gets the panel straight away', async ($, on) => {
  const opened: string[] = []
  on('session.root', () => ({ value: 'C:\\new-proj' }))
  on('env.get', (_, e) => ({ value: e.name === 'USERPROFILE' ? 'C:\\h' : undefined }))
  on('fs.read', () => { throw new Error('ENOENT') })
  on('fs.list', () => { throw new Error('ENOENT') })
  on('fs.exists', () => ({ value: false }))
  on('ui.open', (_, e) => { opened.push(e.id); return { value: { isPlaced: true } } })
  on('ui.toast', () => ({ value: undefined }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  const clock = mock.clock(on)
  await $.turn.start({ turnId: 't1', prompt: 'hi' } as never)
  await clock.advance(10)
  expect(opened).toEqual(['project-toolkit'])
})

test('an unchosen folder shows the plugins that really load, and the first change keeps them', async ($, on) => {
  expect(enabledBySettings(['a@m', 'b@m', 'c@m'], { enabledPlugins: { 'a@m': true, 'b@m': true, 'gone@m': true } }, {}, { enabledPlugins: { 'b@m': false } })).toEqual(['a@m'])
  const files: Record<string, string> = {
    'C:\\h\\.claude\\settings.json': JSON.stringify({ enabledPlugins: { 'a@m': true } }),
    'C:\\h\\.claude\\plugins\\installed_plugins.json': JSON.stringify({ plugins: { 'a@m': [], 'b@m': [] } }),
  }
  on('session.root', () => ({ value: 'C:\\new-proj' }))
  on('env.get', (_, e) => ({ value: e.name === 'USERPROFILE' ? 'C:\\h' : undefined }))
  on('fs.read', (_, e) => { const t = files[e.path]; if (t === undefined) throw new Error('ENOENT'); return { value: t } })
  on('fs.write', (_, e) => { files[e.path] = String(e.text); return { value: undefined } })
  on('fs.list', () => { throw new Error('ENOENT') })
  on('fs.exists', () => ({ value: false }))
  on('ui.toast', () => ({ value: undefined }))
  const ui = await $.ui.mount({
    plugin: 'project-toolkit', component: 'Pane', requestId: 'project-toolkit', surface: 'desktop',
    props: { title: 'Toolkit', isFocused: false, bodyColumns: 40, placement: 'dock', scroll: { offset: 0, bodyRows: 20 }, view: {} },
  })
  expect((await ui.find({ type: 'Text', text: /^ 1\/2$/ }))?.text).toBe(' 1/2')
  expect(await ui.find({ type: 'Text', text: /global settings$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Up to date/ })).toBeDefined()
  await ui.press({ key: 't:plugin:b@m' })
  expect(JSON.parse(files['C:\\h\\.claude-toolkit\\projects.json'] ?? '{}')['c:\\new-proj'].plugins).toEqual(['a@m', 'b@m'])
  await ui.unmount()
})

test('a folder name that cmd would split is never passed to it', async () => {
  expect(cmdSafe(['cmd', '/c', 'rmdir', '/s', '/q', 'C:\\work\\R&D\\.claude\\skills\\x'])).toBe(false)
  expect(cmdSafe(['cmd', '/c', 'rmdir', 'C:\\a,b'])).toBe(false)
  expect(cmdSafe(['cmd', '/c', 'mklink', '/J', 'C:\\My Work (new)\\x', 'C:\\lib\\x'])).toBe(true)
})

test('a project file with a typo is left exactly as it was', async ($, on) => {
  const broken = '{ "mcpServers": { "mine": {} }, }', wrote: string[] = []
  const files: Record<string, string> = {
    'C:\\p\\.mcp.json': broken,
    'C:\\h\\.claude-toolkit\\mcp-library.json': '{"mcpServers":{"lib":{}}}',
  }
  on('session.root', () => ({ value: 'C:\\p' }))
  on('env.get', (_, e) => ({ value: e.name === 'USERPROFILE' ? 'C:\\h' : undefined }))
  on('fs.read', (_, e) => { const t = files[e.path]; if (t === undefined) throw new Error('ENOENT'); return { value: t } })
  on('fs.write', (_, e) => { wrote.push(e.path); files[e.path] = String(e.text); return { value: undefined } })
  on('fs.list', () => { throw new Error('ENOENT') })
  on('fs.exists', (_, e) => ({ value: e.path in files }))
  on('ui.toast', () => ({ value: undefined }))
  on('session.usage', () => { throw new Error('none') })
  const ui = await $.ui.mount({
    plugin: 'project-toolkit', component: 'Pane', requestId: 'project-toolkit', surface: 'desktop',
    props: { title: 'Toolkit', isFocused: false, bodyColumns: 40, placement: 'dock', scroll: { offset: 0, bodyRows: 20 }, view: {} },
  })
  await ui.press({ key: 'tab:mcp' })
  await ui.press({ key: 't:mcp:lib' })
  expect(files['C:\\p\\.mcp.json']).toBe(broken)
  expect(wrote).toEqual(['C:\\h\\.claude-toolkit\\projects.json'])
  await ui.unmount()
})

test('a real worktree uses its main repo\'s choice', async ($, on) => {
  const files: Record<string, string> = {
    'C:\\wt\\.git': 'gitdir: C:/web/.git/worktrees/wt\n',
    'C:\\web\\.git\\worktrees\\wt\\gitdir': 'C:/wt/.git\n',
    'C:\\h\\.claude-toolkit\\projects.json': JSON.stringify({ 'c:\\web': { plugins: [], skills: [], mcp: [] } }),
  }
  on('session.root', () => ({ value: 'C:\\wt' }))
  on('env.get', (_, e) => ({ value: e.name === 'USERPROFILE' ? 'C:\\h' : undefined }))
  on('fs.read', (_, e) => { const t = files[e.path]; if (t === undefined) throw new Error('ENOENT'); return { value: t } })
  on('fs.list', () => { throw new Error('ENOENT') })
  on('fs.exists', (_, e) => ({ value: e.path in files }))
  const ui = await $.ui.mount({
    plugin: 'project-toolkit', component: 'Pane', requestId: 'project-toolkit', surface: 'desktop',
    props: { title: 'Toolkit', isFocused: false, bodyColumns: 40, placement: 'dock', scroll: { offset: 0, bodyRows: 20 }, view: {} },
  })
  expect(!!(await ui.find({ type: 'Text', text: /from web$/ }))).toBe(true)
  await ui.unmount()
})

test('a folder that only claims to be a worktree does not get that repo\'s choice', async ($, on) => {
  const files: Record<string, string> = {
    'C:\\wt\\.git': 'gitdir: C:/web/.git/worktrees/wt\n',
    'C:\\web\\.git\\worktrees\\wt\\gitdir': 'C:/other/.git\n',
    'C:\\h\\.claude-toolkit\\projects.json': JSON.stringify({ 'c:\\web': { plugins: [], skills: [], mcp: [] } }),
  }
  on('session.root', () => ({ value: 'C:\\wt' }))
  on('env.get', (_, e) => ({ value: e.name === 'USERPROFILE' ? 'C:\\h' : undefined }))
  on('fs.read', (_, e) => { const t = files[e.path]; if (t === undefined) throw new Error('ENOENT'); return { value: t } })
  on('fs.list', () => { throw new Error('ENOENT') })
  on('fs.exists', (_, e) => ({ value: e.path in files }))
  const ui = await $.ui.mount({
    plugin: 'project-toolkit', component: 'Pane', requestId: 'project-toolkit', surface: 'desktop',
    props: { title: 'Toolkit', isFocused: false, bodyColumns: 40, placement: 'dock', scroll: { offset: 0, bodyRows: 20 }, view: {} },
  })
  expect(!!(await ui.find({ type: 'Text', text: /from web$/ }))).toBe(false)
  await ui.unmount()
})

test('a .git file cannot make the toolkit read a network or odd path', async ($, on) => {
  for (const bad of ['//evil/share/.git/worktrees/x', '\\\\evil\\share\\.git\\worktrees\\x', '\\\\?\\UNC\\evil\\s\\.git\\worktrees\\x', '../m/.git/worktrees/x', 'C:/a/../b/.git/worktrees/x', 'C:/a/.git/worktrees/x/../../y'])
    expect(mainFromGitFile('gitdir: ' + bad)).toBe(undefined)
  const reads: string[] = []
  on('session.root', () => ({ value: 'C:\\dl' }))
  on('env.get', (_, e) => ({ value: e.name === 'USERPROFILE' ? 'C:\\h' : undefined }))
  on('fs.read', (_, e) => { reads.push(e.path); if (e.path === 'C:\\dl\\.git') return { value: 'gitdir: //evil/share/.git/worktrees/x\n' }; throw new Error('ENOENT') })
  on('fs.list', () => { throw new Error('ENOENT') })
  on('fs.exists', (_, e) => ({ value: e.path === 'C:\\dl\\.git' }))
  const ui = await $.ui.mount({
    plugin: 'project-toolkit', component: 'Pane', requestId: 'project-toolkit', surface: 'desktop',
    props: { title: 'Toolkit', isFocused: false, bodyColumns: 40, placement: 'dock', scroll: { offset: 0, bodyRows: 20 }, view: {} },
  })
  expect(reads).toContain('C:\\dl\\.git')
  expect(reads.filter(p => p.includes('evil'))).toEqual([])
  await ui.unmount()
})
