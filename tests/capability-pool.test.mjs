import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { GrillGate, createGrillCardTool, formatGrillAnswers } from '../index.js'
import {
  CapabilityPool, buildCapabilitySnapshot, formatCapabilities, snapshotPaths, isAffirmativeFinal,
  createRouteTool, createCatalogTool, createLoadSkillTool, createLoadPluginTool,
  ROUTER_TOOL_NAME, CATALOG_TOOL_NAME, LOAD_SKILL_TOOL_NAME, LOAD_PLUGIN_TOOL_NAME, LAZY_PRESET_ID,
} from '../capability-pool.js'

function deferred() {
  let resolve, reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}
async function flush() { await new Promise(r => setTimeout(r, 0)) }

function fixture() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-cap-'))
  process.env.DSH_HOME = tmp
  const tools = [
    { name: 'read', description: 'Read a file.' },
    { name: 'write', description: 'Write a file.' },
    { name: 'edit', description: 'Edit a file.' },
    { name: 'read_image', description: 'Read an image.' },
    { name: 'pwsh', description: 'Run PowerShell.' },
    { name: 'web_search', description: 'Search the web.' },
    { name: ROUTER_TOOL_NAME, description: 'router' },
  ]
  const skills = [
    { name: 'alpha-skill', description: 'Alpha skill short description.', source: 'custom', invocation: { modelInvocable: true, userInvocable: true } },
    { name: 'hidden-skill', description: 'User-only skill.', source: 'custom', invocation: { modelInvocable: false, userInvocable: true } },
    { name: 'beta-skill', description: 'Beta skill short description.', source: 'custom', invocation: { modelInvocable: true, userInvocable: true } },
  ]
  const bodies = {
    'alpha-skill': { name: 'alpha-skill', description: 'Alpha skill short description.', content: 'ALPHA BODY', provider: 'test', resourceBase: { kind: 'directory', path: 'C:/skills/alpha' } },
    'beta-skill': { name: 'beta-skill', description: 'Beta skill short description.', content: 'BETA BODY', provider: 'test' },
  }
  const bundles = [
    {
      name: 'demo-plugin', enabled: true, installed: true, availability: 'profile',
      meta: { title: 'Demo Plugin', description: 'Does demo things.' },
      rows: [{ rowId: 'fs', moduleName: '@deepseek-ai/dsh-tool-fs' }, { rowId: 'pwsh', moduleName: '@deepseek-ai/dsh-tool-pwsh' }],
    },
    { name: 'disabled-plugin', enabled: false, installed: true, availability: 'profile', description: 'Off.', rows: [] },
  ]
  const presetState = { value: null }
  const services = {
    tools: { getAll: () => tools },
    skills: {
      list: async () => skills,
      get: async (name) => bodies[name],
    },
    pluginManager: { listBundles: async () => bundles },
    // Records the latest agent-preset selection, like the host registry does.
    agentPresets: { presetForSession: () => presetState.value },
  }
  const ctx = {
    get(name) { return services[name] },
    userQuestions: { ask: async (request) => ({ answers: request.questions.map(q => ({ id: q.id, selected: [q.options[0].label.replace(/\s*\(Recommended\)\s*$/, '')] })) }) },
  }
  const modes = new WeakMap()
  const gate = new GrillGate(modes, ctx)
  const pool = new CapabilityPool({ ctx, modes, gate, formatter: formatGrillAnswers })
  const session = { id: 'lazy-1', header: { agentPreset: LAZY_PRESET_ID, delegationDepth: 0 } }
  const followups = []
  const agent = { session, followup(message) { followups.push(message) } }
  const exec = (name) => ({ name, agent, signal: new AbortController().signal })
  const toolCtx = { get: ctx.get, userQuestions: ctx.userQuestions, logger: { warn() {} } }
  const cardTool = createGrillCardTool(toolCtx, modes, gate, pool)
  return { tmp, tools, skills, bodies, bundles, services, presetState, ctx, modes, gate, pool, session, agent, followups, exec, cardTool, toolCtx,
    routeTool: createRouteTool(pool), catalogTool: createCatalogTool(pool), loadSkillTool: createLoadSkillTool(pool), loadPluginTool: createLoadPluginTool(pool) }
}

test('light layer: compact snapshot from live registries, filtered and written to memory files', async () => {
  const f = fixture()
  const snap = await buildCapabilitySnapshot(f.ctx, f.agent, new AbortController().signal)
  assert.deepEqual(snap.skills.map(s => s.name), ['alpha-skill', 'beta-skill'])
  assert.deepEqual(snap.plugins.map(p => p.id), ['demo-plugin'])
  assert.deepEqual(snap.plugins[0].tools, ['edit', 'pwsh', 'read', 'read_image', 'write'])
  assert.ok(snap.plugins[0].description.includes('Does demo things'))
  const result = await f.pool.catalog(f.agent, new AbortController().signal, { kind: 'skills', query: 'alpha' })
  assert.match(result.text, /alpha-skill: Alpha skill short description/)
  assert.doesNotMatch(result.text, /beta-skill/)
  const paths = snapshotPaths()
  assert.ok(fs.existsSync(paths.json))
  assert.ok(fs.existsSync(paths.markdown))
  const onDisk = JSON.parse(fs.readFileSync(paths.json, 'utf8'))
  assert.equal(onDisk.skills.length, 2)
  assert.ok(fs.readFileSync(paths.markdown, 'utf8').includes('## Plugins'))
})

test('hard allowlist lifecycle: routing → direct / interview → final confirmation → active pool', async () => {
  const f = fixture()
  f.pool.onUserMessage(f.session, { type: 'user/message', data: { content: [{ type: 'text', text: 'hello' }], source: { kind: 'user' } } })
  assert.equal(f.pool.stateFor(f.session).phase, 'routing')
  assert.equal(f.pool.denial(f.exec(ROUTER_TOOL_NAME)), undefined)
  assert.match(f.pool.denial(f.exec('read')), /must be route_request/)
  assert.match(f.pool.denial(f.exec('write')), /must be route_request/)
  // direct answer
  await f.routeTool.execute({ decision: 'answer', understanding: 'simple question' }, f.exec(ROUTER_TOOL_NAME))
  assert.equal(f.pool.denial(f.exec('read')), undefined)
  assert.equal(f.pool.denial(f.exec('web_search')), undefined)
  assert.match(f.pool.denial(f.exec('write')), /direct-answer mode/)
  assert.match(f.pool.denial(f.exec(LOAD_SKILL_TOOL_NAME)), /direct-answer mode/)
  // new request → interview
  f.pool.onUserMessage(f.session, { type: 'user/message', data: { content: [{ type: 'text', text: 'build a plugin' }], source: { kind: 'user' } } })
  await f.routeTool.execute({ decision: 'interview', understanding: 'build a plugin' }, f.exec(ROUTER_TOOL_NAME))
  assert.equal(f.pool.denial(f.exec(CATALOG_TOOL_NAME)), undefined)
  assert.equal(f.pool.denial(f.exec('read')), undefined)
  assert.equal(f.pool.denial(f.exec('grill_me')), undefined)
  assert.match(f.pool.denial(f.exec('write')), /pool is not confirmed/)
  // Loaders pass the guard in the interview so the tool itself answers with
  // its explicit `locked` status instead of a generic allowlist error.
  assert.equal(f.pool.denial(f.exec(LOAD_SKILL_TOOL_NAME)), undefined)
  assert.equal(f.pool.denial(f.exec(LOAD_PLUGIN_TOOL_NAME)), undefined)
  // final card: show, verify pending lock, confirm
  const d = deferred()
  f.toolCtx.userQuestions.ask = () => d.promise
  const shown = await f.cardTool.execute({ final: true, plan: '1. Do work', pool: { skills: ['alpha-skill'], plugins: ['demo-plugin'] } }, f.exec('grill_me'))
  assert.equal(shown.status, 'pending')
  assert.match(f.pool.denial(f.exec('pwsh')), /card is already open/)
  d.resolve({ answers: [{ id: 'confirm', selected: ['Да, приступай'], custom: '' }] })
  await flush()
  assert.equal(f.pool.stateFor(f.session).phase, 'active')
  assert.equal(f.pool.denial(f.exec('pwsh')), undefined)
  assert.equal(f.pool.denial(f.exec('write')), undefined)
  assert.equal(f.pool.denial(f.exec(LOAD_SKILL_TOOL_NAME)), undefined)
  assert.equal(f.pool.denial(f.exec(LOAD_PLUGIN_TOOL_NAME)), undefined)
  assert.match(f.pool.denial(f.exec('still-not-in-pool')), /not in this session pool/)
  assert.equal(f.followups.length, 1)
  assert.match(f.followups[0].content[0].text, /Пул подтверждён/)
  assert.equal(f.followups[0].source.kind, 'grill-me-answer')
})

test('final card: invalid pool is rejected, negative answer keeps tools locked', async () => {
  const f = fixture()
  await f.routeTool.execute({ decision: 'interview', understanding: 'x' }, f.exec(ROUTER_TOOL_NAME))
  const bad = await f.cardTool.execute({ final: true, plan: 'p', pool: { skills: ['nope'], plugins: ['nope'], tools: ['nope'] } }, f.exec('grill_me'))
  assert.equal(bad.status, 'invalid')
  assert.match(bad.message, /unknown skill: nope/)
  assert.match(bad.message, /unknown plugin: nope/)
  assert.match(bad.message, /unknown tool: nope/)
  const d = deferred()
  f.toolCtx.userQuestions.ask = () => d.promise
  const shown = await f.cardTool.execute({ final: true, plan: 'p', pool: { skills: ['alpha-skill'], tools: ['pwsh'] } }, f.exec('grill_me'))
  assert.equal(shown.status, 'pending')
  d.resolve({ answers: [{ id: 'confirm', selected: ['Нет, скорректировать'], custom: '' }] })
  await flush()
  assert.equal(f.pool.stateFor(f.session).phase, 'interview')
  assert.match(f.pool.denial(f.exec('pwsh')), /pool is not confirmed/)
  assert.match(f.followups[0].content[0].text, /Пул НЕ подтверждён/)
})

test('active phase expands the pool on demand: load_skill/load_plugin with reason, plan records it', async () => {
  const f = fixture()
  await f.routeTool.execute({ decision: 'interview', understanding: 'x' }, f.exec(ROUTER_TOOL_NAME))
  await f.cardTool.execute({ final: true, plan: '1. Base plan', pool: { skills: ['alpha-skill'] } }, f.exec('grill_me'))
  await flush()
  const st = f.pool.stateFor(f.session)
  assert.equal(st.phase, 'active')
  assert.match(f.pool.denial(f.exec('pwsh')), /not in this session pool/)
  // skill in pool loads full body
  const loaded = await f.loadSkillTool.execute({ name: 'alpha-skill' }, f.exec(LOAD_SKILL_TOOL_NAME))
  assert.equal(loaded.status, 'ok')
  assert.match(loaded.message, /ALPHA BODY/)
  assert.match(loaded.message, /Base directory for this skill: C:\/skills\/alpha/)
  // another skill expands the pool automatically
  const beta = await f.loadSkillTool.execute({ name: 'beta-skill', reason: 'need beta for step 2' }, f.exec(LOAD_SKILL_TOOL_NAME))
  assert.equal(beta.status, 'ok')
  assert.ok(st.allowedSkills.has('beta-skill'))
  assert.match(st.plan, /\[skill\+beta-skill\] need beta for step 2/)
  // connecting an installed plugin unlocks its tools and records the reason
  const plug = await f.loadPluginTool.execute({ plugin: 'demo-plugin', reason: 'need pwsh' }, f.exec(LOAD_PLUGIN_TOOL_NAME))
  assert.equal(plug.status, 'ok')
  assert.match(plug.message, /Пул расширен/)
  assert.equal(f.pool.denial(f.exec('pwsh')), undefined)
  assert.equal(f.pool.denial(f.exec('write')), undefined)
  assert.match(st.plan, /\[plugin\+demo-plugin\] need pwsh/)
  // unknown plugin is not installed by us
  const missing = await f.loadPluginTool.execute({ plugin: 'not-installed' }, f.exec(LOAD_PLUGIN_TOOL_NAME))
  assert.equal(missing.status, 'error')
  assert.match(missing.message, /separate explicit user request/)
})

test('load tools are locked before confirmation and non-lazy sessions stay unrestricted', async () => {
  const f = fixture()
  // non-lazy session: no pool guard
  const standard = { id: 'std', header: { agentPreset: 'standard' } }
  assert.equal(f.pool.denial({ name: 'write', agent: { session: standard } }), undefined)
  const routeNoop = await f.routeTool.execute({ decision: 'answer', understanding: 'x' }, { agent: { session: standard } })
  assert.equal(routeNoop.status, 'noop')
  const normalLoad = await f.loadSkillTool.execute({ name: 'alpha-skill' }, { agent: { session: standard, followup() {} } })
  assert.equal(normalLoad.status, 'ok')
  assert.match(normalLoad.message, /ALPHA BODY/)
  // lazy interview: loaders locked
  await f.routeTool.execute({ decision: 'interview', understanding: 'x' }, f.exec(ROUTER_TOOL_NAME))
  const lockedSkill = await f.loadSkillTool.execute({ name: 'alpha-skill' }, f.exec(LOAD_SKILL_TOOL_NAME))
  assert.equal(lockedSkill.status, 'locked')
  const lockedPlugin = await f.loadPluginTool.execute({ plugin: 'demo-plugin' }, f.exec(LOAD_PLUGIN_TOOL_NAME))
  assert.equal(lockedPlugin.status, 'locked')
  // unknown skill / user-only skill errors
  const unknown = await f.loadSkillTool.execute({ name: 'ghost-skill' }, f.exec(LOAD_SKILL_TOOL_NAME))
  assert.equal(unknown.status, 'error')
  const hidden = await f.loadSkillTool.execute({ name: 'hidden-skill' }, f.exec(LOAD_SKILL_TOOL_NAME))
  assert.equal(hidden.status, 'error')
  assert.match(hidden.message, /not available for model invocation/)
})

test('a preset recorded by selection wins over the session creation header', async () => {
  const f = fixture()
  // The user created the session under the default ptc and then picked
  // Capability Pool in the mode picker before the first turn: the header stays
  // ptc while the registry records capability-pool.
  const session = { id: 'switched', header: { agentPreset: 'ptc', delegationDepth: 0 } }
  const agent = { session, followup() {} }
  const exec = (name) => ({ name, agent, signal: new AbortController().signal })
  assert.equal(f.pool.isLazy(session), false)
  f.presetState.value = LAZY_PRESET_ID
  assert.equal(f.pool.isLazy(session), true)
  // The classic per-turn gate must stay out of a lazy session.
  f.gate.onUserMessage(session, { type: 'user/message', data: { content: [{ type: 'text', text: 'build it' }], source: { kind: 'user' } } })
  assert.equal(f.gate.denial(exec('pwsh')), undefined)
  f.pool.onUserMessage(session, { type: 'user/message', data: { content: [{ type: 'text', text: 'build it' }], source: { kind: 'user' } } })
  assert.equal(f.pool.stateFor(session).phase, 'routing')
  assert.match(f.pool.denial(exec('pwsh')), /must be route_request/)
  assert.equal(f.pool.denial(exec(ROUTER_TOOL_NAME)), undefined)
  const routed = await f.routeTool.execute({ decision: 'interview', understanding: 'build it' }, exec(ROUTER_TOOL_NAME))
  assert.equal(routed.status, 'ok')
  // Before confirmation the loader reaches the tool and returns its own locked status.
  const locked = await f.loadSkillTool.execute({ name: 'alpha-skill' }, exec(LOAD_SKILL_TOOL_NAME))
  assert.equal(locked.status, 'locked')
  assert.equal(f.pool.denial(exec(LOAD_SKILL_TOOL_NAME)), undefined)
})

test('grill_me still requires route_request in lazy routing phase; off command bypasses restrictions', async () => {
  const f = fixture()
  f.pool.onUserMessage(f.session, { type: 'user/message', data: { content: [{ type: 'text', text: 'hi' }], source: { kind: 'user' } } })
  const early = await f.cardTool.execute({ frontierEmpty: true, understanding: 'x' }, f.exec('grill_me'))
  assert.equal(early.status, 'invalid')
  assert.match(early.message, /route_request/)
  f.modes.set(f.session, 'off')
  assert.equal(f.pool.denial(f.exec('write')), undefined)
  const off = await f.routeTool.execute({ decision: 'interview', understanding: 'x' }, f.exec(ROUTER_TOOL_NAME))
  assert.equal(off.status, 'noop')
})

test('affirmative final detection and phase prompts', () => {
  assert.equal(isAffirmativeFinal([{ selected: ['Да, приступай'], custom: '' }]), true)
  assert.equal(isAffirmativeFinal([{ selected: [], custom: 'да, подтверждаю' }]), true)
  assert.equal(isAffirmativeFinal([{ selected: ['Нет, скорректировать'], custom: '' }]), false)
  assert.equal(isAffirmativeFinal([{ selected: [], custom: 'нет, не подтверждаю' }]), false)
  assert.equal(isAffirmativeFinal([{ selected: [], custom: '' }]), false)
})
