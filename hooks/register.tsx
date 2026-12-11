import { atom, read, update } from 'claude-code'
import type { Register, EngineInterface } from 'claude-code'

// Per-folder allow-lists: a folder runs only what its choice lists (plus the toolkit).
// Choices live in ~/.claude-toolkit/projects.json. Each project gets its own files:
// library skills linked into .claude/skills, library MCP servers in .mcp.json, and
// .claude/settings.local.json turning plugins on/off, hiding unchosen global skills
// and approving its MCP servers. MCP servers and skills are also held back live by hooks.
const PANE = 'project-toolkit'
const ME = 'project-toolkit@'
const tick = atom({ plugin: 'project-toolkit', key: 'tick' } as const, 0)
const filter = atom({ plugin: 'project-toolkit', key: 'filter' } as const, 'all')
const tab = atom({ plugin: 'project-toolkit', key: 'tab' } as const, 'plugin')
const applied = atom({ plugin: 'project-toolkit', key: 'applied' } as const, '')
type $T = EngineInterface
type J = Record<string, any>
type Kind = 'plugin' | 'skill' | 'mcp'
export type Choice = { plugins: string[]; skills: string[]; mcp: string[] }
const EMPTY: Choice = { plugins: [], skills: [], mcp: [] }

const BS = String.fromCharCode(92)
const join = (...p: string[]) => p.join(BS)
const norm = (p: string) => p.split('/').join(BS).replace(/[\\]+$/, '').toLowerCase()
const readJson = async ($: $T, p: string): Promise<J> => {
  try { return JSON.parse(await $.fs.read(p)) } catch { return {} }
}
// For a file about to be rewritten: missing is {}, but one that does not parse throws, so
// a typo in someone's .mcp.json never costs them the rest of the file.
const readToEdit = async ($: $T, p: string): Promise<J> => {
  if (!(await $.fs.exists(p))) return {}
  const raw = await $.fs.read(p)
  if (!raw.trim()) return {}
  try { return JSON.parse(raw.replace(/^\uFEFF/, '')) } catch { throw new Error(p + ' is not valid JSON. Fix it first; nothing was changed in it.') }
}
const writeJson = ($: $T, p: string, j: J) => $.fs.write(p, JSON.stringify(j, null, 2) + '\n')
const dirs = async ($: $T, p: string): Promise<string[]> => {
  try { return (await $.fs.list(p)).filter(d => d.kind === 'dir' || d.isLink).map(d => d.name).filter(n => !n.startsWith('.')).sort() } catch { return [] }
}
// cmd reads these as syntax even inside an argument: "rmdir C:\R&D" would remove C:\R.
export const cmdSafe = (argv: string[]) => !argv.some(a => /[&|<>^%",;=\r\n]/.test(a))
const run = async ($: $T, argv: string[]) => {
  if (!cmdSafe(argv)) { $.ui.toast('Skills not linked: a folder name here has a character Windows commands misread (& | < > ^ % " , ; =).'); return }
  try { await $.process.run(argv) } catch {}
}

// ---- pure helpers (tested) ----
export const asChoice = (c: any): Choice | undefined =>
  c && Array.isArray(c.plugins) ? { plugins: c.plugins, skills: c.skills ?? [], mcp: c.mcp ?? [] } : undefined
// "gitdir: C:/repo/.git/worktrees/x" -> "C:\repo"
export const mainFromGitFile = (text: string): string | undefined => {
  const m = /gitdir:\s*(.+)/.exec(text)
  if (!m?.[1]) return
  const g = m[1].trim().split('/').join(BS)
  // The file may come from a stranger: only a plain path on a local drive is ever read. A
  // network path would make Windows sign in to whatever server it names.
  if (!/^[a-z]:\\[^:]*$/i.test(g) || g.split(BS).includes('..')) return
  const i = g.toLowerCase().lastIndexOf(BS + '.git' + BS + 'worktrees' + BS)
  return i > 0 ? g.slice(0, i) : undefined
}
// Two choices together: what this folder picked plus what is on in every project.
export const merge = (a: Choice, b: Choice): Choice => ({
  plugins: [...new Set([...a.plugins, ...b.plugins])],
  skills: [...new Set([...a.skills, ...b.skills])],
  mcp: [...new Set([...a.mcp, ...b.mcp])],
})
export const sameChoice = (a: Choice, b: Choice) => {
  const s = (c: Choice) => JSON.stringify([[...c.plugins].sort(), [...c.skills].sort(), [...c.mcp].sort()])
  return s(a) === s(b)
}
export const toolServer = (tool: string) => tool.startsWith('mcp__') ? tool.slice(5).split('__')[0] : undefined
// The project's .claude/settings.local.json, rewritten only where the toolkit decides:
// every installed plugin on or off, unchosen global skills "off", chosen library MCP
// servers approved. Everything else in the file is kept.
export const localSettings = (existing: J, inv: { installed: string[]; shadowed: string[]; globalSkills: string[]; libMcp: J }, c: Choice): J => {
  const out: J = { ...existing }
  const plugins: J = { ...(existing.enabledPlugins ?? {}) }
  for (const k of inv.installed) plugins[k] = c.plugins.includes(k)
  for (const k of inv.shadowed) plugins[k] = false
  if (Object.keys(plugins).length) out.enabledPlugins = plugins
  const skills: J = { ...(existing.skillOverrides ?? {}) }
  for (const k of inv.globalSkills) {
    if (!c.skills.includes(k)) skills[k] = 'off'
    else if (skills[k] === 'off') delete skills[k]
  }
  if (Object.keys(skills).length) out.skillOverrides = skills; else delete out.skillOverrides
  const lib = Object.keys(inv.libMcp)
  const mcp = [...((existing.enabledMcpjsonServers ?? []) as string[]).filter(k => !lib.includes(k)), ...c.mcp.filter(k => lib.includes(k))]
  if (mcp.length) out.enabledMcpjsonServers = mcp; else delete out.enabledMcpjsonServers
  return out
}
// "context7@claude-plugins-official" when "context7" is a toolkit MCP server: the plugin
// would run the same server a second time, so the MCP tab is where it is switched.
export const shadowedBy = (plugin: string, mcpNames: string[]) => mcpNames.includes(plugin.split('@')[0] ?? '')
// Installed plugins Claude Code loads by its own settings, later files winning.
export const enabledBySettings = (installed: string[], ...files: J[]): string[] => {
  const on: J = Object.assign({}, ...files.map(f => f.enabledPlugins ?? {}))
  return installed.filter(k => on[k] === true)
}
const sanitize = (n: string) => n.replace(/[^a-zA-Z0-9_-]/g, '_')
// Which governed server a tool's server part names: "context7" itself, or a plugin's
// copy of it, "plugin_<plugin>_context7" (as mcp.connect reads "plugin:<plugin>:context7").
export const governedServer = (srv: string, names: string[]) =>
  names.find(k => srv === sanitize(k) || (srv.startsWith('plugin_') && srv.endsWith('_' + sanitize(k))))

// ---- token costs (estimates: 4 characters a token) ----
// What one skill, command or agent adds to every chat: its "name: description" line in
// the listing. One only the user can call (disable-model-invocation) is not listed: 0.
export const listingCost = (text: string, name: string): number => {
  const fm = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1]
  if (fm === undefined) return 0
  if (/^disable-model-invocation:\s*['"]?true/m.test(fm)) return 0
  const value = (key: string) => {
    const m = new RegExp('^' + key + ':[ \\t]*(.*(?:\\r?\\n(?:[ \\t]+.*|(?=\\r?\\n)))*)', 'm').exec(fm)
    return (m?.[1] ?? '').replace(/^[>|][+-]?\s/, '').replace(/\s+/g, ' ').trim()
  }
  return Math.ceil(('- ' + name + ': ' + value('description') + ' ' + value('when_to_use')).trimEnd().length / 4)
}
export const short = (n: number) => n < 1000 ? String(n) : (n / 1000).toFixed(1) + 'k'
export type Cost = { tokens: number; hook?: boolean; onDemand?: boolean }
export const costLabel = (c: Cost | undefined) =>
  !c ? '' : ' · ~' + short(c.tokens) + (c.onDemand ? ' when used' : '') + (c.hook ? ' +hook' : '')
// Each connected server's tool definitions. Where tools load on demand, a server costs
// nothing until Claude looks one up: then the figure is what loading all of it takes.
export const mcpCosts = (tools: readonly { serverName: string; tokens: number; isLoaded: boolean }[]): Record<string, Cost> => {
  const out: Record<string, Cost> = {}
  for (const t of tools) {
    const k = t.serverName.split(':').pop() ?? t.serverName
    const was = out[k]
    out[k] = { tokens: (was?.tokens ?? 0) + t.tokens, onDemand: (was?.onDemand ?? true) && !t.isLoaded }
  }
  return out
}

// The desktop app warms each new chat up in <config>\spares\spare-xxxx, then moves it
// into the project. A spare is never a project: nothing is saved for it or asked in it.
export const isSpare = (cfg: string, root: string) => norm(root).startsWith(norm(cfg) + BS + 'spares' + BS)

// ---- cached state (module variables start over on reload, which is fine) ----
// The root is read live: the session can move folder after it starts.
let P: { cfg: string; root: string; lib: string; projSkills: string; projMcp: string; projLocal: string } | undefined
const paths = async ($: $T) => {
  const root = await $.session.root()
  if (P && P.root === root) return P
  const home = (await $.env.get('USERPROFILE')) ?? (await $.env.get('HOME')) ?? ''
  const cfg = (await $.env.get('CLAUDE_CONFIG_DIR')) ?? join(home, '.claude')
  candidatesP = undefined
  return (P = { cfg, root, lib: join(home, '.claude-toolkit'), projSkills: join(root, '.claude', 'skills'), projMcp: join(root, '.mcp.json'), projLocal: join(root, '.claude', 'settings.local.json') })
}
const inSpare = async ($: $T) => { const p = await paths($); return isSpare(p.cfg, p.root) }
let choices: J | undefined
const allChoices = async ($: $T) => (choices ??= await readJson($, join((await paths($)).lib, 'projects.json')))

// The folder itself, then its git repo root, then the main repo of a worktree.
let candidatesP: Promise<string[]> | undefined
const candidates = async ($: $T) => { await paths($); return candidatesP ??= (async () => {
  const { root } = await paths($)
  const out = [root]
  let d = root
  for (let i = 0; i < 30 && d; i++) {
    const g = join(d, '.git')
    if (await $.fs.exists(g)) {
      out.push(d)
      try {
        const file = await $.fs.read(g)
        const main = mainFromGitFile(file)
        // Any folder can claim to be a worktree; only a real one is named back by the main repo.
        const back = main && await $.fs.read(join((/gitdir:\s*(.+)/.exec(file)?.[1] ?? '').trim().split('/').join(BS), 'gitdir'))
        if (main && back && norm(back.trim()) === norm(g)) out.push(main)
      } catch { /* a .git dir, or a claim the main repo does not confirm */ }
      break
    }
    const up = d.slice(0, d.lastIndexOf(BS))
    if (!up || up === d || !up.includes(BS)) break
    d = up
  }
  return [...new Set(out.map(norm))]
})() }

// Which saved choice this folder uses: [choice, key it came from] or undefined.
const resolve = async ($: $T): Promise<[Choice, string] | undefined> => {
  const all = await allChoices($)
  for (const k of await candidates($)) { const c = asChoice(all[k]); if (c) return [c, k] }
}
// What is on in every project: ~/.claude-toolkit/defaults.json, read fresh (it is tiny).
const defaultsPath = async ($: $T) => join((await paths($)).lib, 'defaults.json')
const defaults = async ($: $T) => asChoice(await readJson($, await defaultsPath($))) ?? EMPTY
const own = async ($: $T) => (await resolve($))?.[0] ?? EMPTY
// What runs here: the folder's own choice plus the defaults.
const current = async ($: $T) => merge(await own($), await defaults($))
const save = async ($: $T, c: Choice, hard?: string) => {
  const p = await paths($)
  if (isSpare(p.cfg, p.root)) { $.ui.toast('This chat is not in a project folder yet, so nothing was saved.'); return false }
  // re-read: another chat may have saved since this one cached the file
  const all = (choices = await readToEdit($, join(p.lib, 'projects.json')))
  all[norm(p.root)] = c
  await writeJson($, join(p.lib, 'projects.json'), all)
  await syncProject($, merge(c, await defaults($)), hard)
  return true
}

// What the toolkit governs: installed plugins, global + library skills and MCP servers.
let known: { globalMcp: J; libMcp: J; libSkills: string[]; globalSkills: string[]; installed: string[]; shadowed: string[] } | undefined
const inventory = async ($: $T, fresh = false) => {
  if (known && !fresh) return known
  const p = await paths($)
  const globalMcp: J = (await readJson($, join(p.cfg, '.claude.json'))).mcpServers ?? {}
  const libMcp: J = (await readJson($, join(p.lib, 'mcp-library.json'))).mcpServers ?? {}
  const mcpNames = [...Object.keys(globalMcp), ...Object.keys(libMcp)]
  const all = Object.keys((await readJson($, join(p.cfg, 'plugins', 'installed_plugins.json'))).plugins ?? {}).filter(k => !k.startsWith(ME)).sort()
  return (known = {
    installed: all.filter(k => !shadowedBy(k, mcpNames)),
    shadowed: all.filter(k => shadowedBy(k, mcpNames)),
    globalMcp,
    libMcp,
    libSkills: await dirs($, join(p.lib, 'skills-library')),
    globalSkills: (await dirs($, join(p.cfg, 'skills'))).filter(n => n !== 'synced'), // synced: the app's claude.ai copies, not a skill
  })
}

// Token cost of each plugin and skill, read from its files once per opening of the panel.
const text = async ($: $T, p: string) => { try { return await $.fs.read(p) } catch { return undefined } }
const sum = (ns: number[]) => ns.reduce((a, b) => a + b, 0)
const pluginCost = async ($: $T, dir: string, name: string): Promise<Cost> => {
  const man = await readJson($, join(dir, '.claude-plugin', 'plugin.json'))
  const at = (rel: string) => join(dir, ...rel.split('/').filter(x => x && x !== '.'))
  // skills/ plus what the manifest names: a skill's own folder, or a folder of them
  const skillDirs = new Set((await dirs($, join(dir, 'skills'))).map(n => join(dir, 'skills', n)))
  for (const rel of [man.skills ?? []].flat() as string[]) {
    const d = at(rel)
    if (await $.fs.exists(join(d, 'SKILL.md'))) skillDirs.add(d)
    else for (const n of await dirs($, d)) skillDirs.add(join(d, n))
  }
  // ponytail: commands and agents from their default folders only; read the manifest's own lists if a plugin moves them
  const md = async (sub: string) => {
    try { return (await $.fs.list(join(dir, sub))).filter(f => f.name.endsWith('.md')).map(f => join(dir, sub, f.name)) } catch { return [] }
  }
  const files = [...[...skillDirs].map(d => [join(d, 'SKILL.md'), d.split(BS).pop() ?? '']), ...[...await md('commands'), ...await md('agents')].map(f => [f, (f.split(BS).pop() ?? '').slice(0, -3)])] as [string, string][]
  const tokens = sum(await Promise.all(files.map(async ([f, n]) => listingCost(await text($, f) ?? '', name + ':' + n))))
  const hooks = typeof man.hooks === 'string' ? await text($, at(man.hooks)) : man.hooks ? JSON.stringify(man.hooks) : await text($, join(dir, 'hooks', 'hooks.json'))
  return { tokens, hook: !!hooks?.includes('"SessionStart"') }
}
let costsP: Promise<Record<string, Cost>> | undefined
const fileCosts = ($: $T) => (costsP ??= (async () => {
  const p = await paths($)
  const inv = await inventory($)
  const entries: J = (await readJson($, join(p.cfg, 'plugins', 'installed_plugins.json'))).plugins ?? {}
  const out: Record<string, Cost> = {}
  await Promise.all([
    ...inv.installed.map(async k => {
      const es: J[] = [entries[k] ?? []].flat()
      const e = es.find(x => x.projectPath && norm(x.projectPath) === norm(p.root)) ?? es.find(x => x.scope === 'user') ?? es[0]
      if (e?.installPath && (await $.fs.exists(e.installPath))) out['plugin:' + k] = await pluginCost($, e.installPath, k.split('@')[0] ?? k)
    }),
    ...[...new Set([...inv.globalSkills, ...inv.libSkills])].map(async s => {
      const t = await text($, join(inv.globalSkills.includes(s) ? join(p.cfg, 'skills') : join(p.lib, 'skills-library'), s, 'SKILL.md'))
      if (t !== undefined) out['skill:' + s] = { tokens: listingCost(t, s) }
    }),
  ])
  return out
})().catch(() => ({})))
// MCP tools are only known for servers connected in this chat ("summary" is counted locally, no request).
const serverCosts = async ($: $T) => {
  try { return mcpCosts((await $.session.usage({ breakdown: 'summary' })).context.breakdown?.mcpTools ?? []) } catch { return {} }
}

// What a folder with no choice really runs: plugins follow Claude Code's own settings, while
// governed skills and MCP servers are held back. The first change here starts from this.
const unchosen = async ($: $T): Promise<Choice> => {
  const p = await paths($)
  const files = await Promise.all([join(p.cfg, 'settings.json'), join(p.root, '.claude', 'settings.json'), p.projLocal].map(f => readJson($, f)))
  return { ...EMPTY, plugins: enabledBySettings((await inventory($)).installed, ...files) }
}

// Library skills are linked (a junction), not copied, so library edits show everywhere.
// Library MCP servers go in the project's .mcp.json. Only library items are touched.
// A plugin's own folder is skipped: its .mcp.json and .claude ship with the plugin.
const syncProject = async ($: $T, c: Choice, hard?: string) => {
  const p = await paths($)
  if (await $.fs.exists(join(p.root, '.claude-plugin', 'plugin.json'))) return
  const inv = await inventory($)
  let m: J, before: J
  try { m = await readToEdit($, p.projMcp); before = await readToEdit($, p.projLocal) }
  catch (err) { $.ui.toast('Toolkit not applied here: ' + String(err)); return }
  for (const s of inv.libSkills) {
    if (inv.globalSkills.includes(s)) continue
    const dest = join(p.projSkills, s)
    const has = await $.fs.exists(dest)
    if (c.skills.includes(s) && !has) {
      await run($, ['cmd', '/c', 'mkdir', p.projSkills])
      await run($, ['cmd', '/c', 'mklink', '/J', dest, join(p.lib, 'skills-library', s)])
    } else if (!c.skills.includes(s) && has) {
      await run($, ['cmd', '/c', 'rmdir', dest]) // a junction goes; an old real copy stays...
      if (hard === s && (await $.fs.exists(dest))) { // ...unless switched off by hand, and they say so
        const ans = await $.ui.ask('This project has its own copy of the skill "' + s + '", not a link. Delete that folder for good?', { options: ['Keep it', 'Delete it'], header: 'Skill copy' }).catch(() => '')
        if (ans === 'Delete it') await run($, ['cmd', '/c', 'rmdir', '/s', '/q', dest])
      }
    }
  }
  const servers: J = m.mcpServers ?? {}
  let changed = false
  for (const k of Object.keys(inv.libMcp)) {
    // a chosen server follows the library's current entry (a key moved to ${VAR}, say)
    if (c.mcp.includes(k) && JSON.stringify(servers[k]) !== JSON.stringify(inv.libMcp[k])) { servers[k] = inv.libMcp[k]; changed = true }
    if (!c.mcp.includes(k) && k in servers) { delete servers[k]; changed = true }
  }
  if (changed) await writeJson($, p.projMcp, { ...m, mcpServers: servers })
  const after = localSettings(before, inv, c)
  if (JSON.stringify(after) === JSON.stringify(before)) return
  try { await writeJson($, p.projLocal, after) }
  catch (err) { $.ui.toast('Could not write .claude/settings.local.json (' + String(err) + '). Ask Claude to apply this folder\'s toolkit.') }
}

// ---- presets ----
const presetsFile = async ($: $T) => join((await paths($)).lib, 'presets.json')
const presets = async ($: $T): Promise<Record<string, Choice>> => {
  const raw = await readJson($, await presetsFile($))
  const out: Record<string, Choice> = {}
  for (const [k, v] of Object.entries(raw)) { const c = asChoice(v); if (c) out[k] = c }
  return out
}
const usePreset = async ($: $T, name: string) => {
  const c = (await presets($))[name]
  if (!c) return false
  return save($, { plugins: [...c.plugins], skills: [...c.skills], mcp: [...c.mcp] })
}
const savePreset = async ($: $T) => {
  const opts = Object.keys(await presets($)).slice(0, 4)
  while (opts.length < 2) opts.push(opts.length ? 'My preset 2' : 'My preset')
  const name = (await $.ui.ask('Save this folder\'s toolkit as which preset? Pick one to overwrite, or type a new name under Other.', { options: opts, header: 'Preset' })).trim()
  if (!name) return
  const all = await readToEdit($, await presetsFile($))
  all[name] = (await resolve($))?.[0] ?? await unchosen($)
  await writeJson($, await presetsFile($), all)
  $.ui.toast('Saved preset "' + name + '".')
}

// Ask once, in the usual question pop-up, when a folder has no choice.
const CUSTOM = 'Customize…'
const asked = new Map<string, number>()
const pick = async ($: $T) => {
  if (await inSpare($) || (await resolve($))) return
  const key = norm((await paths($)).root)
  const n = asked.get(key) ?? 0
  if (n >= 2 || n < 0) return
  asked.set(key, -1) // asking now
  const names = Object.keys(await presets($))
  const folder = (await paths($)).root.split(BS).pop()
  if (!names.length) { // a question needs two options: with no presets there is nothing to ask, so go to the panel
    await update($, tab, () => 'plugin')
    const { isPlaced } = await $.ui.open({ id: PANE, title: 'Toolkit', focus: true, closeOnEscape: true })
    asked.set(key, isPlaced ? 2 : n + 1)
    if (isPlaced) $.ui.toast('No toolkit is chosen for "' + folder + '" yet. Pick what this project needs.')
    return
  }
  let ans: string
  try {
    ans = await $.ui.ask('No toolkit is chosen for "' + folder + '" yet. Which preset should it start with? Type another preset name under Other.', { options: [...names.slice(0, 3), CUSTOM], header: 'Toolkit' })
  } catch { asked.set(key, n + 1); return } // no one to ask yet, or dismissed: try once more later
  asked.set(key, 2)
  if (ans !== CUSTOM && (await usePreset($, ans))) return applyNow($)
  if (ans !== CUSTOM) $.ui.toast('No preset named "' + ans + '". Pick one in the panel.')
  await update($, tab, () => 'preset')
  await $.ui.open({ id: PANE, title: 'Toolkit', focus: true, closeOnEscape: true })
}

// ---- apply to the running chat ----
const lastApplied = async ($: $T): Promise<Choice> => {
  try { return asChoice(JSON.parse(await read($, applied))) ?? EMPTY } catch { return EMPTY }
}
const applyNow = async ($: $T) => {
  const now = await current($)
  const before = await lastApplied($)
  const inv = await inventory($)
  const governed = new Set([...Object.keys(inv.globalMcp), ...Object.keys(inv.libMcp)])
  const failed: string[] = []
  for (const s of now.mcp.filter(x => !before.mcp.includes(x) && governed.has(x))) {
    try { if (!(await $.mcp.connect(s)).isConnected) failed.push(s) } catch { failed.push(s) }
  }
  if (before.mcp.some(x => !now.mcp.includes(x))) $.ui.invalidate('tool.offer')
  const pluginsChanged = !sameChoice({ ...EMPTY, plugins: before.plugins }, { ...EMPTY, plugins: now.plugins })
  await update($, applied, () => JSON.stringify(now))
  await update($, tick, n => n + 1)
  $.ui.toast('Toolkit applied.' + (failed.length ? ' Needs a new chat: ' + failed.join(', ') + '.' : '') + (pluginsChanged ? ' Plugin changes load in a new chat.' : ''))
}

// Follow the session to wherever it is now: a move out of a spare (or /cd, a worktree
// move) picks up that folder's choice and applies it, or asks for one.
let seenRoot: string | undefined
const follow = async ($: $T, force = false) => {
  const root = norm(await $.session.root())
  if (root === seenRoot && !force) { if (!(await resolve($))) await pick($); return }
  seenRoot = root
  choices = undefined
  if (await inSpare($)) return
  const found = await resolve($)
  if (found) {
    const eff = await current($)
    await syncProject($, eff) // the folder's files catch up with its choice and the defaults (writes only on change)
    if (!sameChoice(await lastApplied($), eff)) await applyNow($)
  } else await pick($)
  await update($, tick, n => n + 1)
}
const followSoon = ($: $T, ms = 0) => { $.clock.after(ms, () => { follow($).catch(() => $.ui.toast('No toolkit chosen for this folder. Run /toolkit.')) }) }

// A row is off, on here, or on in all projects (a default).
type State = 'off' | 'on' | 'all'
type Row = { kind: Kind; name: string; on: boolean; state: State; tag?: string }
const field = { plugin: 'plugins', skill: 'skills', mcp: 'mcp' } as const
export const stateOf = (kind: Kind, name: string, c: Choice, d: Choice): State =>
  d[field[kind]].includes(name) ? 'all' : c[field[kind]].includes(name) ? 'on' : 'off'
// Enter steps a row: off -> on here -> on in all projects -> off. Answers the new [own, defaults].
export const step = (kind: Kind, name: string, c: Choice, d: Choice): [Choice, Choice] => {
  const f = field[kind]
  const without = (x: Choice): Choice => ({ ...x, [f]: x[f].filter(n => n !== name) })
  const st = stateOf(kind, name, c, d)
  if (st === 'off') return [{ ...c, [f]: [...c[f], name] }, d]
  if (st === 'on') return [without(c), { ...d, [f]: [...d[f], name] }]
  return [without(c), without(d)]
}
const rowsFor = async ($: $T, c: Choice, d: Choice): Promise<Row[]> => {
  const inv = await inventory($)
  const row = (kind: Kind, name: string, tag?: string): Row => {
    const state = stateOf(kind, name, c, d)
    return { kind, name, state, on: state !== 'off', tag }
  }
  const rows: Row[] = inv.installed.map(k => row('plugin', k))
  for (const s of inv.globalSkills) rows.push(row('skill', s))
  for (const s of inv.libSkills) if (!inv.globalSkills.includes(s)) rows.push(row('skill', s, 'library'))
  for (const k of Object.keys(inv.globalMcp)) rows.push(row('mcp', k))
  for (const k of Object.keys(inv.libMcp)) if (!(k in inv.globalMcp)) rows.push(row('mcp', k, 'library'))
  return rows
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'toolkit', description: 'Pick plugins, skills and MCP servers for this project' })
    const res = await next(e)
    const eff = await current($)
    await update($, applied, () => JSON.stringify(eff))
    seenRoot = undefined
    followSoon($, 1500)
    return res
  })

  // The app moved the chat (out of a spare, /cd, a worktree): use that folder's toolkit.
  on('classic.CwdChanged', async ($, e, next) => { const res = await next(e); followSoon($); return res })
  // Belt and braces: the first prompt in a moved chat checks too.
  on('turn.start', async ($, e, next) => { if (e.agentId === undefined) followSoon($); return next(e) })

  // Global and library MCP servers not chosen here stay unconnected.
  on('mcp.connect', async ($, e, next) => {
    const name = e.server.split(':').pop() ?? e.server
    const inv = await inventory($)
    if ((name in inv.globalMcp || name in inv.libMcp) && !(await current($)).mcp.includes(name))
      return { value: { isConnected: false as const, reason: 'disabled' as const, message: name + ' is off for this project (/toolkit).' } }
    return next(e)
  })

  // A server switched off mid-chat: its tools are hidden from the model at once.
  on('tool.offer', async ($, e, next) => {
    const srv = toolServer(e.tool)
    if (!srv) return next(e)
    const inv = await inventory($)
    const gov = governedServer(srv, [...Object.keys(inv.globalMcp), ...Object.keys(inv.libMcp)])
    if (gov && !(await current($)).mcp.includes(gov)) return { isOffered: false, breakPromptCache: true }
    return next(e)
  })

  // Global skills not chosen here answer that they are off.
  on('skill.prompt', async ($, e, next) => {
    const inv = await inventory($)
    if (inv.globalSkills.includes(e.skill) && !(await current($)).skills.includes(e.skill))
      return { text: 'The skill "' + e.skill + '" is switched off for this project in /toolkit. Tell the user and do not follow it.' }
    return next(e)
  })

  on('command.run', { command: 'toolkit' }, async $ => {
    choices = undefined
    P = undefined
    costsP = undefined
    await inventory($, true)
    if (!(await resolve($))) await update($, tab, () => 'preset')
    await $.ui.open({ id: PANE, title: 'Toolkit', focus: true, closeOnEscape: true })
    return { text: 'Toolkit opened.' }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button } = $.ui.resolve(e)
    await read($, tick)
    const kind = await read($, tab)
    const show = await read($, filter)
    const p = await paths($)
    const found = await resolve($)
    const c = found?.[0] ?? await unchosen($)
    const d = await defaults($)
    const all = await rowsFor($, c, d)
    const dirty = !sameChoice(await lastApplied($), merge(found?.[0] ?? EMPTY, d))
    const nice = (n: string) => n.split('@')[0]
    const bump = () => update($, tick, n => n + 1)

    const toggle = async (r: Row) => {
      try {
        const [n, nd] = step(r.kind, r.name, c, d)
        if (!sameChoice(nd, d)) await writeJson($, await defaultsPath($), nd)
        const ok = await save($, n, r.state === 'all' && r.tag === 'library' ? r.name : undefined)
        if (ok && r.state === 'on') $.ui.toast(nice(r.name) + ' is now on in all projects. Other projects pick it up when you open them.')
      } catch (err) { $.ui.toast('Toolkit could not change ' + nice(r.name) + ': ' + String(err)) }
      await bump()
    }

    const tabs: [string, string, string][] = [['preset', 'Presets', '0'], ['plugin', 'Plugins', '1'], ['skill', 'Skills', '2'], ['mcp', 'MCP', '3']]
    const where = isSpare(p.cfg, p.root)
      ? ' · this chat has not moved into a project yet'
      : found
        ? (found[1] === norm(p.root) ? '' : ' · from ' + found[1].split(BS).pop())
        : ' · nothing chosen yet: plugins follow your global settings, your own MCP servers and skills are off'
    const head = (
      <Box flexDirection="column">
        <Box flexDirection="row" flexWrap="wrap" columnGap={2}>
          {tabs.map(([k, label, hk]) => {
            const sec = all.filter(r => r.kind === k)
            return (
              <Button key={'tab:' + k} hotkey={hk} plain dimColor={k !== kind} onPress={() => update($, tab, () => k)}>
                <Text bold={k === kind} underline={k === kind}>{label}</Text>
                {k === 'preset' ? null : <Text dimColor>{' ' + sec.filter(r => r.on).length + '/' + sec.length}</Text>}
              </Button>
            )
          })}
        </Box>
        <Text dimColor>{p.root.split(BS).pop() + where}</Text>
        {dirty
          ? <Button key="apply" autoFocus onPress={() => applyNow($)}><Text color="green" bold>{'▶ Apply to this chat'}</Text></Button>
          : <Text dimColor>Up to date with this chat.</Text>}
      </Box>
    )

    if (kind === 'preset') {
      const ps = await presets($)
      const names = Object.keys(ps)
      const press = async (n: string) => { const ok = await usePreset($, n); await bump(); if (ok) $.ui.toast('Preset "' + n + '" chosen. Press Apply.') }
      return (
        <Box flexDirection="column">
          {head}
          <Box flexDirection="column" marginTop={1}>
            {names.length ? Object.entries(ps).map(([n, pc], i) => (
              <Button key={'preset:' + n} plain autoFocus={!dirty && i === 0 ? true : undefined} onPress={() => press(n)}>
                <Text color={sameChoice(pc, c) ? 'green' : undefined}>{(sameChoice(pc, c) ? '◉ ' : '○ ') + n}</Text>
                <Text dimColor>{' · ' + pc.plugins.length + ' plugins, ' + pc.skills.length + ' skills, ' + pc.mcp.length + ' MCP'}</Text>
              </Button>
            )) : <Text dimColor>No presets yet.</Text>}
            <Button key="save" plain onPress={() => savePreset($).catch(() => {}).then(bump)}><Text>{'+ Save this folder as a preset'}</Text></Button>
          </Box>
          <Text dimColor>Pick a preset, fine-tune in the other tabs, then Apply.</Text>
        </Box>
      )
    }

    const section = all.filter(r => r.kind === kind)
    const files: Record<string, Cost> = kind === 'mcp' ? {} : await fileCosts($)
    const servers: Record<string, Cost> = kind === 'mcp' ? await serverCosts($) : {}
    const costOf = (r: Row): Cost | undefined => r.kind === 'mcp' ? servers[sanitize(r.name)] ?? servers[r.name] : files[r.kind + ':' + r.name]
    const total = sum(section.filter(r => r.on).map(r => { const x = costOf(r); return !x || x.onDemand ? 0 : x.tokens }))
    const rows = section.filter(r => show === 'all' || (show === 'on') === r.on).sort((a, b) => a.name.localeCompare(b.name))
    const views: [string, string, string][] = [['all', 'All', 'a'], ['on', 'On', 'o'], ['off', 'Off', 'f']]
    return (
      <Box flexDirection="column">
        {head}
        <Box flexDirection="row" flexWrap="wrap" columnGap={2} marginTop={1}>
          <Text dimColor>Show</Text>
          {views.map(([v, label, k]) => (
            <Button key={'view:' + v} hotkey={k} plain dimColor={v !== show} onPress={() => update($, filter, () => v)}>
              <Text bold={v === show} underline={v === show}>{label}</Text>
            </Button>
          ))}
        </Box>
        <Box flexDirection="column" marginTop={1}>
          {rows.length ? rows.map((r, i) => (
            <Button key={'t:' + r.kind + ':' + r.name} plain autoFocus={!dirty && i === 0 ? true : undefined} onPress={() => toggle(r)}>
              <Text color={r.state === 'all' ? 'cyan' : r.on ? 'green' : undefined} dimColor={!r.on}>{r.state === 'all' ? '◆ ' : r.on ? '◉ ' : '○ '}</Text>
              <Text dimColor={!r.on}>{nice(r.name)}</Text>
              <Text dimColor>{costLabel(costOf(r))}</Text>
              {r.tag ? <Text dimColor>{' · ' + r.tag}</Text> : null}
              {!found && r.kind === 'plugin' && r.state === 'on' ? <Text dimColor>{' · global settings'}</Text> : null}
              {r.state === 'all' ? <Text color="cyan">{' · all projects'}</Text> : null}
            </Button>
          )) : <Text dimColor>Nothing here.</Text>}
        </Box>
        <Text dimColor>{'On here: ~' + short(total) + ' tokens in every chat (estimate).' + (kind === 'plugin' ? ' +hook: may add more text at chat start.' : kind === 'mcp' ? ' Only servers connected in this chat show a cost.' : '')}</Text>
        <Text dimColor>Enter: ○ off → ◉ on here → ◆ all projects · Apply makes it live · Esc close</Text>
      </Box>
    )
  })
}
