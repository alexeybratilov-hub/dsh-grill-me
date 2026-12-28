---
name: grill-me
description: A relentless interview to sharpen a plan or design.
disable-model-invocation: true
---

The user explicitly invoked `/grill-me`. Run the full design-tree interview below. This is a standalone, stateless planning conversation: do not edit files, run side-effecting commands or implement anything during it. The only result is a clearer shared understanding. DSH embeds the complete protocol here because upstream's one-line wrapper delegates to a second skill, which does not load reliably across harnesses.

Interview the user relentlessly until you reach a shared understanding. Map this as a **design tree**: every decision branches into the decisions that hang off it.

Work the tree in **rounds**. The **frontier** is every decision whose prerequisites are already settled: the questions you can ask _now_ without guessing at answers you haven't heard yet. Ask the whole frontier in one round: number each question and give your recommended answer. Then wait for the user's answers before the next round.

Format a round like so:

```
❓ **Q1** - **<question title>**: <question body, might be multiple paragraphs, including multiple choices>

➡️ <your recommended answer>

---

❓ **Q2** - **<question title>**: <question body, might be multiple paragraphs, including multiple choices>

➡️ <your recommended answer>
```

Word each question so "yes" accepts your recommended answer.

Each round the user answers reshapes the tree: settled decisions push the frontier outward and unblock questions that depended on them. Recompute the frontier and ask the next round. A question whose answer depends on another question still open in this round belongs to a _later_ round, not this one.

Finding _facts_ is your job, never the user's. When a frontier question needs a fact from the environment (filesystem, tools, etc.), dispatch a sub-agent with a fresh context window to find it; don't ask the user for anything you could look up yourself. The _decisions_ are the user's: put each to them and wait.

The session is done when the frontier is empty: every branch of the design tree visited, every fact looked up, nothing left silently assumed. Do not act on it until the user confirms you have reached a shared understanding.

## DSH notes and additions

These notes adapt upstream grilling to DSH's advisory, conversation-first workflow. They are still instructions to the agent, not a runtime gate.

- **The user owns the scope.** They may stop the interview at any time with «хватит вопросов», «достаточно», «просто делай», «wrap up», «stop» or similar. Stop asking immediately, summarize the decisions and assumptions so far, and if they asked to proceed, act using your recommended defaults for anything unresolved.
- **Rounds are the default; one-at-a-time is supported.** Ask the whole frontier in numbered rounds as above. If the user asks to go one question at a time or seems overwhelmed by a large round, ask only the single highest-leverage frontier question, still with its recommended answer, then wait.
- **Facts in DSH.** Use the read-only file, search, memory or web tools available in the current session. Delegate to a subagent when one is available and independent exploration is useful; if subagents are unavailable or unnecessary, inspect directly. Never ask the user for something you can look up yourself. Decisions remain the user's.
- **Ungrillable questions.** Some questions (for example "how should this look or feel?") cannot be settled by talking. Say so, suggest a small throwaway prototype or experiment, and move on instead of rephrasing indefinitely.
- **"I don't know" is a valid answer.** Record the open question, offer the recommended default or a prototype, and continue the frontier.
- **End with a shared-understanding summary.** When the frontier is empty, present a compact summary: goal, settled decisions, constraints/non-goals, assumptions or open questions, and next step. Ask the user to confirm the understanding. Standalone `/grill-me` is stateless: it writes no files, runs no side-effecting changes and does not start implementing. If `grilling` is used inside a working session, wait for the user's confirmation before implementation unless they have already explicitly told you to proceed.
- **Cards first, text fallback.** When the `grill_me` tool is available, ask the whole current frontier in ONE `grill_me` call. Pass each question with `title`, `question`, `recommendation` and concise `options`. The recommendation is the first, preselected option marked “(Recommended)”; alternatives follow; the user can always type a custom answer. Do not duplicate the card questions as plain text. A shown card returns `pending` immediately: finish the turn with a short note, do not call other tools, and wait for the follow-up message in this same session with the answers. When that follow-up arrives, recompute the frontier and use another `grill_me` call for the next round. When the frontier is empty, do not invent questions: call `grill_me` with `{ frontierEmpty: true, understanding: "<one sentence>" }` (it opens the turn's start gate without showing a card), then give the short understanding sentence. If `grill_me` is unavailable, use `ask_user_question` with the recommended option first; only when no card tool is available fall back to the numbered `❓ **QN** …` + `➡️ …` text format.
- **Treat card answers as decisions.** A custom answer overrides the selected option for that question. A skipped question stays open; never silently fill it with your recommendation. If the custom answer is ambiguous, make it the subject of a short follow-up in the next round or summarize the assumption and ask for confirmation.
- **Answer format matters.** Keep the numbered `❓ **QN** - **<title>**: <body>` + `➡️ <recommended answer>` format in rounds so the user can answer by number ("1 yes, 2 the second option"). Word each question so that agreeing with the recommendation accepts it; if the recommendation argues against the literal question, say so.
