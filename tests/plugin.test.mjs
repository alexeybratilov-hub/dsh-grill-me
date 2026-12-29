import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {
  apply, name, inject, PLUGIN_ID, VERSION, SECTION_NAME, SECTION_ORDER, ACTIVE_SECTION_NAME, ACTIVE_SECTION_ORDER, COMMAND_NAME, PROVIDER,
  GRILLING_SKILL_NAME, GRILL_ME_SKILL_NAME, SYSTEM_GUIDANCE, ACTIVE_INTERVIEW_PROMPT,
  GRILLING_SKILL_CONTENT, GRILL_ME_SKILL_CONTENT, skillDefinitions, stripFrontmatter, executeGrillCommand, grillMessage,
  CARD_TOOL_NAME, CARD_TOOL_DESCRIPTION, buildGrillCard, extractGrillAnswers, formatGrillAnswers, createGrillCardTool, isCardAllowed,
  READ_ONLY_TOOLS, READ_ONLY_PLUGIN_ACTIONS, isStopPhrase, isOrdinaryTopLevel, isGateExempt, GRILL_GATE_DENIAL, GrillGate,
} from '../index.js'

function mount() {
  const sections = []
  const skills = []
  const commands = []
  const tools = []
  const asks = []
  const injected = []
  const guards = []
  const listeners = new Map()
  const scope = {
    tools: {
      register(definition) { tools.push(definition); return () => {} },
      guard(fn) { guards.push(fn); return () => {} },
    },
    userQuestions: {
      async ask(request) {
        asks.push(request)
        return { answers: request.questions.map(q => ({ id: q.id, selected: [q.options[0].label.replace(/\s*\(Recommended\)\s*$/, '')] })) }
      },
    },
  }
  const ctx = {
    systemPrompt: { section(section) { sections.push(section) } },
    on(event, fn, options) {
      if (!listeners.has(event)) listeners.set(event, [])
      listeners.get(event).push({ fn, options })
      return () => {}
    },
    inject(names, callback) {
      injected.push(names)
      if (names.includes('tools')) callback(scope)
      else if (names.includes('skills')) callback({ skills: { register(definition) { skills.push(definition) } } })
      else if (names.includes('commands')) callback({ commands: { register(definition) { commands.push(definition) } } })
    },
  }
  apply(ctx)
  return { sections, skills, commands, tools, asks, injected, guards, listeners, scope }
}

function userEvent(text, kind = 'user') {
  return { type: 'user/message', data: { content: [{ type: 'text', text }], source: { kind } } }
}

function sessionWith(header = {}) {
  return { id: 'session-gate', header }
}

function agentFor(session) {
  const followups = []
  return { agent: { session, followup(message) { followups.push(message) } }, followups }
}

function deferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

async function flush() { await new Promise(resolve => setTimeout(resolve, 0)) }

test('module identity: advisory plugin, systemPrompt is required and card tools are optional injections', async () => {
  assert.equal(name, 'grill-me')
  assert.equal(PLUGIN_ID, 'dsh-grill-me')
  assert.equal(VERSION, '2.0.0')
  assert.deepEqual(inject, ['systemPrompt'])
  assert.equal(inject.includes('tools'), false)
  assert.equal('apply' in await import('../index.js'), true)
})

test('apply registers prompt sections, the per-turn guard, event listeners, card tool, skills and command', () => {
  const { sections, skills, tools, injected, guards, listeners } = mount()
  assert.equal(sections.length, 3)
  const section = sections[0]
  assert.equal(section.name, 'workflow:grill-me')
  assert.equal(section.order, 710)
  assert.equal(section.interpolate, false)
  assert.equal(typeof section.text, 'function')
  assert.equal(section.text({}), SYSTEM_GUIDANCE)
  assert.equal(sections[1].name, 'workflow:grill-me:active')
  assert.equal(sections[1].order, 711)
  assert.equal(typeof sections[1].text, 'function')
  assert.equal(sections[2].name, 'workflow:capability-pool')
  assert.equal(sections[2].order, 712)
  assert.equal(typeof sections[2].text, 'function')
  assert.equal(tools.length, 5)
  assert.deepEqual(tools.map(t => t.name), [CARD_TOOL_NAME, 'route_request', 'list_capabilities', 'load_skill', 'load_plugin'])
  for (const tool of tools) assert.equal(tool.host, 'independent')
  assert.equal(guards.length, 1)
  assert.equal(typeof guards[0], 'function')
  assert.equal(guards[0]({ name: 'read' }), undefined, 'no session means no pending turn')
  for (const event of ['session/event', 'tools/result', 'session/disposed']) {
    assert.ok(listeners.has(event), event + ' listener is registered')
    assert.equal(listeners.get(event)[0].options.global, true)
  }
  assert.equal(skills.length, 2)
  assert.deepEqual(injected, [['tools'], ['tools', 'userQuestions'], ['skills'], ['commands']])
})

test('guidance describes the always-on first-call gate, async pending card and stop phrases', () => {
  assert.match(SYSTEM_GUIDANCE, /ALWAYS ON by default/)
  assert.match(SYSTEM_GUIDANCE, /After EVERY direct user request/)
  assert.match(SYSTEM_GUIDANCE, /No .*call is needed/)
  assert.match(SYSTEM_GUIDANCE, /never wait for one/)
  assert.match(SYSTEM_GUIDANCE, /enforced start gate/i)
  assert.match(SYSTEM_GUIDANCE, /Call `grill_me` as your FIRST tool call/)
  assert.match(SYSTEM_GUIDANCE, /returns `pending` immediately/)
  assert.match(SYSTEM_GUIDANCE, /outer `run_code` transport/)
  assert.match(SYSTEM_GUIDANCE, /follow-up message/)
  assert.match(SYSTEM_GUIDANCE, /frontierEmpty: true/)
  assert.match(SYSTEM_GUIDANCE, /просто делай/)
  assert.match(SYSTEM_GUIDANCE, /хватит вопросов/)
  assert.match(SYSTEM_GUIDANCE, /recommended defaults/i)
  assert.match(SYSTEM_GUIDANCE, /Facts are your job/)
  assert.match(SYSTEM_GUIDANCE, /Decisions belong to the user/)
  assert.match(SYSTEM_GUIDANCE, /grill_me` card tool/)
  assert.match(SYSTEM_GUIDANCE, /Recommended/)
  assert.match(SYSTEM_GUIDANCE, /custom answer/)
})

test('exactly two runtime skills are registered with upstream-matching invocation policies', () => {
  const { skills, injected } = mount()
  assert.deepEqual(injected, [['tools'], ['tools', 'userQuestions'], ['skills'], ['commands']])
  assert.deepEqual(skills.map((s) => s.name), [GRILLING_SKILL_NAME, GRILL_ME_SKILL_NAME])
  for (const skill of skills) {
    assert.equal(skill.source, 'runtime')
    assert.equal(skill.provider, PROVIDER)
    assert.equal(skill.provider, 'dsh-grill-me')
    assert.ok(skill.description.length > 0)
    assert.ok(skill.whenToUse.length > 0)
    assert.ok(skill.content.length > 500)
    assert.equal(skill.content.startsWith('---'), false, 'frontmatter must be stripped for runtime content')
  }
  const grilling = skills.find((s) => s.name === 'grilling')
  const grillMe = skills.find((s) => s.name === 'grill-me')
  assert.deepEqual(grilling.invocation, { modelInvocable: true, userInvocable: true })
  assert.deepEqual(grillMe.invocation, { modelInvocable: false, userInvocable: true })
  assert.equal(grilling.description, 'Grill the user relentlessly about a plan, decision, or idea. Use when the user wants to stress-test their thinking, or uses any "grill" trigger phrases.')
  assert.equal(grillMe.description, 'A relentless interview to sharpen a plan or design.')
})

test('grilling keeps the upstream design-tree / frontier / round protocol verbatim', () => {
  const c = GRILLING_SKILL_CONTENT
  assert.match(c, /Interview the user relentlessly until you reach a shared understanding\. Map this as a \*\*design tree\*\*/)
  assert.match(c, /The \*\*frontier\*\* is every decision whose prerequisites are already settled/)
  assert.match(c, /Ask the whole frontier in one round: number each question and give your recommended answer\. Then wait for the user's answers before the next round\./)
  assert.ok(c.includes('❓ **Q1** - **<question title>**:'))
  assert.ok(c.includes('➡️ <your recommended answer>'))
  assert.match(c, /Word each question so "yes" accepts your recommended answer\./)
  assert.match(c, /Finding _facts_ is your job, never the user's\./)
  assert.match(c, /dispatch a sub-agent with a fresh context window to find it/)
  assert.match(c, /The session is done when the frontier is empty: every branch of the design tree visited, every fact looked up, nothing left silently assumed\./)
  assert.match(c, /Do not act on it until the user confirms you have reached a shared understanding\./)
})

test('DSH additions cover stopping, one-at-a-time, facts fallback, prototypes, uncertainty and summary', () => {
  const c = GRILLING_SKILL_CONTENT
  assert.match(c, /## DSH notes and additions/)
  assert.match(c, /The user owns the scope/)
  assert.ok(c.includes('хватит вопросов') && c.includes('достаточно') && c.includes('просто делай'))
  assert.match(c, /one question at a time/i)
  assert.match(c, /if subagents are unavailable or unnecessary, inspect directly/)
  assert.match(c, /Ungrillable questions/)
  assert.match(c, /throwaway prototype or experiment/)
  assert.match(c, /"I don't know" is a valid answer/)
  assert.match(c, /End with a shared-understanding summary/)
  assert.match(c, /writes no files, runs no side-effecting changes and does not start implementing/)
  assert.match(c, /explicitly told you to proceed/)
  assert.match(c, /Cards first, text fallback/)
  assert.match(c, /Treat card answers as decisions/)
  assert.ok(c.includes('`grill_me`'))
  assert.match(c, /custom answer/)
})

test('grill-me is self-contained: full protocol embedded, not upstream one-line indirection', () => {
  const c = GRILL_ME_SKILL_CONTENT
  assert.match(c, /^The user explicitly invoked/)
  assert.match(c, /standalone, stateless planning conversation/)
  assert.match(c, /Interview the user relentlessly until you reach a shared understanding/)
  assert.match(c, /The \*\*frontier\*\* is every decision whose prerequisites are already settled/)
  assert.match(c, /The session is done when the frontier is empty/)
  assert.ok(c.includes('## DSH notes and additions'))
  assert.notEqual(c.trim(), 'Call the Skill tool with "grilling".')
})

test('bundled SKILL.md files remain valid upstream-style documents', () => {
  const g = fs.readFileSync(new URL('../skills/grilling/SKILL.md', import.meta.url), 'utf8')
  const m = fs.readFileSync(new URL('../skills/grill-me/SKILL.md', import.meta.url), 'utf8')
  assert.match(g, /^---\nname: grilling\ndescription: /)
  assert.match(m, /^---\nname: grill-me\ndescription: A relentless interview to sharpen a plan or design\.\ndisable-model-invocation: true\n---/)
  assert.equal(stripFrontmatter(g), GRILLING_SKILL_CONTENT)
  assert.equal(stripFrontmatter(m), GRILL_ME_SKILL_CONTENT)
})

test('stripFrontmatter handles BOM and CRLF and never eats body separators', () => {
  assert.equal(stripFrontmatter('\uFEFF---\r\nname: x\r\n---\r\nBody\r\n---\r\nmore'), 'Body\r\n---\r\nmore')
  assert.equal(stripFrontmatter('No frontmatter\n---\nbody'), 'No frontmatter\n---\nbody')
})

test('skillDefinitions returns fresh definitions and no tool/guard functionality exists', async () => {
  const one = skillDefinitions()
  one[0].description = 'mutated'
  one[0].invocation.modelInvocable = false
  const two = skillDefinitions()
  assert.equal(two[0].description, 'Grill the user relentlessly about a plan, decision, or idea. Use when the user wants to stress-test their thinking, or uses any "grill" trigger phrases.')
  assert.deepEqual(two[0].invocation, { modelInvocable: true, userInvocable: true })
  const mod = await import('../index.js')
  for (const forbidden of ['guard', 'createGuard', 'deny', 'denial', 'HardGate', 'APPROVE_LABEL']) assert.equal(forbidden in mod, false, forbidden + ' must not be exported')
})


test('/grill-me command registers with usage hint and does not use tools', () => {
  const { commands, tools } = mount()
  assert.equal(tools[0].name, CARD_TOOL_NAME)
  assert.equal(commands.length, 1)
  assert.equal(commands[0].definitionId, 'dsh-grill-me')
  assert.equal(commands[0].name, COMMAND_NAME)
  assert.equal(COMMAND_NAME, 'grill-me')
  assert.match(commands[0].description, /automatic grill-me/i)
  assert.match(commands[0].description, /default ON after every request/i)
  assert.match(commands[0].input.hint, /on\|off\|status/)
  assert.equal(typeof commands[0].handler, 'function')
})

test('fresh sessions are auto-active after every request without any command; off mutes only that session', () => {
  const { sections, commands } = mount()
  const activePrompt = sections[1].text
  const a = { session: { id: 'a' } }
  const b = { session: { id: 'b' } }
  // No /grill-me command was called: both sessions are already in automatic mode.
  assert.equal(activePrompt({ agent: a }), ACTIVE_INTERVIEW_PROMPT)
  assert.equal(activePrompt({ agent: b }), ACTIVE_INTERVIEW_PROMPT)
  assert.equal(activePrompt({}), '')
  let res = commands[0].handler({ agent: a, rawInput: 'status' })
  assert.match(res.text, /ON \(automatic after every request\)/)
  res = commands[0].handler({ agent: a, rawInput: '' })
  assert.equal(res.kind, 'success')
  assert.match(res.text, /ON/)
  assert.equal(activePrompt({ agent: a }), ACTIVE_INTERVIEW_PROMPT)
  res = commands[0].handler({ agent: a, rawInput: 'off' })
  assert.equal(res.kind, 'success')
  assert.match(res.text, /OFF/)
  assert.equal(activePrompt({ agent: a }), '')
  assert.equal(activePrompt({ agent: b }), ACTIVE_INTERVIEW_PROMPT)
  res = commands[0].handler({ agent: a, rawInput: 'status' })
  assert.match(res.text, /OFF/)
  res = commands[0].handler({ agent: a, rawInput: 'on' })
  assert.match(res.text, /ON/)
  assert.equal(activePrompt({ agent: a }), ACTIVE_INTERVIEW_PROMPT)
  assert.match(ACTIVE_INTERVIEW_PROMPT, /Automatic grilling interview \(ON by default; start gate enforced\)/)
  assert.match(ACTIVE_INTERVIEW_PROMPT, /active automatically after EVERY direct user request/)
  assert.match(ACTIVE_INTERVIEW_PROMPT, /did not need to type any special command/)
  assert.match(ACTIVE_INTERVIEW_PROMPT, /call `grill_me` FIRST/)
  assert.match(ACTIVE_INTERVIEW_PROMPT, /returns `pending` immediately/)
  assert.match(ACTIVE_INTERVIEW_PROMPT, /frontierEmpty: true/)
  assert.match(ACTIVE_INTERVIEW_PROMPT, /never forces answers/)
})

test('/grill-me <idea> enables mode, forwards trimmed text once and never blocks', () => {
  const { sections, commands } = mount()
  const { agent, followups } = agentFor({ id: 'session-a' })
  const res = commands[0].handler({ agent, rawInput: '  хочу переделать плагины  ', attachments: [] })
  assert.equal(res.kind, 'success')
  assert.match(res.text, /ON/)
  assert.equal(followups.length, 1)
  const msg = followups[0]
  assert.equal(msg.role, 'user')
  assert.deepEqual(msg.content, [{ type: 'text', text: 'хочу переделать плагины' }])
  assert.deepEqual(msg.source, { kind: 'user' })
  assert.equal(typeof msg.id, 'string')
  assert.equal(sections[1].text({ agent }), ACTIVE_INTERVIEW_PROMPT)
  assert.notEqual(grillMessage('x').id, grillMessage('x').id)
})

test('/grill-me error paths are human-readable and never block tools', () => {
  const active = new WeakMap()
  assert.equal(executeGrillCommand({ rawInput: '' }, active).kind, 'error')
  const agent = { session: { id: 's' } }
  const res = executeGrillCommand({ agent, rawInput: 'идея без followup' }, active)
  assert.equal(res.kind, 'error')
  assert.match(res.text, /follow-up/)
  const broken = { session: { id: 'b' }, followup() { throw new Error('boom') } }
  const r2 = executeGrillCommand({ agent: broken, rawInput: 'идея' }, active)
  assert.equal(r2.kind, 'error')
  assert.match(r2.text, /boom/)
})

test('guidance carries the automatic protocol even when the skill tool is unavailable', () => {
  assert.match(SYSTEM_GUIDANCE, /After each new user request, call `grill_me` first/)
  assert.match(SYSTEM_GUIDANCE, /immediately ask the whole current frontier in one numbered round with your recommended answer/)
  assert.match(SYSTEM_GUIDANCE, /design tree/)
  assert.match(SYSTEM_GUIDANCE, /recommended answer/)
  assert.match(SYSTEM_GUIDANCE, /If the user asks for one question at a time, ask only one frontier question per round/)
  assert.match(SYSTEM_GUIDANCE, /If the user is answering a pending round/)
  assert.match(SYSTEM_GUIDANCE, /Finish the tree with a compact shared-understanding summary/)
  assert.match(SYSTEM_GUIDANCE, /\/grill-me off/)
})

test('buildGrillCard marks the recommendation first, dedupes it and preserves alternatives', () => {
  const questions = buildGrillCard({
    title: 'Раунд 1',
    questions: [
      {
        id: 'privacy',
        title: 'Приватность',
        question: 'Делать репозиторий настроек приватным?',
        recommendation: 'Приватный',
        options: [
          { label: 'Приватный (Recommended)', description: 'Только для владельца.' },
          { label: 'Публичный', description: 'Видно всем.' },
        ],
      },
      {
        title: 'Секреты',
        question: 'Что делать с секретами?',
        recommendation: 'Шифровать',
        options: ['Открытым текстом', 'Шифровать', 'Не включать'],
        multiSelect: false,
      },
    ],
  })
  assert.equal(questions.length, 2)
  assert.equal(questions[0].id, 'privacy')
  assert.match(questions[0].header, /^Q1 · Приватность$/)
  assert.equal(questions[0].options[0].label, 'Приватный (Recommended)')
  assert.equal(questions[0].options[0].description, 'Только для владельца.')
  assert.deepEqual(questions[0].options.slice(1).map(option => option.label), ['Публичный'])
  assert.equal(questions[1].id, 'q2')
  assert.equal(questions[1].options[0].label, 'Шифровать (Recommended)')
  assert.deepEqual(questions[1].options.slice(1).map(option => option.label), ['Открытым текстом', 'Не включать'])
  assert.equal(questions[1].multiSelect, undefined)
  assert.throws(() => buildGrillCard({ questions: [] }), /хотя бы один вопрос/)
  assert.throws(() => buildGrillCard({ questions: [{ question: 'x' }] }), /нужна recommendation/)
  assert.throws(() => buildGrillCard({ questions: [{ question: '', recommendation: 'x' }] }), /пуст/)
})

test('grill_me returns pending immediately and delivers selected/custom answers by follow-up', async () => {
  const asks = []
  const gateReply = deferred()
  const ctx = {
    logger: { warn() {} },
    userQuestions: {
      ask(request) {
        asks.push(request)
        return gateReply.promise
      },
    },
  }
  const session = { id: 'session-card', header: {} }
  const modes = new WeakMap()
  const gate = new GrillGate(modes)
  const followups = []
  const agent = { session, followup(message) { followups.push(message) } }
  gate.onUserMessage(session, userEvent('Сделай карточку'))
  const tool = createGrillCardTool(ctx, modes, gate)
  assert.equal(tool.name, CARD_TOOL_NAME)
  assert.equal(tool.host, 'independent')
  assert.match(CARD_TOOL_DESCRIPTION, /returns immediately with status \"pending\"/)
  assert.match(CARD_TOOL_DESCRIPTION, /follow-up message/)
  const result = await tool.execute({
    questions: [
      { id: 'q1', title: 'Приватность', question: 'Приватный?', recommendation: 'Приватный', options: ['Публичный'] },
      { id: 'q2', title: 'Секреты', question: 'Что с секретами?', recommendation: 'Шифровать', options: ['Не включать'] },
      { id: 'q3', title: 'Позже?', question: 'Делать сейчас?', recommendation: 'Да' },
    ],
  }, { agent, signal: new AbortController().signal })
  assert.equal(result.status, 'pending')
  assert.match(result.message, /жди/i)
  assert.equal(asks.length, 1)
  assert.equal(asks[0].questions.length, 3)
  assert.equal(asks[0].questions[0].options[0].label, 'Приватный (Recommended)')
  assert.equal(asks[0].questions[1].options[0].label, 'Шифровать (Recommended)')
  assert.equal(asks[0].signal.aborted, false, 'card is tied to the runtime controller, not the returned tool call')
  assert.equal(followups.length, 0, 'tool returns before the user answers')
  assert.equal(gate.isAwaiting(session), true)
  assert.match(gate.denial({ name: 'write', agent, arguments: {} }), /card is already open/)
  assert.equal(gate.denial({ name: 'grill_me', agent, arguments: {} }), undefined, 'duplicate call reaches the tool and gets pending')
  const duplicate = await tool.execute({ questions: [{ question: 'Ещё?', recommendation: 'Да' }] }, { agent })
  assert.equal(duplicate.status, 'pending')
  assert.equal(asks.length, 1, 'a second card is not opened while one is already waiting')
  gateReply.resolve({
    answers: [
      { id: 'q1', selected: ['Приватный'] },
      { id: 'q2', selected: [], custom: 'Хочу ещё обсудить шифрование' },
      { id: 'q3', selected: [] },
    ],
  })
  await flush()
  assert.equal(followups.length, 1)
  assert.equal(followups[0].role, 'user')
  assert.equal(followups[0].source.kind, 'grill-me-answer')
  assert.match(followups[0].content[0].text, /Выбор: Приватный/)
  assert.match(followups[0].content[0].text, /Свой ответ: Хочу ещё обсудить шифрование/)
  assert.match(followups[0].content[0].text, /Пропущено/)
  assert.match(followups[0].content[0].text, /Не выбирай за пользователя/)
  assert.equal(gate.isAwaiting(session), false)
  assert.equal(gate.denial({ name: 'write', agent, arguments: {} }), undefined, 'answer opens the gate')
  const rendered = tool.output.render({}, result)
  assert.equal(rendered[0].text, result.message)
})

test('grill_me tool handles invalid input, closed cards, subagents and muted sessions', async () => {
  let askCalls = 0
  const ctx = {
    logger: { warn() {} },
    userQuestions: {
      async ask() {
        askCalls++
        const error = new Error('closed')
        error.code = 'ASK_CANCELLED'
        throw error
      },
    },
  }
  const tool = createGrillCardTool(ctx)
  const valid = { questions: [{ question: 'Q?', recommendation: 'Да' }] }
  let result = await tool.execute({ questions: [] }, { agent: { session: { header: {} } } })
  assert.equal(result.status, 'invalid')
  assert.equal(askCalls, 0)
  result = await tool.execute(valid, { agent: { session: { header: { delegationDepth: 1 } } } })
  assert.equal(result.status, 'unavailable')
  assert.equal(askCalls, 0)
  result = await tool.execute(valid, { agent: { session: { header: { origin: 'subagent' } } } })
  assert.equal(result.status, 'unavailable')
  assert.equal(askCalls, 0)
  const session = { id: 'muted', header: {} }
  const modes = new WeakMap([[session, 'off']])
  result = await createGrillCardTool(ctx, modes).execute(valid, { agent: { session } })
  assert.equal(result.status, 'unavailable')
  assert.match(result.message, /grill-me off/)
  assert.equal(askCalls, 0)
  const liveSession = { id: 'closed-card', header: {} }
  const gate = new GrillGate(new WeakMap())
  gate.onUserMessage(liveSession, userEvent('Закрой карточку'))
  result = await createGrillCardTool(ctx, undefined, gate).execute(valid, { agent: { session: liveSession } })
  assert.equal(result.status, 'pending')
  assert.equal(askCalls, 1)
  await flush()
  assert.equal(gate.isAwaiting(liveSession), false, 'a closed card is over')
  assert.equal(gate.denial({ name: 'write', agent: { session: liveSession }, arguments: {} }), undefined, 'a closed card still counts as the interview step')
  assert.equal(isCardAllowed({ session: { header: {} } }), true)
  assert.equal(isCardAllowed({ session: { header: { origin: 'subagent' } } }), false)
})

test('grill card guidance is present in the automatic prompt and both bundled skills', () => {
  assert.match(ACTIVE_INTERVIEW_PROMPT, /`grill_me` card tool/)
  assert.match(ACTIVE_INTERVIEW_PROMPT, /ONE call/)
  assert.match(ACTIVE_INTERVIEW_PROMPT, /custom answer/)
  assert.match(GRILL_ME_SKILL_CONTENT, /Cards first, text fallback/)
  assert.match(GRILL_ME_SKILL_CONTENT, /`grill_me`/)
  assert.match(GRILLING_SKILL_CONTENT, /`ask_user_question`/)
  assert.match(GRILLING_SKILL_CONTENT, /When the frontier is empty, do not invent questions: call `grill_me` with/)
  assert.match(GRILL_ME_SKILL_CONTENT, /frontierEmpty: true/)
})

test('extractGrillAnswers and formatGrillAnswers handle empty/skipped batches deterministically', () => {
  const questions = buildGrillCard({ questions: [{ id: 'a', question: 'A?', recommendation: 'Да' }] })
  assert.deepEqual(extractGrillAnswers(questions, { answers: [] }), [{ id: 'a', title: 'Вопрос 1', selected: [], custom: '' }])
  const message = formatGrillAnswers(questions, { answers: [] })
  assert.match(message, /Пропущено/)
  assert.match(message, /Не повторяй ту же карточку/)
})


test('stop phrase detection catches explicit proceed commands but not similar words inside a task', () => {
  for (const text of ['просто делай', 'хватит вопросов', 'достаточно', 'делай', 'не спрашивай', 'без вопросов', 'just do it', 'wrap up', 'stop asking', 'proceed']) {
    assert.equal(isStopPhrase(text), true, text)
  }
  for (const text of ['сделай плагин', 'давай сделаем так, чтобы диалог открывался', 'исправляй', 'достаточный размер', 'спроси меня']) {
    assert.equal(isStopPhrase(text), false, text)
  }
})

test('GrillGate forces grill_me first, holds tools while a card waits and opens via answer, bypass or ask_user_question', () => {
  const modes = new WeakMap()
  const gate = new GrillGate(modes)
  const session = sessionWith()
  const exec = (name, extra = {}) => ({ name, agent: { session }, arguments: {}, ...extra })
  assert.equal(gate.isPending(session), false)
  gate.onUserMessage(session, userEvent('Сделай большую задачу с несколькими пунктами'))
  assert.equal(gate.isPending(session), true)
  assert.ok(gate.denial(exec('pwsh')).startsWith(GRILL_GATE_DENIAL))
  assert.match(gate.denial(exec('write')), /frontierEmpty/)
  assert.match(gate.denial(exec('apply_patch')), /Blocked call: apply_patch\.$/)
  assert.doesNotMatch(gate.denial(exec('write')), /ctx\.tools/)
  for (const name of ['read', 'glob', 'grep', 'web_search', 'web_fetch', 'skill', 'todo_write', 'todo_read', 'job_output', 'mnemon_recall', 'offer_session_improvement', 'plugin_manager']) {
    assert.match(gate.denial(exec(name)), /Grill-me gate/, name + ' is denied until the interview step')
  }
  for (const name of ['run_code', 'ask_user_question', 'grill_me']) {
    assert.equal(gate.denial(exec(name)), undefined, name + ' stays callable while the gate is closed')
  }
  // A shown card keeps the gate closed until its async outcome arrives.
  const cardAbort = gate.beginCard(session)
  assert.ok(cardAbort instanceof AbortController)
  assert.equal(gate.denial(exec('grill_me')), undefined)
  assert.match(gate.denial(exec('read')), /card is already open/)
  assert.equal(gate.denial(exec('run_code')), undefined, 'PTC transport stays callable while the card waits')
  gate.finishCard(session, cardAbort)
  assert.equal(gate.denial(exec('write')), undefined)
  // A service follow-up (retrospective, backup report, policy update) is not a new interview:
  // it cancels the old awaited card and must not be trapped behind it.
  gate.onUserMessage(session, userEvent('Запрос с карточкой'))
  const serviceCard = gate.beginCard(session)
  assert.equal(gate.isAwaiting(session), true)
  gate.onUserMessage(session, userEvent('Проведи ретроспективу', 'session-improvement'))
  assert.equal(serviceCard.signal.aborted, true)
  assert.equal(gate.isAwaiting(session), false)
  assert.equal(gate.isPending(session), false)
  assert.equal(gate.denial(exec('read')), undefined)
  // Non-user events (time context, follow-up answers, approvals) never open or reset the gate.
  gate.onUserMessage(session, userEvent('Новый запрос'))
  gate.onUserMessage(session, userEvent('time', 'time-context'))
  gate.onUserMessage(session, userEvent('follow-up answer', 'grill-me-answer'))
  gate.onUserMessage(session, userEvent('feedback', 'user-approval'))
  assert.equal(gate.isPending(session), true)
  // A new direct message aborts a card left open by the previous one.
  const staleCard = gate.beginCard(session)
  gate.onUserMessage(session, userEvent('Новый запрос вместо ответа на карточку'))
  assert.equal(staleCard.signal.aborted, true)
  assert.equal(gate.isAwaiting(session), false)
  assert.equal(gate.isPending(session), true)
  gate.satisfy(session)
  assert.equal(gate.isPending(session), false)
  assert.equal(gate.denial(exec('read')), undefined)
  // The next real user message closes the gate again for the new turn.
  gate.onUserMessage(session, userEvent('Теперь переделай интерфейс'))
  assert.equal(gate.isPending(session), true)
  // An explicit stop phrase bypasses the gate for that message.
  gate.onUserMessage(session, userEvent('хватит вопросов, просто делай'))
  assert.equal(gate.isPending(session), false)
  assert.equal(gate.denial(exec('write')), undefined)
  // A successful ask_user_question fallback opens the gate; a failed one does not.
  gate.onUserMessage(session, userEvent('Ещё один запрос'))
  gate.onToolResult({ name: 'ask_user_question', agent: { session } }, { isError: true })
  assert.equal(gate.isPending(session), true)
  gate.onToolResult({ name: 'ask_user_question', agent: { session } }, { isError: false })
  assert.equal(gate.isPending(session), false)
  // /grill-me off mutes the gate for this session only.
  modes.set(session, 'off')
  gate.onUserMessage(session, userEvent('Новый запрос при mute'))
  assert.equal(gate.isPending(session), false)
  assert.equal(gate.denial(exec('pwsh')), undefined)
  modes.set(session, 'on')
  gate.onUserMessage(session, userEvent('Новый запрос после включения'))
  assert.equal(gate.isPending(session), true)
})

test('GrillGate ignores subagents and side sessions', () => {
  for (const header of [{ delegationDepth: 1 }, { origin: 'subagent' }, { delegationDepth: 2, origin: 'subagent' }]) {
    const session = sessionWith(header)
    const gate = new GrillGate(new WeakMap())
    assert.equal(isOrdinaryTopLevel(session), false)
    gate.onUserMessage(session, userEvent('Задача субагента'))
    assert.equal(gate.isPending(session), false)
    assert.equal(gate.denial({ name: 'pwsh', agent: { session }, arguments: {} }), undefined)
  }
  assert.equal(isOrdinaryTopLevel(sessionWith({})), true)
  assert.equal(isOrdinaryTopLevel({ header: { delegationDepth: 0 } }), true)
})

test('applied guard forces grill_me first, holds tools while the card waits and reopens via follow-up, frontierEmpty, ask_user_question and mute', async () => {
  const { tools, guards, listeners, asks, scope, commands } = mount()
  const session = sessionWith()
  const guard = guards[0]
  const emitUser = (text) => listeners.get('session/event')[0].fn(session, userEvent(text))
  const followups = []
  const agent = { session, followup(message) { followups.push(message) } }
  const call = (name, args = {}) => guard({ name, agent, arguments: args })
  const tool = tools[0]

  emitUser('Сделай новую функцию')
  assert.match(call('write'), /Grill-me gate/)
  assert.match(call('read'), /Grill-me gate/, 'even read-only inspection waits for the interview step')
  assert.equal(call('run_code'), undefined, 'the PTC transport stays callable')
  assert.equal(call('grill_me'), undefined)

  // A card returns pending and keeps the gate closed until the user actually answers.
  const originalAsk = scope.userQuestions.ask
  const reply = deferred()
  let request = null
  scope.userQuestions.ask = (req) => { request = req; return reply.promise }
  let res = await tool.execute({ questions: [{ id: 'q1', question: 'Какую кнопку?', recommendation: 'Синию' }] }, { agent })
  assert.equal(res.status, 'pending')
  assert.equal(request.questions[0].id, 'q1')
  assert.equal(request.signal.aborted, false)
  assert.match(call('write'), /card is already open/)
  assert.match(call('read'), /card is already open/)
  assert.equal(call('run_code'), undefined, 'the PTC transport stays callable while the card waits')
  assert.equal(call('grill_me'), undefined, 'a duplicate card call reaches the tool and gets pending without a new ask')
  res = await tool.execute({ questions: [{ question: 'Ещё?', recommendation: 'Да' }] }, { agent })
  assert.equal(res.status, 'pending')
  reply.resolve({ answers: [{ id: 'q1', selected: ['Синию'] }] })
  await flush()
  await flush()
  assert.equal(followups.length, 1)
  assert.equal(followups[0].source.kind, 'grill-me-answer')
  assert.match(followups[0].content[0].text, /Синию/)
  assert.equal(call('write'), undefined)
  assert.equal(call('read'), undefined)

  // frontierEmpty opens the turn immediately without showing a card.
  emitUser('Просто переименуй кнопку')
  assert.match(call('read'), /Grill-me gate/)
  res = await tool.execute({ frontierEmpty: true, understanding: 'Переименовать кнопку' }, { agent })
  assert.equal(res.status, 'proceed')
  assert.match(res.message, /Переименовать кнопку/)
  assert.equal(call('write'), undefined)
  assert.equal(call('read'), undefined)

  // A closed/cancelled card is still an interview outcome and opens the gate.
  emitUser('Третий запрос')
  scope.userQuestions.ask = async () => {
    const error = new Error('closed')
    error.code = 'ASK_CANCELLED'
    throw error
  }
  res = await tool.execute({ questions: [{ question: 'Точно?', recommendation: 'Да' }] }, { agent })
  assert.equal(res.status, 'pending')
  await flush()
  assert.equal(call('write'), undefined)
  scope.userQuestions.ask = originalAsk

  // Invalid arguments do not satisfy the gate.
  emitUser('Четвёртый запрос')
  res = await tool.execute({ questions: [] }, { agent })
  assert.equal(res.status, 'invalid')
  assert.match(call('write'), /Grill-me gate/)

  // Successful ask_user_question opens via the tools/result listener; a failed one does not.
  listeners.get('tools/result')[0].fn({ name: 'ask_user_question', agent }, { isError: false })
  assert.equal(call('write'), undefined)
  emitUser('Пятый запрос')
  listeners.get('tools/result')[0].fn({ name: 'ask_user_question', agent }, { isError: true })
  assert.match(call('write'), /Grill-me gate/)

  // A new direct message cancels a card left open by the previous one and closes the gate again.
  const stale = deferred()
  scope.userQuestions.ask = (req) => { request = req; return stale.promise }
  emitUser('Запрос с карточкой')
  res = await tool.execute({ questions: [{ question: 'Как?', recommendation: 'Так' }] }, { agent })
  assert.equal(res.status, 'pending')
  const pendingSignal = request.signal
  emitUser('Передумал, новый запрос')
  await flush()
  assert.equal(pendingSignal.aborted, true)
  assert.equal(followups.length, 1, 'a stale card answer/cancel does not trigger a follow-up')
  assert.match(call('write'), /Grill-me gate/)

  // A service follow-up cancels an old awaited card and runs ungated (regression: session 47, turn 5).
  scope.userQuestions.ask = (req) => {
    request = req
    return new Promise((_resolve, reject) => {
      req.signal.addEventListener('abort', () => {
        const error = new Error('aborted')
        error.code = 'ASK_ABORTED'
        reject(error)
      }, { once: true })
    })
  }
  emitUser('Запрос перед служебным follow-up')
  res = await tool.execute({ questions: [{ question: 'Ждать?', recommendation: 'Да' }] }, { agent })
  assert.equal(res.status, 'pending')
  assert.equal(call('run_code'), undefined, 'transport remains callable while a card waits')
  listeners.get('session/event')[0].fn(session, userEvent('Проведи ретроспективу', 'session-improvement'))
  await flush()
  assert.equal(request.signal.aborted, true, 'service follow-up cancels the stale interview card')
  assert.equal(call('write'), undefined, 'service follow-up is not gated by the stale card')
  assert.equal(call('read'), undefined)
  scope.userQuestions.ask = originalAsk

  // /grill-me off disables the gate for this session through the command handler.
  commands[0].handler({ agent, rawInput: 'off' })
  emitUser('Запрос при выключенном grill-me')
  assert.equal(call('write'), undefined)
})

test('guard is safe without a session or with an unknown tool name', () => {
  const gate = new GrillGate(new WeakMap())
  assert.equal(gate.denial(undefined), undefined)
  assert.equal(gate.denial({ name: 'write', agent: {}, arguments: {} }), undefined)
  assert.equal(isGateExempt({ name: '' }), false)
  assert.equal(isGateExempt(null), false)
  assert.equal(isGateExempt({ name: 'run_code' }), true)
  assert.equal(isGateExempt({ name: 'read' }), false)
  assert.equal(isGateExempt({ name: 'plugin_manager', arguments: { action: 'list_bundles' } }), false)
  assert.equal(READ_ONLY_TOOLS.has('grill_me'), true, 'grill_me is exempt because it is the interview tool itself')
  assert.equal(READ_ONLY_PLUGIN_ACTIONS.has('list_plugins'), true)
})
