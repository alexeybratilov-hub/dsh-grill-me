/**
 * Capability-pool mode for dsh-grill-me 2.0.
 *
 * Active only in the `capability-pool` agent preset. The session starts light:
 * a deterministic first-call router decides between a direct answer and the
 * grill interview. The interview works from a compact "light layer" (names and
 * one-line descriptions of skills/plugins) and ends with a final card carrying
 * the task plan and the selected pool. Only after the user confirms that card
 * does the hard allowlist unlock the pool's tools and skills. During the active
 * phase the model may expand the pool itself through load_plugin/load_skill,
 * recording a reason in the plan. Installing new plugins always stays a
 * separate explicit user request.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const LAZY_PRESET_ID = 'capability-pool'
export const ROUTER_TOOL_NAME = 'route_request'
export const CATALOG_TOOL_NAME = 'list_capabilities'
export const LOAD_SKILL_TOOL_NAME = 'load_skill'
export const LOAD_PLUGIN_TOOL_NAME = 'load_plugin'
export const CAPABILITY_SECTION_NAME = 'workflow:capability-pool'
export const CAPABILITY_SECTION_ORDER = 712
export const GRILL_ANSWER_SOURCE = 'grill-me-answer'

/** Tools available for ordinary top-level work in every lazy phase (read-only research + session helpers). */
export const BASE_TOOL_NAMES = new Set([
  'read', 'read_image', 'grep', 'glob', 'web_search', 'web_fetch', 'todo_write',
])

const DENIED_ROUTE = 'Capability-pool: the first tool call after a new direct user request must be route_request. Call route_request({ decision: "answer" | "interview", understanding, reason }) to classify the request; dim tools stay locked until then.'
const DENIED_DIRECT = 'Capability-pool allowlist: this request is in direct-answer mode. Use only base read-only tools; do not load skills or plugins. If the task actually needs them, route to interview.'
const DENIED_INTERVIEW = 'Capability-pool allowlist: the pool is not confirmed yet. During the interview only route_request, grill_me, ask_user_question, list_capabilities and read-only base tools are callable. Include what you need in the final plan + pool and wait for the user to confirm.'
const DENIED_ACTIVE = 'Capability-pool allowlist: tool "%NAME%" is not in this session pool and stays locked. Expand the pool with load_plugin (installed plugin) or load_skill with a reason, or ask the user through grill_me. Allowed pool tools: %TOOLS%.'
export const CARD_PENDING_DENIAL = 'Capability-pool: a grill_me card is already open and waiting for the user. Do not call other tools or repeat the card; finish the turn with a short note and wait for the follow-up.'

/**
 * Effective preset of a session. The DSH agent-preset registry records the
 * latest selection (`agent-preset/selected`); the creation header keeps the
 * preset the session was created with, so a mode picked before the first turn
 * (or after the session had no turns yet) only shows in the record. Prefer the
 * registry and fall back to the header for standalone/unit contexts.
 */
export function sessionPreset(ctx, session) {
  if (!session) return undefined
  try {
    const registry = getService(ctx, 'agentPresets')
    if (registry && typeof registry.presetForSession === 'function') {
      const recorded = registry.presetForSession(session)
      if (recorded) return recorded
    }
  } catch {}
  return session.header && session.header.agentPreset
}

export function isLazyPreset(session, ctx) {
  return sessionPreset(ctx, session) === LAZY_PRESET_ID
}

export function compactText(value, max = 140) {
  const text = String(value == null ? '' : value).replace(/\s+/g, ' ').trim()
  if (text.length <= max) return text
  return text.slice(0, Math.max(1, max - 1)).trimEnd() + '…'
}

/** Read an optional Cordis service without tripping the inject guard. */
export function getService(ctx, name) {
  if (!ctx) return undefined
  try {
    if (typeof ctx.get === 'function') {
      const value = ctx.get(name)
      if (value !== undefined) return value
    }
  } catch {}
  try { return ctx[name] } catch { return undefined }
}

function uniqueStrings(value) {
  if (!Array.isArray(value)) return []
  const seen = new Set()
  const out = []
  for (const item of value) {
    const v = typeof item === 'string' ? item.trim() : ''
    if (v && !seen.has(v)) { seen.add(v); out.push(v) }
  }
  return out
}

function localized(value) {
  if (typeof value === 'string') return value
  if (value && typeof value === 'object') {
    for (const key of ['ru', 'en']) if (typeof value[key] === 'string' && value[key]) return value[key]
    for (const v of Object.values(value)) if (typeof v === 'string' && v) return v
  }
  return ''
}

/** Static hints mapping DSH plugin module names to the tools they register. Extend as needed. */
export const TOOL_HINTS = {
  '@deepseek-ai/dsh-tool-fs': ['read', 'write', 'edit', 'read_image'],
  '@deepseek-ai/dsh-tool-fs-search': ['grep', 'glob'],
  '@deepseek-ai/dsh-tool-pwsh': ['pwsh'],
  '@deepseek-ai/dsh-tool-bash': ['bash'],
  '@deepseek-ai/dsh-tool-jobs': ['job_list', 'job_output', 'job_kill'],
  '@deepseek-ai/dsh-tool-schedule': ['schedule_create', 'schedule_edit', 'schedule_list', 'schedule_view'],
  '@deepseek-ai/dsh-tool-web': ['web_search', 'web_fetch'],
  '@deepseek-ai/dsh-tool-todo': ['todo_write'],
  '@deepseek-ai/dsh-tool-ask-user': ['ask_user_question'],
  '@deepseek-ai/dsh-tool-goal': ['get_goal', 'create_goal', 'update_goal'],
  '@deepseek-ai/dsh-tool-subagent': ['subagent', 'subagent_fork'],
  '@deepseek-ai/dsh-tool-subagent-control': ['send_message', 'list_agents', 'wait_agent'],
  '@deepseek-ai/dsh-tool-present': ['present'],
  '@deepseek-ai/dsh-plugin-manager/tools': ['plugin_manager'],
  '@deepseek-ai/dsh-plugin-market/tools': ['plugin_market'],
  '@deepseek-ai/dsh-tool-cordis': ['cordis_inspect'],
  '@deepseek-ai/dsh-tool-document': ['mnemon_document_create', 'mnemon_document_manage', 'mnemon_document_search'],
  'dsh-grill-me': ['grill_me', ROUTER_TOOL_NAME, CATALOG_TOOL_NAME, LOAD_SKILL_TOOL_NAME, LOAD_PLUGIN_TOOL_NAME],
  'dsh-reasoning-bank': ['reasoning_bank_add', 'reasoning_bank_search', 'reasoning_bank_feedback'],
  'dsh-safety': ['dsh_safety'],
  'dsh-agent-teams': ['agent_teams_status'],
}

export function snapshotDir() {
  const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
  return path.join(home, 'plugin-data', 'dsh-grill-me')
}

export function snapshotPaths() {
  const dir = snapshotDir()
  return { dir, json: path.join(dir, 'capability-catalog.json'), markdown: path.join(dir, 'capability-map.md') }
}

export function renderCapabilityMarkdown(snap) {
  const lines = [
    '# Capability map (light layer)',
    '',
    `Generated: ${snap.generatedAt}`,
    '',
    `## Skills (${snap.skills.length})`,
    '',
  ]
  for (const s of snap.skills) lines.push(`- **${s.name}** — ${s.description}`)
  lines.push('', `## Plugins (${snap.plugins.length})`, '')
  for (const p of snap.plugins) {
    lines.push(`- **${p.id}**${p.enabled ? '' : ' (disabled)'}: ${p.description}`)
    if (p.tools.length) lines.push(`  - tools: ${p.tools.join(', ')}`)
  }
  lines.push('', `## Tools (${snap.tools.length})`, '')
  for (const t of snap.tools) lines.push(`- \`${t.name}\` — ${t.description}`)
  lines.push('', '## Routing links', '', 'Learned task-type → pool links live in the Mnemon project document "Capability map" (see the DSH memory).')
  return lines.join('\n') + '\n'
}

export function writeSnapshotFiles(snap) {
  const paths = snapshotPaths()
  try {
    fs.mkdirSync(paths.dir, { recursive: true })
    fs.writeFileSync(paths.json, JSON.stringify(snap, null, 2) + '\n', 'utf8')
    fs.writeFileSync(paths.markdown, renderCapabilityMarkdown(snap), 'utf8')
    return paths
  } catch {
    return paths
  }
}

export async function skillLookupOptions(ctx, agent, signal) {
  const options = { signal }
  if (agent) options.scope = agent
  try {
    const wd = getService(ctx, 'workingDirectory')
    if (wd && agent) {
      const host = typeof wd.host === 'function' ? wd.host(agent.session) : undefined
      if (host && host.cwd) {
        options.cwd = host.cwd
        options.host = host.id
        const policy = getService(ctx, 'execHostPolicy')
        const canSwitch = policy && typeof policy.canSwitchHosts === 'function' ? policy.canSwitchHosts(agent.session) : undefined
        if (canSwitch === false) options.hostIsOnlyMachine = true
      } else if (typeof wd.ensure === 'function') {
        options.cwd = await wd.ensure(agent, signal)
      }
    }
  } catch {}
  if (!options.cwd) {
    const header = agent && agent.session && agent.session.header
    options.cwd = (header && (header.cwd || header.workingDirectory)) || process.cwd()
  }
  return options
}

/**
 * Build the compact light layer from live DSH registries:
 * skills (name + short description), installed plugin bundles (id + one line +
 * tools known from TOOL_HINTS) and the current tool index.
 */
export async function buildCapabilitySnapshot(ctx, agent, signal) {
  const snap = { generatedAt: new Date().toISOString(), preset: LAZY_PRESET_ID, skills: [], plugins: [], tools: [] }
  // Tools first: plugin tools are filtered against the live index.
  const liveToolNames = new Set()
  try {
    const toolsSvc = getService(ctx, 'tools')
    if (toolsSvc && typeof toolsSvc.getAll === 'function') {
      const defs = toolsSvc.getAll(agent) || []
      for (const def of defs) {
        if (!def || !def.name) continue
        liveToolNames.add(def.name)
        snap.tools.push({ name: def.name, description: compactText(def.description, 120) })
      }
      snap.tools.sort((a, b) => a.name.localeCompare(b.name))
    }
  } catch {}
  try {
    const skillsSvc = getService(ctx, 'skills')
    if (skillsSvc && typeof skillsSvc.list === 'function') {
      const options = await skillLookupOptions(ctx, agent, signal)
      const list = await skillsSvc.list(options)
      for (const s of list || []) {
        if (!s || !s.name) continue
        const modelInvocable = !s.invocation || s.invocation.modelInvocable !== false
        if (!modelInvocable) continue
        snap.skills.push({ name: s.name, description: compactText(s.description, 150), source: s.source || '' })
      }
      snap.skills.sort((a, b) => a.name.localeCompare(b.name))
    }
  } catch {}
  try {
    const pm = getService(ctx, 'pluginManager')
    if (pm && typeof pm.listBundles === 'function') {
      const bundles = await pm.listBundles()
      for (const b of bundles || []) {
        if (!b || !b.name) continue
        // Only installed, enabled bundles are usable without a separate install/enable request.
        if (b.enabled === false || b.installed === false || b.availability === 'missing') continue
        const tools = new Set()
        for (const row of b.rows || []) {
          const hinted = TOOL_HINTS[row && row.moduleName] || []
          for (const t of hinted) if (!liveToolNames.size || liveToolNames.has(t)) tools.add(t)
        }
        const title = localized(b.meta && b.meta.title) || b.name
        const description = localized(b.meta && b.meta.description) || compactText(b.description || '', 150)
        snap.plugins.push({ id: b.name, title, description: compactText(description, 150), enabled: b.enabled !== false, tools: [...tools].sort() })
      }
      snap.plugins.sort((a, b) => a.id.localeCompare(b.id))
    }
  } catch {}
  return snap
}

export function formatCapabilities(snap, args = {}) {
  const kind = args.kind || 'all'
  const query = typeof args.query === 'string' ? args.query.trim().toLowerCase() : ''
  const limit = Number.isInteger(args.limit) && args.limit > 0 ? args.limit : 200
  const match = (text) => !query || String(text).toLowerCase().includes(query)
  const lines = []
  let shown = 0
  const push = (line) => { if (shown < limit) { lines.push(line); shown++ } }
  if (kind === 'all' || kind === 'skills') {
    const items = snap.skills.filter(s => match(s.name + ' ' + s.description))
    lines.push(`## Skills (${items.length}${snap.skills.length !== items.length ? ' of ' + snap.skills.length : ''})`)
    for (const s of items) push(`- ${s.name}: ${s.description}`)
    lines.push('')
  }
  if (kind === 'all' || kind === 'plugins') {
    const items = snap.plugins.filter(p => match(p.id + ' ' + p.title + ' ' + p.description + ' ' + p.tools.join(' ')))
    lines.push(`## Plugins (${items.length}${snap.plugins.length !== items.length ? ' of ' + snap.plugins.length : ''})`)
    for (const p of items) push(`- ${p.id} [${p.enabled ? 'enabled' : 'disabled'}]: ${p.title} — ${p.description}${p.tools.length ? ' | tools: ' + p.tools.join(', ') : ' | tools: уточни через pool.tools'}`)
    lines.push('')
  }
  if (kind === 'all' || kind === 'tools') {
    const items = snap.tools.filter(t => match(t.name + ' ' + t.description))
    lines.push(`## Tools (${items.length}${snap.tools.length !== items.length ? ' of ' + snap.tools.length : ''})`)
    for (const t of items) push(`- ${t.name}: ${t.description}`)
    lines.push('')
  }
  if (shown >= limit) lines.push(`…лимит ${limit}; уточни query или увеличь limit.`)
  return { text: lines.join('\n').trim(), counts: { skills: snap.skills.length, plugins: snap.plugins.length, tools: snap.tools.length }, shown }
}

export function isAffirmativeFinal(rows) {
  const parts = []
  for (const row of rows || []) {
    for (const s of row.selected || []) parts.push(String(s))
    if (row.custom) parts.push(String(row.custom))
  }
  if (parts.length === 0) return false
  const text = parts.join(' ').toLowerCase()
  if (/(^|[^а-яёa-z])(нет|no|отмен|не подтверждаю|назад|изменить|поправ)/iu.test(text)) return false
  return /(^|[^а-яёa-z])(да|yes|ок|ok|подтверждаю|подтверждаю|приступай|согласен|согласна|делай|поехали|go|proceed)/iu.test(text)
}

export const LAZY_BASE_PROMPT = [
  '## Capability pool mode (preset capability-pool)',
  '',
  'Сессия стартует с минимума контекста. Первый инструмент после каждого нового прямого сообщения пользователя — `route_request`. Он выбирает:',
  '- `answer` — тривиальный вопрос или поиск: отвечай сразу базовыми read-only инструментами, скиллы и плагины не загружай.',
  '- `interview` — разработка, план, исследование или задача, где нужны компетенции: сначала вызови `list_capabilities` (лёгкий слой: имя + краткое описание каждого скилла/плагина/инструмента), проанализируй его и проведи grill-интервью через `grill_me`.',
  '',
  'Финальный раунд интервью — `grill_me({ final: true, plan: "<план задач>", pool: { skills: ["..."], plugins: ["..."], tools: ["..."] }, questions: [подтверждение] })`. Пул разблокируется только после явного подтверждения пользователя.',
  'В активной фазе: выбранные скиллы загружай полностью через `load_skill`, плагины подключай через `load_plugin` (разблокирует их инструменты). Пул можно расширять по ходу сессии: `load_plugin`/`load_skill` с `reason` — причина дописывается в план; интервью или карточка — когда есть реальный выбор либо риск. Установка новых плагинов — только по отдельному явному запросу пользователя.',
  'Жёсткий allowlist: до подтверждения пула доступны только `route_request`, `grill_me`, `ask_user_question`, `list_capabilities` и read-only (`read`, `read_image`, `grep`, `glob`, `web_search`, `web_fetch`, `todo_write`); после подтверждения — плюс инструменты пула. Скиллы грузятся только из пула. `/grill-me off` снимает ограничения.',
].join('\n')

export function phasePrompt(state) {
  if (!state) return ''
  if (state.phase === 'routing') return 'Текущая фаза: routing. Вызови route_request первым инструментом.'
  if (state.phase === 'direct') return 'Текущая фаза: прямой ответ. Отвечай базовыми инструментами; скиллы/плагины не подключай.'
  if (state.phase === 'interview') return 'Текущая фаза: интервью. Доступны list_capabilities и read-only разведка; когда план и пул готовы — финальная карточка grill_me(final:true).'
  if (state.phase === 'active') {
    const skills = [...state.allowedSkills]
    const tools = [...state.allowedTools]
    return 'Текущая фаза: выполнение, пул разблокирован. Скиллы пула: ' + (skills.length ? skills.join(', ') : 'нет') + '. Доп. инструменты пула: ' + (tools.length ? tools.join(', ') : 'нет') + '. Расширение пула — через load_plugin/load_skill с reason.'
  }
  return ''
}

export function finalFollowupText(questions, answer, result, formatter) {
  const base = formatter(questions, answer)
  if (result.confirmed) {
    return base + '\n\nПул подтверждён пользователем. Разблокированы инструменты: ' + (result.tools.length ? result.tools.join(', ') : 'нет') + '; скиллы пула: ' + (result.skills.length ? result.skills.join(', ') : 'нет') + '. Приступай к выполнению плана; выбранные скиллы загрузи через load_skill.'
  }
  return base + '\n\nПул НЕ подтверждён (или ответ не распознан как согласие). Инструменты остаются заблокированы. Уточни, что изменить в плане/пуле, и покажи обновлённую финальную карточку.'
}

function toolOutput(description, schemaProperties) {
  return {
    type: 'object',
    properties: schemaProperties || {
      status: { type: 'string' },
      message: { type: 'string' },
    },
    required: ['status', 'message'],
    additionalProperties: true,
  }
}

function textRenderer(_args, value) {
  return [{ type: 'text', text: String((value && (value.message || value.text)) || '') }]
}

/**
 * Per-session capability-pool state machine shared by the guard and the tools.
 */
export class CapabilityPool {
  constructor({ ctx, modes, gate, formatter }) {
    this.ctx = ctx
    this.modes = modes || new WeakMap()
    this.gate = gate
    this.formatter = formatter
    this.states = new WeakMap()
    this.lastSnapshot = null
  }

  isLazy(session) { return isLazyPreset(session, this.ctx) }
  isEnabled(session) { return this.isLazy(session) && this.modes.get(session) !== 'off' }

  stateFor(session) {
    let st = this.states.get(session)
    if (!st) {
      st = {
        phase: 'routing', epoch: 0, understanding: '', plan: '', pool: null,
        allowedSkills: new Set(), allowedPlugins: new Set(), allowedTools: new Set(),
        final: null, catalog: null,
      }
      this.states.set(session, st)
    }
    return st
  }

  reset(st, phase) {
    st.epoch += 1
    st.phase = phase
    st.understanding = ''
    st.plan = ''
    st.pool = null
    st.final = null
    st.allowedSkills = new Set()
    st.allowedPlugins = new Set()
    st.allowedTools = new Set()
  }

  onUserMessage(session, event) {
    if (!session || !event || event.type !== 'user/message') return
    if (!this.isLazy(session)) return
    const data = event.data
    const kind = data && data.source && data.source.kind
    const st = this.stateFor(session)
    if (kind === 'user') {
      this.reset(st, this.modes.get(session) === 'off' ? 'off' : 'routing')
      // Auto-refresh the light-layer snapshot in the background; list_capabilities
      // still does a live refresh scoped to the calling agent.
      void this.refresh(undefined, undefined).catch(() => {})
    } else if (kind !== GRILL_ANSWER_SOURCE && this.gate && typeof this.gate.cancelPendingCard === 'function') {
      // A service follow-up is not a new user task; keep the phase, but release a stale card.
      if (this.gate.isAwaiting(session)) this.gate.cancelPendingCard(session)
    }
  }

  denial(exec) {
    if (!exec || typeof exec.name !== 'string') return undefined
    const session = exec.agent && exec.agent.session
    if (!session || !this.isEnabled(session) || !isOrdinaryTopLevelSafe(session)) return undefined
    const name = exec.name
    const st = this.stateFor(session)
    if (name === 'run_code') return undefined
    if (st.phase === 'routing') return name === ROUTER_TOOL_NAME ? undefined : DENIED_ROUTE + ' Blocked call: ' + name + '.'
    if (name === ROUTER_TOOL_NAME) return undefined
    if (this.gate && this.gate.isAwaiting(session)) {
      return name === 'grill_me' ? undefined : CARD_PENDING_DENIAL + ' Blocked call: ' + name + '.'
    }
    const base = BASE_TOOL_NAMES.has(name) || name === 'grill_me' || name === 'ask_user_question' || name === CATALOG_TOOL_NAME
    if (st.phase === 'direct') {
      if (base) return undefined
      if (name === LOAD_SKILL_TOOL_NAME || name === LOAD_PLUGIN_TOOL_NAME) return DENIED_DIRECT + ' Blocked call: ' + name + '.'
      return DENIED_DIRECT + ' Blocked call: ' + name + '.'
    }
    if (st.phase === 'interview' || st.phase === 'routing') {
      // Loaders stay reachable before confirmation so their own explicit
      // `status: "locked"` answer explains that the pool must be confirmed
      // first; routing still only allows route_request (handled above).
      if (base || name === LOAD_SKILL_TOOL_NAME || name === LOAD_PLUGIN_TOOL_NAME) return undefined
      return DENIED_INTERVIEW + ' Blocked call: ' + name + '.'
    }
    if (st.phase === 'active') {
      if (base || name === LOAD_SKILL_TOOL_NAME || name === LOAD_PLUGIN_TOOL_NAME) return undefined
      if (st.allowedTools.has(name)) return undefined
      return DENIED_ACTIVE.replace('%NAME%', name).replace('%TOOLS%', [...st.allowedTools].sort().join(', ') || 'нет')
    }
    return undefined
  }

  async refresh(agent, signal) {
    const snap = await buildCapabilitySnapshot(this.ctx, agent, signal)
    const paths = writeSnapshotFiles(snap)
    snap.paths = paths
    this.lastSnapshot = snap
    return snap
  }

  async catalog(agent, signal, args) {
    const snap = await this.refresh(agent, signal)
    const session = agent && agent.session
    if (session) this.stateFor(session).catalog = snap
    const formatted = formatCapabilities(snap, args)
    return { ...formatted, snapshot: snap }
  }

  async ensureSnapshot(session, agent, signal) {
    const st = session ? this.stateFor(session) : null
    if (st && st.catalog) return st.catalog
    if (this.lastSnapshot) return this.lastSnapshot
    return this.refresh(agent, signal)
  }

  validatePool(rawPool, snap, extraTools = []) {
    const raw = rawPool && typeof rawPool === 'object' ? rawPool : {}
    const errors = []
    const skillNames = new Set(snap.skills.map(s => s.name))
    const pluginByKey = new Map()
    for (const p of snap.plugins) {
      pluginByKey.set(p.id.toLowerCase(), p)
      if (p.title) pluginByKey.set(String(p.title).toLowerCase(), p)
    }
    const toolNames = new Set(snap.tools.map(t => t.name))
    for (const t of extraTools) if (t) toolNames.add(t)
    const skills = uniqueStrings(raw.skills)
    const pluginsRaw = uniqueStrings(raw.plugins)
    const explicitTools = uniqueStrings(raw.tools)
    const plugins = []
    const resolved = new Set()
    for (const name of skills) if (!skillNames.has(name)) errors.push('unknown skill: ' + name)
    for (const key of pluginsRaw) {
      const p = pluginByKey.get(key.toLowerCase())
      if (!p) { errors.push('unknown plugin: ' + key); continue }
      if (!plugins.includes(p.id)) {
        plugins.push(p.id)
        for (const t of p.tools) if (!toolNames.size || toolNames.has(t)) resolved.add(t)
      }
    }
    for (const t of explicitTools) {
      if (toolNames.has(t)) resolved.add(t)
      else errors.push('unknown tool: ' + t)
    }
    return { ok: errors.length === 0, errors, pool: { skills, plugins, tools: explicitTools }, resolvedTools: [...resolved].sort() }
  }

  applyPool(st, plan, pool, resolvedTools) {
    st.phase = 'active'
    st.plan = plan
    st.pool = pool
    st.allowedSkills = new Set(pool.skills)
    st.allowedPlugins = new Set(pool.plugins)
    st.allowedTools = new Set(resolvedTools)
    st.final = null
  }

  appendPlan(st, tag, reason) {
    const line = '- [' + tag + '] ' + compactText(reason || 'нужно для текущей задачи', 240)
    st.plan = (st.plan ? st.plan + '\n' : '') + line
  }

  async expandPlugin(st, snap, key, reason) {
    const lookup = String(key || '').trim().toLowerCase()
    const plugin = snap.plugins.find(p => p.id.toLowerCase() === lookup || String(p.title || '').toLowerCase() === lookup)
    if (!plugin) return { ok: false, error: 'plugin "' + key + '" is not an enabled installed plugin. Call list_capabilities(kind:"plugins") and pick an exact id; installing or enabling a new plugin requires an explicit user request.' }
    st.allowedPlugins.add(plugin.id)
    for (const t of plugin.tools) st.allowedTools.add(t)
    this.appendPlan(st, 'plugin+' + plugin.id, reason)
    return { ok: true, plugin }
  }
}

function isOrdinaryTopLevelSafe(session) {
  const header = session && session.header
  if (!header) return true
  if (typeof header.delegationDepth === 'number' && header.delegationDepth > 0) return false
  if (header.origin === 'subagent') return false
  return true
}

export function createRouteTool(pool) {
  return {
    name: ROUTER_TOOL_NAME,
    host: 'independent',
    description:
      'First tool after every new direct user message in the capability-pool preset. Classify the request: decision "answer" for a trivial question/search answered directly, or "interview" for development, planning or research that needs skills/plugins. Returns the next-step protocol. In other presets it is a no-op.',
    parameters: {
      type: 'object',
      properties: {
        decision: { type: 'string', enum: ['answer', 'interview'], description: 'answer = reply directly with base read-only tools; interview = analyze the light layer and run the grill interview.' },
        understanding: { type: 'string', description: 'One sentence: how you understand the request and what you will do.' },
        reason: { type: 'string', description: 'Optional short reason for the decision.' },
      },
      required: ['decision', 'understanding'],
      additionalProperties: false,
    },
    output: { schema: toolOutput('route', { status: { type: 'string' }, message: { type: 'string' }, decision: { type: 'string' } }), render: textRenderer },
    async execute(args, exec) {
      const session = exec && exec.agent && exec.agent.session
      if (!session) return { status: 'unavailable', message: 'route_request: no active session.', decision: '' }
      if (!pool.isLazy(session)) {
        return { status: 'noop', message: 'route_request доступен только в пресете capability-pool. В этом пресете работай как обычно.', decision: args.decision }
      }
      const st = pool.stateFor(session)
      if (pool.modes.get(session) === 'off') {
        st.phase = 'off'
        return { status: 'noop', message: 'Режим capability-pool выключен командой /grill-me off: ограничений нет, работай как обычно.', decision: args.decision }
      }
      const decision = args.decision === 'answer' ? 'answer' : 'interview'
      pool.reset(st, decision === 'answer' ? 'direct' : 'interview')
      st.understanding = compactText(args.understanding || '', 400)
      if (decision === 'answer') {
        return {
          status: 'ok', decision,
          message: 'Routing: answer. Отвечай сразу базовыми read-only инструментами (read, read_image, grep, glob, web_search, web_fetch, todo_write). Скиллы и плагины не загружай; если для ответа всё же нужны компетенции — вызови route_request({decision:"interview"}) и иди через интервью.',
        }
      }
      return {
        status: 'ok', decision,
        message: 'Routing: interview. Дальше: (1) вызови list_capabilities (лёгкий слой, при необходимости с query), (2) проанализируй и веди grill_me-интервью; доступны read-only инструменты и list_capabilities. Финальный раунд — grill_me({final:true, plan:"…", pool:{skills:[…], plugins:[…], tools:[…]}, questions:[подтверждение]}); пул разблокируется только после явного подтверждения пользователя. Если пользователь уже сказал «делай/без вопросов» — не задавай лишних вопросов, но финальную карточку подтверждения плана и пула покажи.',
      }
    },
  }
}

export function createCatalogTool(pool) {
  return {
    name: CATALOG_TOOL_NAME,
    host: 'independent',
    description:
      'Return the compact light layer of capabilities from live DSH registries and refresh the memory snapshot: skills (name + one-line description), installed enabled plugins (id + description + tools) and tools. Use query/kind to narrow. Full skill bodies are loaded separately with load_skill only for the confirmed pool.',
    parameters: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['all', 'skills', 'plugins', 'tools'], description: 'Section to return; default all.' },
        query: { type: 'string', description: 'Optional case-insensitive substring filter over names and descriptions.' },
        limit: { type: 'integer', description: 'Maximum listed entries, default 200.' },
      },
      additionalProperties: false,
    },
    output: { schema: toolOutput('catalog', { status: { type: 'string' }, message: { type: 'string' } }), render: textRenderer },
    async execute(args, exec) {
      const agent = exec && exec.agent
      try {
        const result = await pool.catalog(agent, exec && exec.signal, args || {})
        return {
          status: 'ok',
          message: result.text + '\n\nСнимок сохранён: ' + result.snapshot.paths.json,
          counts: result.counts,
        }
      } catch (error) {
        return { status: 'error', message: 'list_capabilities failed: ' + (error instanceof Error ? error.message : String(error)) }
      }
    },
  }
}

export function createLoadSkillTool(pool) {
  return {
    name: LOAD_SKILL_TOOL_NAME,
    host: 'independent',
    description:
      'Load the full instructions of one skill. In capability-pool mode it works only in the active phase: a skill in the confirmed pool loads directly; another skill is added to the pool automatically with a reason (appended to the plan). Before pool confirmation it returns an error explaining that the skill must be included in the final plan first. In other presets it behaves as a plain skill loader.',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Exact skill name from list_capabilities.' },
        reason: { type: 'string', description: 'Why this skill is needed now; recorded in the plan when the pool is expanded.' },
      },
      required: ['name'],
      additionalProperties: false,
    },
    output: { schema: toolOutput('skill', { status: { type: 'string' }, message: { type: 'string' } }), render: textRenderer },
    async execute(args, exec) {
      const agent = exec && exec.agent
      const session = agent && agent.session
      const name = String((args && args.name) || '').trim()
      if (!/^[a-z0-9][a-z0-9._-]*$/i.test(name)) return { status: 'error', message: 'load_skill: invalid skill name.' }
      const ctx = pool.ctx
      try {
        const skillsSvc = getService(ctx, 'skills')
        const options = await skillLookupOptions(ctx, agent, exec && exec.signal)
        const summary = skillsSvc && typeof skillsSvc.list === 'function'
          ? (await skillsSvc.list(options)).find(s => s.name === name)
          : null
        if (!summary) return { status: 'error', message: 'load_skill: skill "' + name + '" is unknown. Call list_capabilities(kind:"skills") first.' }
        if (summary.invocation && summary.invocation.modelInvocable === false) return { status: 'error', message: 'load_skill: skill "' + name + '" is not available for model invocation.' }
        if (session && pool.isEnabled(session)) {
          const st = pool.stateFor(session)
          if (st.phase !== 'active') {
            return { status: 'locked', message: 'load_skill: пул ещё не подтверждён (фаза ' + st.phase + '). Включи скилл "' + name + '" в финальный план и пул, покажи финальную карточку grill_me(final:true) и дождись подтверждения пользователя.' }
          }
          if (!st.allowedSkills.has(name)) {
            st.allowedSkills.add(name)
            pool.appendPlan(st, 'skill+' + name, args && args.reason)
          }
        }
        if (!skillsSvc || typeof skillsSvc.get !== 'function') return { status: 'error', message: 'load_skill: сервис skills недоступен.' }
        const skill = await skillsSvc.get(name, options)
        if (!skill) return { status: 'error', message: 'load_skill: skill "' + name + '" is no longer available.' }
        const base = skill.resourceBase
        const guidance = base && base.kind === 'directory'
          ? 'Base directory for this skill: ' + base.path + '\nResolve relative paths mentioned by this skill against the base directory before using them. Load referenced resources only as needed.'
          : base && base.kind === 'url'
            ? 'Base URL for this skill: ' + base.url + '\nResolve relative URLs mentioned by this skill against the base URL before using them. Load referenced resources only as needed.'
            : 'Resources for this skill are managed by provider "' + (skill.provider || 'unknown') + '". Load referenced resources only as needed.'
        return {
          status: 'ok',
          message: '<skill_content name="' + name + '">\n<skill_resources>\n' + guidance + '\n</skill_resources>\n\n<skill_instructions>\n' + String(skill.content || '') + '\n</skill_instructions>\n</skill_content>',
        }
      } catch (error) {
        return { status: 'error', message: 'load_skill failed: ' + (error instanceof Error ? error.message : String(error)) }
      }
    },
  }
}

export function createLoadPluginTool(pool) {
  return {
    name: LOAD_PLUGIN_TOOL_NAME,
    host: 'independent',
    description:
      'Connect an already installed and enabled plugin to the current session: in capability-pool mode it must be in the confirmed pool, or the active phase adds it to the pool automatically with a reason (recorded in the plan) and unlocks its tools. Never installs or enables plugins. In other presets returns the plugin summary only.',
    parameters: {
      type: 'object',
      properties: {
        plugin: { type: 'string', description: 'Exact plugin bundle id from list_capabilities(kind:"plugins").' },
        reason: { type: 'string', description: 'Why this plugin is needed now; recorded in the plan when the pool is expanded.' },
      },
      required: ['plugin'],
      additionalProperties: false,
    },
    output: { schema: toolOutput('plugin', { status: { type: 'string' }, message: { type: 'string' } }), render: textRenderer },
    async execute(args, exec) {
      const agent = exec && exec.agent
      const session = agent && agent.session
      const key = String((args && args.plugin) || '').trim()
      try {
        const snap = await pool.ensureSnapshot(session, agent, exec && exec.signal)
        const lookup = key.toLowerCase()
        const plugin = snap.plugins.find(p => p.id.toLowerCase() === lookup || String(p.title || '').toLowerCase() === lookup)
        if (!plugin) return { status: 'error', message: 'load_plugin: "' + key + '" is not an installed enabled plugin bundle. Call list_capabilities(kind:"plugins"). Installing or enabling a plugin requires a separate explicit user request.' }
        let expanded = false
        if (session && pool.isEnabled(session)) {
          const st = pool.stateFor(session)
          if (st.phase === 'interview' || st.phase === 'routing' || st.phase === 'direct') {
            return { status: 'locked', message: 'load_plugin: пул ещё не подтверждён (фаза ' + st.phase + '). Включи плагин "' + plugin.id + '" в финальный план и пул, покажи финальную карточку grill_me(final:true) и дождись подтверждения пользователя.' }
          }
          if (st.phase === 'active' && !st.allowedPlugins.has(plugin.id)) {
            await pool.expandPlugin(st, snap, plugin.id, args && args.reason)
            expanded = true
          }
        }
        return {
          status: 'ok',
          message: 'Plugin ' + plugin.id + ' (' + plugin.title + '): ' + plugin.description + '\nTools: ' + (plugin.tools.length ? plugin.tools.join(', ') : 'не определены автоматически — перечисли нужные инструменты в pool.tools').replace('\n', ' ') + (expanded ? '\nПул расширен: плагин добавлен в план, его инструменты разблокированы.' : ''),
        }
      } catch (error) {
        return { status: 'error', message: 'load_plugin failed: ' + (error instanceof Error ? error.message : String(error)) }
      }
    },
  }
}
