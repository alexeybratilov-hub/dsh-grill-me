/**
 * dsh-grill-me — automatic 'grill me' discipline for DSH with a per-turn start gate.
 *
 * Two system-prompt sections, two runtime skills, /grill-me control, the
 * `grill_me` question-card tool and a deterministic per-turn start gate.
 * Automatic: the full grilling interview is ON by default after EVERY direct
 * user request; the optional /grill-me command only mutes/restores or reports
 * it. A new direct human message closes the start gate for that turn; the
 * ctx.tools.guard denies every tool except the `run_code` PTC transport,
 * `grill_me` and `ask_user_question` until the interview step is performed.
 * `grill_me` shows its card asynchronously and returns immediately, so a long
 * user answer never collides with the 120-second run_code timeout. Card
 * outcomes never force an answer, and the gate is bypassed by explicit
 * "просто делай"/"хватит вопросов"/"делай" phrases or /grill-me off.
 *
 * Skills adapt the MIT-licensed grill-me / grilling skills by Matt Pocock
 * (https://github.com/mattpocock/skills) for DSH; see THIRD_PARTY_NOTICES.md.
 */
import fs from 'node:fs'
import { randomUUID } from 'node:crypto'
import {
  CapabilityPool, LAZY_BASE_PROMPT, CAPABILITY_SECTION_NAME, CAPABILITY_SECTION_ORDER,
  ROUTER_TOOL_NAME, CATALOG_TOOL_NAME, LOAD_SKILL_TOOL_NAME, LOAD_PLUGIN_TOOL_NAME,
  isLazyPreset, isAffirmativeFinal, phasePrompt, finalFollowupText,
  createRouteTool, createCatalogTool, createLoadSkillTool, createLoadPluginTool,
} from './capability-pool.js'

export const name = 'grill-me'
export const inject = ['systemPrompt']
export const PLUGIN_ID = 'dsh-grill-me'
export const VERSION = '2.0.0'
export const SECTION_NAME = 'workflow:grill-me'
export const SECTION_ORDER = 710
export const ACTIVE_SECTION_NAME = 'workflow:grill-me:active'
export const ACTIVE_SECTION_ORDER = 711
export const COMMAND_NAME = 'grill-me'
export const PROVIDER = 'dsh-grill-me'
export const GRILLING_SKILL_NAME = 'grilling'
export const GRILL_ME_SKILL_NAME = 'grill-me'
export const GRILLING_DESCRIPTION = 'Grill the user relentlessly about a plan, decision, or idea. Use when the user wants to stress-test their thinking, or uses any "grill" trigger phrases.'
export const GRILL_ME_DESCRIPTION = 'A relentless interview to sharpen a plan or design.'
export const CARD_TOOL_NAME = 'grill_me'
export const GRILL_ANSWER_SOURCE = 'grill-me-answer'
export const CARD_TOOL_DESCRIPTION =
  'Ask the current grill-me frontier as an interactive card in one call, or declare the frontier empty when the request is already fully specified. ' +
  'In the capability-pool preset, after route_request(decision:"interview"): use normal rounds while the design tree is open, then a FINAL round with { final:true, plan:"<task plan>", pool:{skills:[...],plugins:[...],tools:[...]}, questions:[<confirmation question>] } (a default confirmation question is added when questions is empty). The pool unlocks only after the user confirms that final card. ' +
  'Call it as the FIRST tool after each new direct user request: the per-turn grill gate blocks every other tool except run_code transport and ask_user_question until grill_me runs. ' +
  'The tool returns immediately with status "pending" after showing the card; finish the turn with a short note, do not call other tools, and wait. The user\'s answers arrive later as a follow-up message in this same session, and the gate opens automatically then. ' +
  'For questions, pass every question of this round; each question carries a title, question, recommended answer and concise options. ' +
  'The recommended option is shown first and preselected, alternatives follow, and the user can always type a custom answer instead. ' +
  'When the request is already fully specified or trivial and there is no open decision to ask, call with { frontierEmpty: true, understanding: "<one sentence>" } instead of inventing questions. ' +
  'A frontierEmpty declaration opens the gate immediately; a shown card opens it when the user answers or closes it. ' +
  'Use only in ordinary top-level sessions; never call it from subagents or side sessions.'

/**
 * Always-on soft guidance: automatic grill-me after every user request, with a
 * compact fallback protocol even when a skill tool is unavailable.
 */
export const SYSTEM_GUIDANCE = [
  "## Working style: automatic grill-me after every user request (enforced start gate)",
  "",
  "This plugin is ALWAYS ON by default. After EVERY direct user request — not only after a special command — treat that request as the subject of the grilling interview. No `/grill-me` call is needed; never wait for one.",
  "",
  "A deterministic start gate enforces the first step: after each new direct human message in an ordinary top-level session (unless muted with `/grill-me off` or the message itself says to proceed without questions), every tool call except `grill_me`, `ask_user_question` and the outer `run_code` transport is denied until you perform the interview step. Call `grill_me` as your FIRST tool call — with the current frontier questions, or `grill_me({ frontierEmpty: true, understanding: \"…\" })` when the request is already fully specified or trivial. When a card is shown, `grill_me` returns `pending` immediately; finish the turn with a short note, wait for the user's answer, and do not call other tools or repeat the card. The answer arrives as a follow-up message in this session and opens the gate. Read-only inspection is allowed again after `grill_me` (or immediately after a `frontierEmpty: true` declaration). No answer is ever forced.",
  "",
  "- After each new user request, call `grill_me` first. If the request is not yet clear, inspect facts only after `grill_me({ frontierEmpty: true, ... })`, map the request as a design tree and compute its current frontier — the decisions whose prerequisites are already settled.",
  "- If the frontier is non-empty, immediately ask the whole current frontier in one numbered round with your recommended answer on each question, then wait for the user's answers. Do not start side-effecting work until the round is answered and the user confirms the shared understanding or explicitly tells you to proceed.",
  "- If the user is answering a pending round, incorporate those answers, settle the decisions they unlock, recompute the frontier and ask the next round. If the user starts a new topic, start a new design tree for that request.",
  "- If the frontier is empty because the request is already fully specified or trivial, call `grill_me({ frontierEmpty: true, understanding: \"<one sentence>\" })`, say in one sentence how you understand it and answer or act without redundant questions.",
  "- Facts are your job: read files, inspect the environment or delegate to a subagent when available. Decisions belong to the user: put them as concise numbered questions with recommended answers and wait for the reply.",
  "- Core format for each round: `❓ **QN** - **<title>**: <question body>` followed by `➡️ <recommended answer>`. Word each question so that answering yes accepts the recommendation. If the user asks for one question at a time, ask only one frontier question per round.",
  "- Ask the frontier through the `grill_me` card tool when it is available: one tool call with all questions of the round, each with `title`, `question`, `recommendation` and concise `options`. The recommended answer is shown first and preselected; the user can click an option or type a custom answer. The call returns `pending`; end the turn with a short note and wait for the follow-up with the answers. Do not repeat the same questions as plain text after showing the card. If `grill_me` is unavailable, use `ask_user_question` cards with the recommended option first marked `(Recommended)`; fall back to numbered text only when no card tool is available.",
  "- When the follow-up delivers answers (including a custom answer or a skipped question), treat them as the user's answer for this round, update the tree, recompute the frontier and use another `grill_me` call for the next round. A skipped question stays open; never silently fill it with your recommendation.",
  "- Finish the tree with a compact shared-understanding summary (goal, settled decisions, constraints/non-goals, assumptions/open questions) and ask the user to confirm before implementing.",
  "- If the user says \"просто делай\", \"хватит вопросов\", \"достаточно\", \"делай\" or similar in the message, the gate is bypassed automatically: stop interviewing immediately and proceed with your recommended defaults; state assumptions briefly.",
  "- The `/grill-me` command is only an optional control, never an activation prerequisite: `/grill-me off` mutes automatic grilling for this session (and disables the gate), `/grill-me on` restores it, `/grill-me status` shows state, and `/grill-me <text>` optionally forwards text. `grilling` remains the underlying runtime skill in skill-capable presets.",
].join('\n')

/** Strip YAML frontmatter from a standard SKILL.md file; DSH gets metadata separately. */
export function stripFrontmatter(raw) {
  return raw.replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---\r?\n?/, '').trim()
}

export function readSkillBody(relativePath) {
  return stripFrontmatter(fs.readFileSync(new URL(relativePath, import.meta.url), 'utf8'))
}

export const GRILLING_SKILL_CONTENT = readSkillBody('./skills/grilling/SKILL.md')
export const GRILL_ME_SKILL_CONTENT = readSkillBody('./skills/grill-me/SKILL.md')

/** Dynamic prompt for sessions where grill-me is active (ON by default). */
export const ACTIVE_INTERVIEW_PROMPT = [
  "## Automatic grilling interview (ON by default; start gate enforced)",
  "",
  "Grill-me is active automatically after EVERY direct user request — the user did not need to type any special command. Apply the complete protocol below to the user's latest request now.",
  "",
  "- A new direct user message closes the grill gate for that turn: every tool except `grill_me`, `ask_user_question` and the outer `run_code` transport is denied until you call `grill_me` FIRST — with the current frontier questions or with `{ frontierEmpty: true, understanding: \"<one sentence>\" }` when the request is already fully specified or trivial. A shown card returns `pending` immediately: finish the turn with a short note, wait for the user's answer; it arrives as a follow-up message and opens the gate. A `frontierEmpty: true` call opens the gate immediately, after which read-only inspection is allowed. No answer is forced.",
  "- Derive the design tree and frontier from the latest request and the facts you inspect. If the frontier is non-empty, ask the whole frontier in a numbered round with a recommended answer per question and wait for answers before side-effecting work or implementation.",
  "- When the frontier is non-empty, use the `grill_me` card tool: pass all frontier questions in ONE call, each with a recommended answer and options. The user can choose a recommended/alternative option or write a custom answer. Do not duplicate the same questions as plain text when the card is delivered. The call returns `pending`; end your turn and wait for the follow-up with the answers. Never call `grill_me` with questions when the frontier is empty.",
  "- When the follow-up delivers the card answers, recompute the frontier; use another `grill_me` call for the next round. If `grill_me` is unavailable, fall back to `ask_user_question` cards, then to numbered text.",
  "- If the latest message answers your previous round, incorporate those answers, recompute the frontier and continue with the next round or final summary. If it starts a new subject, start a new tree.",
  "- If the frontier is empty (already fully specified or trivial), call `grill_me({ frontierEmpty: true, understanding: \"<one sentence>\" })`, say in one sentence how you understand it and answer or act without redundant questions.",
  "- This gate never forces answers: an answered or closed card opens the turn. If the user says «хватит вопросов», «достаточно», «просто делай», «делай», `/grill-me off` or similar, stop interviewing, summarize the shared understanding, and proceed as the user asked.",
  "",
  "Complete protocol:",
  "",
  GRILLING_SKILL_CONTENT,
].join('\n')

/**
 * Tools callable while the first-interview gate is closed. run_code is the PTC
 * transport, so it must stay callable for the model to reach `grill_me`; every
 * nested tool still passes through this guard. Only the interview itself is
 * allowed before the model finishes that first step. Reading and research stay
 * available immediately after `grill_me({ frontierEmpty: true, ... })`.
 */
export const INTERVIEW_EXEMPT_TOOLS = new Set([
  CARD_TOOL_NAME,
  'ask_user_question',
  'run_code',
])
export const READ_ONLY_TOOLS = INTERVIEW_EXEMPT_TOOLS
export const READ_ONLY_PLUGIN_ACTIONS = new Set(['list_plugins', 'list_bundles', 'list_version_exemptions'])

/**
 * Explicit phrases that mean "stop interviewing and proceed": the turn's gate
 * stays open even though the message is a new direct user request.
 */
const STOP_PATTERNS = [
  /(?:^|[^а-яёa-z0-9_])(?:просто\s+)?делай(?:те)?(?![а-яёa-z0-9_])/iu,
  /(?:^|[^а-яёa-z0-9_])хватит\s+вопросов(?![а-яёa-z0-9_])/iu,
  /(?:^|[^а-яёa-z0-9_])достаточно(?![а-яёa-z0-9_])/iu,
  /(?:^|[^а-яёa-z0-9_])не\s+спрашивай(?:те)?(?![а-яёa-z0-9_])/iu,
  /(?:^|[^а-яёa-z0-9_])без\s+вопросов(?![а-яёa-z0-9_])/iu,
  /\b(?:just\s+do\s+it|wrap\s+up|stop\s+asking|no\s+questions|proceed)\b/i,
]

export function isStopPhrase(text) {
  const value = String(text || '')
  return STOP_PATTERNS.some(re => re.test(value))
}

/** Ordinary top-level sessions only: never subagents or side sessions. */
export function isOrdinaryTopLevel(session) {
  const header = session && session.header
  if (!header) return true
  if (typeof header.delegationDepth === 'number' && header.delegationDepth > 0) return false
  if (header.origin === 'subagent') return false
  return true
}

function userMessageText(data) {
  const content = data && Array.isArray(data.content)
    ? data.content
    : data && data.message && Array.isArray(data.message.content)
      ? data.message.content
      : []
  return content
    .filter(block => block && block.type === 'text' && typeof block.text === 'string')
    .map(block => block.text)
    .join('\n')
}

/** Tools callable while the first-interview gate is closed. */
export function isGateExempt(exec) {
  const name = exec && exec.name
  if (typeof name !== 'string' || name === '') return false
  return INTERVIEW_EXEMPT_TOOLS.has(name)
}

export const GRILL_GATE_DENIAL = 'Grill-me gate: this turn started with a new direct user request and the interview step has not run yet. Call grill_me NOW as your first tool call: pass the current frontier questions (one card with titles, questions, recommendations and options), or call grill_me with { "frontierEmpty": true, "understanding": "<one sentence>" } if the request is already fully specified or trivial. Only the outer run_code transport, grill_me and ask_user_question are callable until then; all other tools, including read-only inspection, are denied. If the user said to proceed without questions, the gate is already bypassed. Do not bypass the gate through raw filesystem/process access or subagents.'
export const GRILL_CARD_PENDING_DENIAL = 'Grill-me gate: the grill_me card is already open and waiting for the user. Do not call other tools or repeat the card. Finish the current turn with a short note and wait for the follow-up with the answers.'

/**
 * Deterministic per-turn start gate. A new direct human user message closes the
 * gate; calling grill_me (card or empty-frontier declaration) or a successful
 * ask_user_question opens it for the rest of the turn. A shown card keeps the
 * gate closed until the user's answer (or closing it) arrives asynchronously.
 * The user can always bypass via "просто делай"/"хватит вопросов"/"делай" etc.,
 * and /grill-me off disables the gate for that session.
 */
export class GrillGate {
  constructor(modes, ctx) {
    this.modes = modes || new WeakMap()
    this.ctx = ctx
    this.states = new WeakMap()
  }

  stateFor(session) {
    let state = this.states.get(session)
    if (!state) {
      state = { pending: false, epoch: 0, awaitingCard: false, cardAbort: null }
      this.states.set(session, state)
    }
    return state
  }

  /** New direct user message: abort the previous card and close the gate unless muted, ineligible or a stop phrase. */
  onUserMessage(session, event) {
    if (!session || !event || event.type !== 'user/message') return
    if (isLazyPreset(session, this.ctx)) {
      const lazyKind = event.data && event.data.source && event.data.source.kind
      if (lazyKind === 'user') this.cancelPendingCard(session)
      return
    }
    const data = event.data
    const kind = data && data.source && data.source.kind
    if (kind !== 'user') {
      const current = this.states.get(session)
      // A service follow-up (retrospective, backup report, approval-policy update)
      // starts a turn that is not a new user interview. Never leave it trapped
      // behind an old interview card: cancel that card and release the gate.
      if (current && current.awaitingCard && kind !== GRILL_ANSWER_SOURCE && isOrdinaryTopLevel(session) && this.modes.get(session) !== 'off') {
        this.cancelPendingCard(session)
        current.pending = false
      }
      return
    }
    const state = this.stateFor(session)
    state.epoch += 1
    this.cancelPendingCard(session)
    state.pending = false
    if (this.modes.get(session) === 'off' || !isOrdinaryTopLevel(session)) return
    state.pending = !isStopPhrase(userMessageText(data))
  }

  /** A successful ask_user_question fallback also counts as the interview step. */
  onToolResult(exec, result) {
    if (!exec || exec.name !== 'ask_user_question') return
    if (!result || result.isError !== false) return
    const session = exec.agent && exec.agent.session
    if (session) this.satisfy(session)
  }

  /**
   * Start one asynchronous card. The controller belongs to the gate, not to a
   * short-lived run_code step, so the card survives after the tool returns.
   */
  beginCard(session) {
    const state = this.stateFor(session)
    if (state.awaitingCard) return null
    const abort = new AbortController()
    state.awaitingCard = true
    state.cardAbort = abort
    state.pending = true
    return abort
  }

  isAwaiting(session) {
    return !!session && this.stateFor(session).awaitingCard === true
  }

  /** Finish the card opened with this exact controller; stale completions are ignored. */
  finishCard(session, abort) {
    const state = this.states.get(session)
    if (!state || (abort && state.cardAbort !== abort)) return
    state.cardAbort = null
    state.awaitingCard = false
    state.pending = false
  }

  /** Abort a pending card without touching pending state (new user messages decide it). */
  cancelPendingCard(session) {
    const state = session ? this.states.get(session) : null
    if (!state) return
    const abort = state.cardAbort
    state.cardAbort = null
    state.awaitingCard = false
    if (abort) {
      try { abort.abort() } catch {}
    }
  }

  satisfy(session) {
    if (!session) return
    this.cancelPendingCard(session)
    this.stateFor(session).pending = false
  }

  isPending(session) {
    return !!session && this.stateFor(session).pending === true
  }

  /** Monotonic guard: undefined allows, a string is the model-facing denial reason. */
  denial(exec) {
    if (!exec || typeof exec.name !== 'string') return undefined
    const session = exec.agent && exec.agent.session
    if (!session || !this.isPending(session)) return undefined
    if (this.modes.get(session) === 'off' || !isOrdinaryTopLevel(session) || isLazyPreset(session, this.ctx)) return undefined
    const state = this.stateFor(session)
    if (state.awaitingCard) {
      // run_code stays callable as the PTC transport: without it the model
      // cannot even reach grill_me. Nested calls still hit this guard.
      return exec.name === CARD_TOOL_NAME || exec.name === 'run_code' ? undefined : GRILL_CARD_PENDING_DENIAL + ' Blocked call: ' + exec.name + '.'
    }
    if (isGateExempt(exec)) return undefined
    return GRILL_GATE_DENIAL + ' Blocked call: ' + exec.name + '.'
  }
}

/** Runtime skill definitions registered with the DSH skills service. */
export function skillDefinitions() {
  return [
    {
      name: GRILLING_SKILL_NAME,
      description: GRILLING_DESCRIPTION,
      whenToUse: 'Use when the user asks to be grilled or interviewed about a plan, decision, or idea, wants to stress-test their thinking, uses "grill" trigger phrases, or when a complex/ambiguous plan needs sharp questions before acting. Also available directly as /grilling.',
      source: 'runtime',
      provider: PROVIDER,
      content: GRILLING_SKILL_CONTENT,
      invocation: { modelInvocable: true, userInvocable: true },
    },
    {
      name: GRILL_ME_SKILL_NAME,
      description: GRILL_ME_DESCRIPTION,
      whenToUse: 'User-invoked only: /grill-me runs a standalone, stateless design interview. Mirrors upstream disable-model-invocation: true.',
      source: 'runtime',
      provider: PROVIDER,
      content: GRILL_ME_SKILL_CONTENT,
      invocation: { modelInvocable: false, userInvocable: true },
    },
  ]
}

/** Only ordinary top-level sessions may see the card tool. */
export function isCardAllowed(agent) {
  const header = agent && agent.session && agent.session.header
  if (!header) return true
  if (typeof header.delegationDepth === 'number' && header.delegationDepth > 0) return false
  if (header.origin === 'subagent') return false
  return true
}

function cleanOptionLabel(label) {
  return String(label || '').replace(/\s*\(Recommended\)\s*$/i, '').trim()
}

/**
 * Convert model-provided frontier questions into DSH userQuestions items.
 * Every question gets the recommended answer first, marked (Recommended), so
 * the Web card preselects it; the user can still choose another option or
 * type a custom answer.
 */
export function buildGrillCard(input) {
  const rawQuestions = input && Array.isArray(input.questions) ? input.questions : []
  if (rawQuestions.length === 0) throw new Error('нужен хотя бы один вопрос')
  const usedIds = new Set()
  const questions = []
  for (let i = 0; i < rawQuestions.length; i++) {
    const raw = rawQuestions[i] || {}
    const question = String(raw.question || '').trim()
    const recommendation = cleanOptionLabel(raw.recommendation)
    if (!question) throw new Error(`вопрос Q${i + 1} пуст`)
    if (!recommendation) throw new Error(`для Q${i + 1} нужна recommendation`)
    let id = String(raw.id || `q${i + 1}`).trim() || `q${i + 1}`
    while (usedIds.has(id)) id = `${id}_${questions.length + 1}`
    usedIds.add(id)
    const title = String(raw.title || '').trim() || `Вопрос ${i + 1}`
    const header = `Q${i + 1} · ${title}`.slice(0, 120)
    const options = []
    const seen = new Set()
    const recDescription = 'Рекомендуемый вариант — можно выбрать в один клик или написать свой ответ.'
    options.push({ label: `${recommendation} (Recommended)`, description: recDescription })
    seen.add(recommendation.toLowerCase())
    const rawOptions = Array.isArray(raw.options) ? raw.options : []
    for (const entry of rawOptions) {
      const label = cleanOptionLabel(typeof entry === 'string' ? entry : entry && entry.label)
      if (!label) continue
      const key = label.toLowerCase()
      const description = String((entry && typeof entry === 'object' && entry.description) || '').trim() || 'Альтернативный вариант.'
      if (key === recommendation.toLowerCase()) {
        if (description !== 'Альтернативный вариант.') options[0].description = description
        continue
      }
      if (seen.has(key)) continue
      seen.add(key)
      options.push({ label, description })
    }
    const item = { id, header, question, options }
    if (raw.multiSelect === true) item.multiSelect = true
    questions.push(item)
  }
  return questions
}

export function extractGrillAnswers(questions, answer) {
  const byId = new Map()
  for (const item of (answer && Array.isArray(answer.answers) ? answer.answers : [])) {
    if (item && typeof item.id === 'string') byId.set(item.id, item)
  }
  return questions.map(q => {
    const item = byId.get(q.id)
    return {
      id: q.id,
      title: q.header.replace(/^Q\d+ · /, ''),
      selected: Array.isArray(item && item.selected) ? item.selected.slice() : [],
      custom: typeof (item && item.custom) === 'string' ? item.custom : '',
    }
  })
}

export function formatGrillAnswers(questions, answer) {
  const rows = extractGrillAnswers(questions, answer)
  const lines = []
  for (const row of rows) {
    lines.push(`${row.title}:`)
    if (row.selected.length > 0) lines.push(`- Выбор: ${row.selected.join('; ')}`)
    if (row.custom) lines.push(`- Свой ответ: ${row.custom}`)
    if (row.selected.length === 0 && !row.custom) lines.push('- Пропущено (ответа нет).')
  }
  const anyAnswer = rows.some(row => row.selected.length > 0 || row.custom)
  return [
    'Ответы пользователя из карточки grill_me:',
    ...lines,
    '',
    anyAnswer
      ? 'Учти это как ответы текущего раунда: обнови дерево, пересчитай frontier и задай следующий раунд через grill_me (если он доступен). Не выбирай за пользователя ответы на пропущенные вопросы.'
      : 'Пользователь не ответил ни на один вопрос. Не повторяй ту же карточку автоматически; уточни, продолжить ли интервью, или зафиксируй вопросы как открытые.',
  ].join('\n')
}

export function createGrillCardTool(ctx, modes, gate, pool) {
  const activeGate = gate || new GrillGate(modes || new WeakMap())
  return {
    name: CARD_TOOL_NAME,
    host: 'independent',
    description: CARD_TOOL_DESCRIPTION,
    parameters: {
      type: 'object',
      properties: {
        title: {
          type: 'string',
          description: 'Optional short title of the round; individual questions carry their own titles.',
        },
        frontierEmpty: {
          type: 'boolean',
          description: 'Set true when the request is already fully specified or trivial and there is no open decision to ask about. Opens the turn without showing a card.',
        },
        understanding: {
          type: 'string',
          description: 'For frontierEmpty=true: one sentence stating how you understand the request and what you will do.',
        },
        final: {
          type: 'boolean',
          description: 'Capability-pool preset only: mark the final round that presents the task plan and the capability pool for explicit user confirmation. Requires plan and pool.',
        },
        plan: {
          type: 'string',
          description: 'For final=true: the task plan (goals, steps, acceptance) shown to the user and used as the session plan.',
        },
        pool: {
          type: 'object',
          description: 'For final=true: capabilities to unlock after user confirmation: skills (exact names), plugins (installed bundle ids) and optional explicit tool names.',
          properties: {
            skills: { type: 'array', items: { type: 'string' } },
            plugins: { type: 'array', items: { type: 'string' } },
            tools: { type: 'array', items: { type: 'string' } },
          },
          additionalProperties: false,
        },
        questions: {
          type: 'array',
          description: 'All questions of the current frontier, asked together in one card. Omit or leave empty only with frontierEmpty=true.',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', description: 'Stable id echoed in the structured result; optional.' },
              title: { type: 'string', description: 'Short heading, for example "Приватность" or "Автозапуск".' },
              question: { type: 'string', description: 'The question and any essential context, in the user\'s language.' },
              recommendation: { type: 'string', description: 'Your recommended answer. It becomes the first option marked (Recommended) and is preselected.' },
              options: {
                type: 'array',
                description: 'Alternative answers besides the recommendation. 1–4 short, mutually exclusive options recommended.',
                items: {
                  type: 'object',
                  properties: {
                    label: { type: 'string', description: 'Short option label.' },
                    description: { type: 'string', description: 'One sentence explaining the tradeoff or impact.' },
                  },
                  required: ['label'],
                  additionalProperties: false,
                },
              },
              multiSelect: { type: 'boolean', description: 'Allow choosing several options. Defaults to false.' },
            },
            required: ['question', 'recommendation'],
            additionalProperties: false,
          },
        },
      },
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          status: { type: 'string', enum: ['pending', 'answered', 'proceed', 'cancelled', 'unavailable', 'invalid'] },
          message: { type: 'string' },
          answers: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string' },
                title: { type: 'string' },
                selected: { type: 'array', items: { type: 'string' } },
                custom: { type: 'string' },
              },
              required: ['id', 'title', 'selected', 'custom'],
              additionalProperties: false,
            },
          },
        },
        required: ['status', 'message', 'answers'],
        additionalProperties: false,
      },
      render(_args, value) {
        return [{ type: 'text', text: String((value && value.message) || '') }]
      },
    },
    async execute(args, exec) {
      const agent = exec && exec.agent
      const session = agent && agent.session
      if (!agent || !ctx || !ctx.userQuestions || typeof ctx.userQuestions.ask !== 'function') {
        return { status: 'unavailable', message: 'grill_me: сервис карточек вопросов недоступен. Задай вопросы текстом по формату раунда.', answers: [] }
      }
      if (!isCardAllowed(agent)) {
        return { status: 'unavailable', message: 'grill_me: карточки доступны только в обычной верхнеуровневой сессии; субагент должен вернуть открытые вопросы в своём итоговом ответе.', answers: [] }
      }
      if (modes && session && modes.get(session) === 'off') {
        return { status: 'unavailable', message: 'grill_me выключен для этой сессии командой /grill-me off. Не задавай карточку; коротко заверши ответ.', answers: [] }
      }
      const lazy = !!(pool && session && pool.isLazy(session))
      let lazyState = null
      let finalInfo = null
      if (lazy) {
        lazyState = pool.stateFor(session)
        if (lazyState.phase === 'routing') {
          return { status: 'invalid', message: 'grill_me: сначала вызови route_request({ decision: "interview", understanding, reason }). Интервью недоступно до классификации запроса.', answers: [] }
        }
        if (args && args.final === true) {
          const plan = String(args.plan || '').trim()
          if (!plan) {
            return { status: 'invalid', message: 'grill_me: для final:true нужен непустой plan (план задач).', answers: [] }
          }
          const snapshot = await pool.refresh(agent, exec && exec.signal)
          const validation = pool.validatePool(args.pool, snapshot)
          if (!validation.ok) {
            return { status: 'invalid', message: 'grill_me: пул не прошёл проверку по лёгкому слою — ' + validation.errors.join('; ') + '. Исправь pool (точные имена из list_capabilities) и повтори финальную карточку.', answers: [] }
          }
          finalInfo = { plan, validation }
          const hasQuestions = Array.isArray(args.questions) && args.questions.length > 0
          if (!hasQuestions) {
            args = {
              ...args,
              questions: [{
                id: 'confirm',
                title: 'Подтверждение пула',
                question: 'Подтвердить план задач и пул инструментов/скиллов? После подтверждения пул будет разблокирован для этой сессии.',
                recommendation: 'Да, приступай',
                options: [{ label: 'Нет, скорректировать', description: 'Пул останется заблокированным; модель уточнит изменения.' }],
              }],
            }
          }
        }
      }
      if (args && args.frontierEmpty === true) {
        activeGate.satisfy(session)
        const understanding = String(args.understanding || '').trim()
        return {
          status: 'proceed',
          message: 'Frontier пуст: карточка не показывается, гейт открыт. ' + (understanding ? `Понимание запроса: ${understanding}. ` : '') + 'Коротко подтверди понимание и сразу действуй по рекомендованным умолчаниям; не задавай вопросов ради вопросов.',
          answers: [],
        }
      }
      let questions
      try {
        questions = buildGrillCard(args)
      } catch (error) {
        return { status: 'invalid', message: `grill_me: не удалось собрать карточку — ${error instanceof Error ? error.message : String(error)}. Исправь аргументы и вызови инструмент снова (или frontierEmpty:true, если вопросов нет).`, answers: [] }
      }
      if (activeGate.isAwaiting(session)) {
        return {
          status: 'pending',
          message: 'grill_me: карточка этого раунда уже открыта и ждёт ответа пользователя. Не вызывай инструмент снова и не запускай другие инструменты; заверши ход коротким сообщением и жди follow-up с ответами.',
          answers: [],
        }
      }
      const abort = activeGate.beginCard(session)
      if (!abort) {
        return {
          status: 'pending',
          message: 'grill_me: карточка этого раунда уже открыта и ждёт ответа пользователя. Заверши ход и жди follow-up с ответами.',
          answers: [],
        }
      }
      // Deliberately not tied to exec.signal: the tool returns immediately and the
      // card must outlive the short PTC call that showed it (120 s default timeout).
      void (async () => {
        try {
          const answer = await ctx.userQuestions.ask({ questions, agent, signal: abort.signal })
          if (abort.signal.aborted) return
          let text = formatGrillAnswers(questions, answer)
          if (finalInfo && lazyState && pool) {
            const rows = extractGrillAnswers(questions, answer)
            const confirmed = isAffirmativeFinal(rows)
            if (confirmed) {
              pool.applyPool(lazyState, finalInfo.plan, finalInfo.validation.pool, finalInfo.validation.resolvedTools)
            }
            text = finalFollowupText(questions, answer, {
              confirmed,
              tools: confirmed ? finalInfo.validation.resolvedTools : [],
              skills: confirmed ? finalInfo.validation.pool.skills : [],
            }, formatGrillAnswers)
          }
          if (typeof agent.followup === 'function') {
            try {
              agent.followup({
                id: randomUUID(),
                role: 'user',
                content: [{ type: 'text', text }],
                source: { kind: GRILL_ANSWER_SOURCE },
              })
            } catch (error) {
              if (ctx.logger && typeof ctx.logger.warn === 'function') {
                ctx.logger.warn('grill-me: follow-up with answers failed: ' + (error instanceof Error ? error.message : String(error)))
              }
            }
          }
        } catch (error) {
          if (abort.signal.aborted) return
          const code = error && typeof error === 'object' ? error.code : ''
          if (code !== 'ASK_CANCELLED' && ctx.logger && typeof ctx.logger.warn === 'function') {
            ctx.logger.warn('grill-me: card failed: ' + (error instanceof Error ? error.message : String(error)))
          }
        } finally {
          activeGate.finishCard(session, abort)
        }
      })()
      return {
        status: 'pending',
        message: 'grill_me: карточка показана пользователю. НЕ вызывай другие инструменты и не повторяй grill_me; заверши текущий ход коротким сообщением и жди. Ответы придут в эту сессию отдельным follow-up сообщением, после чего гейт откроется автоматически.',
        answers: [],
      }
    },
  }
}

/** Plain user-role message for a /grill-me <text> command (same shape as createUserMessage). */
export function grillMessage(text) {
  return { id: randomUUID(), role: 'user', content: [{ type: 'text', text }], source: { kind: 'user' } }
}

/** Automatic mode is ON unless this session explicitly muted it with /grill-me off. */
export function isGrillActive(session, modes) {
  return !!session && modes.get(session) !== 'off'
}

/**
 * Optional /grill-me control command. The plugin is already ON by default;
 * this command only mutes, restores or reports the mode, or optionally
 * forwards trailing text to the agent. It never registers or blocks a tool.
 * @param {{agent?: any, rawInput?: string, attachments?: any[]}} invocation
 * @param {WeakMap<object, 'on'|'off'>} modes per-session opt-out state
 */
export function executeGrillCommand(invocation, modes, gate) {
  const agent = invocation && invocation.agent
  const session = agent && agent.session
  if (!session) return { kind: 'error', text: 'Grill me: no active session for this command.' }
  const raw = typeof invocation.rawInput === 'string' ? invocation.rawInput.trim() : ''
  const control = raw.toLowerCase()
  if (control === 'status' || control === 'статус') {
    return { kind: 'success', text: isGrillActive(session, modes) ? 'Grill me: ON (automatic after every request). /grill-me off — выключить для этой сессии.' : 'Grill me: OFF для этой сессии (выключено вручную). /grill-me on — вернуть автоматический режим.' }
  }
  if (control === 'off' || control === 'stop' || control === 'done' || control === 'выкл') {
    modes.set(session, 'off')
    if (gate) gate.satisfy(session)
    return { kind: 'success', text: 'Grill me: OFF для этой сессии. Автоинтервью отключено до /grill-me on.' }
  }
  if (control === '' || control === 'on' || control === 'вкл') {
    modes.set(session, 'on')
    return { kind: 'success', text: 'Grill me: ON. Режим включён по умолчанию и срабатывает автоматически после каждого запроса — вручную запускать не нужно. Выключить: /grill-me off.' }
  }
  modes.set(session, 'on')
  if (gate) gate.cancelPendingCard(session)
  if (typeof agent.followup !== 'function') return { kind: 'error', text: 'Grill me: этот агент не поддерживает follow-up, поэтому текст после /grill-me не отправлен. Отправьте запрос обычным сообщением.' }
  try {
    agent.followup(grillMessage(raw))
  } catch (error) {
    return { kind: 'error', text: 'Grill me: не удалось передать текст агенту: ' + (error instanceof Error ? error.message : String(error)) }
  }
  return { kind: 'success', text: 'Grill me: ON. Текст передан агенту; интервью запускается автоматически. Выключить: /grill-me off.' }
}

/**
 * Register the system-prompt sections (automatic interview ON by default), the
 * per-turn start gate (side-effecting tools are denied until grill_me or
 * ask_user_question runs), two runtime skills, the optional /grill-me control
 * command and the optional `grill_me` question-card tool.
 */
export function apply(ctx) {
  const systemPrompt = ctx && ctx.systemPrompt
  if (!systemPrompt || typeof systemPrompt.section !== 'function') {
    throw new TypeError('dsh-grill-me: systemPrompt.section is required')
  }
  const modes = new WeakMap()
  const gate = new GrillGate(modes, ctx)
  const pool = new CapabilityPool({ ctx, modes, gate, formatter: formatGrillAnswers })
  // Auto-build the light-layer snapshot on load; refreshed again on user turns and on list_capabilities.
  void pool.refresh(undefined, undefined).catch(() => {})
  systemPrompt.section({
    name: SECTION_NAME,
    order: SECTION_ORDER,
    text: (context) => {
      const session = context && context.agent && context.agent.session
      return isLazyPreset(session, ctx) ? '' : SYSTEM_GUIDANCE
    },
    interpolate: false,
  })
  systemPrompt.section({
    name: ACTIVE_SECTION_NAME,
    order: ACTIVE_SECTION_ORDER,
    text: (context) => {
      const session = context && context.agent && context.agent.session
      if (isLazyPreset(session, ctx)) return ''
      return isGrillActive(session, modes) ? ACTIVE_INTERVIEW_PROMPT : ''
    },
    interpolate: false,
  })
  systemPrompt.section({
    name: CAPABILITY_SECTION_NAME,
    order: CAPABILITY_SECTION_ORDER,
    text: (context) => {
      const session = context && context.agent && context.agent.session
      if (!session || !pool.isEnabled(session)) return ''
      return LAZY_BASE_PROMPT + '\n\n' + phasePrompt(pool.stateFor(session))
    },
    interpolate: false,
  })
  if (typeof ctx.on === 'function') {
    ctx.on('session/event', (session, event) => {
      pool.onUserMessage(session, event)
      gate.onUserMessage(session, event)
    }, { global: true })
    ctx.on('tools/result', (exec, result) => gate.onToolResult(exec, result), { global: true })
    ctx.on('session/disposed', (session) => {
      if (!session) return
      gate.cancelPendingCard(session)
      gate.states.delete(session)
      pool.states.delete(session)
    }, { global: true })
  }
  if (typeof ctx.inject !== 'function') return
  ctx.inject(['tools'], (scope) => {
    if (!scope || !scope.tools || typeof scope.tools.guard !== 'function') return
    const effect = typeof scope.effect === 'function'
      ? scope.effect.bind(scope)
      : typeof ctx.effect === 'function'
        ? ctx.effect.bind(ctx)
        : (fn) => fn()
    effect(() => scope.tools.guard((exec) => gate.denial(exec) || pool.denial(exec)))
  })
  ctx.inject(['tools', 'userQuestions'], (scope) => {
    if (!scope || !scope.tools || typeof scope.tools.register !== 'function') return
    if (!scope.userQuestions || typeof scope.userQuestions.ask !== 'function') return
    scope.tools.register(createGrillCardTool(scope, modes, gate, pool))
    scope.tools.register(createRouteTool(pool))
    scope.tools.register(createCatalogTool(pool))
    scope.tools.register(createLoadSkillTool(pool))
    scope.tools.register(createLoadPluginTool(pool))
  })
  ctx.inject(['skills'], (scope) => {
    const skills = scope && scope.skills
    if (!skills || typeof skills.register !== 'function') return
    for (const definition of skillDefinitions()) skills.register(definition)
  })
  ctx.inject(['commands'], (scope) => {
    const commands = scope && scope.commands
    if (!commands || typeof commands.register !== 'function') return
    commands.register({
      definitionId: PLUGIN_ID,
      name: COMMAND_NAME,
      description: 'Control automatic grill-me: status (default ON after every request), off to mute, on to restore; optional text forwards to the agent',
      input: { hint: '[on|off|status|<text>]' },
      handler: (invocation) => executeGrillCommand(invocation, modes, gate),
    })
  })
}
