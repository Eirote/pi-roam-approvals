# Bash approvals

A Pi Roam plugin that puts a person between the agent and its bash commands. You write rules; a command the rules
allow runs at once, one they deny is refused, and one they ask about waits until a person in the session says yes or
no, on the request's card under the call in the conversation or in their Inbox. The agent's call stays parked meanwhile, also across a restart of the server or the session.

It is an example of a pattern more than a product: a Durable `beforeTool` gate that parks a tool call, a request
raised from the call it parks, and Things waking the call when a person answers.

## Rules

Make a **Bash rules** thing in a place's Settings (Admins of the place may). It applies to every session at and below
that place. Its text, one rule per line:

```text
# The strictest rule that matches wins: deny, then ask, then allow.
allow ls *
allow git status *
allow git diff *
allow npm test *
ask git push *
deny rm -rf *
otherwise ask
```

- `allow`, `ask` or `deny`, then a pattern. `*` matches any text; a pattern ending in ` *` also matches the command
  without arguments (`git diff *` matches `git diff`).
- A pattern matches a whole simple command. A command line is split at `;`, `&`, `&&`, `|`, `||` and line breaks, and
  every part must pass: `ls && rm -rf x` is denied by `deny rm -rf *`.
- In one command, deny beats ask beats allow, whatever the order of the lines: `allow git *` with `ask git push *`
  asks for a push.
- `otherwise` says what an unmatched command gets (`ask` without the line).
- `substitutions ask` (default) requires at least review when substitution syntax is detected.
  `substitutions deny` blocks it. Both use a conservative text scan, even inside quotes.
- Several rules things (one at Global, one in a project): each must allow a command; the strictest verdict wins.

### Checking substitutions individually

Add `substitutions check` on its own line in each applicable Bash rules text to opt in. For example:

```text
substitutions check
allow cat *
allow echo *
ask git push *
deny gh auth token *
otherwise ask
```

`P=$(cat file)` runs without prompting. `echo "$(git push)"` asks once and identifies the nested command and
rule. `P=$(gh auth token)` is denied. Output is never executed to decide a verdict. The parser checks nested
`$(…)`, simple backticks and process substitutions (`<(…)`, `>(…)`) inside-out, as well as the surrounding
commands. It removes quotes for matching and represents dynamic values as unknown. A plain assignment with
substitution need not match an allow rule under `otherwise ask`; explicit restrictions still apply.

This is a bounded subset of Bash, not a full interpreter. Dynamic command names, arguments that might match a
stricter rule, indirect execution through common shell wrappers, unsupported syntax (including arithmetic),
malformed input and nesting beyond 32 levels require review or are denied. In check mode, lines containing
`<` or `>` also use the parser, even without a substitution.

### File edits and approval previews

`substitutions check` recognizes common trailing redirections (`>file`, `>>file`, `<file`, `2>/dev/null`,
`2>&1`). The command and static destinations are matched against rule text, not resolved filesystem paths.
Dynamic destinations and unsupported combinations require review. Prefer dedicated editing tools for large edits.

A top-level `cat >plugin.json <<'EOF'` followed by text and a line containing only `EOF` treats the body as
literal data. Double-quoted delimiters behave the same way. With `<<EOF`, nested commands in the body are
checked even inside quote characters. Parsing resumes after the terminator. Only one simple heredoc per
header is supported. Input to interpreters or programs other than `cat` still needs review or is denied.

Approval cards open **Operations** by default. Amber **Review** marks identify steps that requested approval
under the policy at request time, when they can be mapped to the parsed commands. Other badges describe likely
effects (writes, network, running code, privileges or destructive actions). These are visual hints, not policy
verdicts; an unmarked step is not guaranteed safe. Small heredocs on marked steps open automatically.
**Full command** shows the exact text and opens automatically if parsing fails. Approving once authorizes the
entire command, including unmarked steps.

Rules are a convenience, not a sandbox: `allow find *` also allows `find . -exec rm {} +`, and `allow echo *` a
redirection into any file. Keep allow patterns narrow.

## How it works

```text
agent calls bash ──▶ worker: beforeTool gate (worker.ts)
                       │ rules say allow ─▶ runs
                       │ rules say deny  ─▶ blocked, with the rule
                       │ rules say ask:
                       │   answered already (RequestSettled in the call's task)? ─▶ run or block
                       │   else raise BashApproval from this call (raiseAsAgents + withRequestInvocation):
                       │     its card shows under the call, and in the Inbox
                       │   park the call on RequestSettled.key(request)
                       ▼
                 a person answers on the card or in the Inbox
                       │
                 Things (notice: false) wakes the task that raised it: RequestSettled { status, result }
                       ▼
                 the gate runs again: run or block
```

- **One request per call.** The gate keeps the request and the command in the call's task (a memo): every wake (the
  answer, an install, a reopened harness) reads the settlement or raises the same request again. An approval is for
  the command a person read: a changed command is refused, one too long to show whole is never asked about.
- **Nothing to keep on the server.** Things delivers the settlement to the parked call itself, once the session's
  worker is back after a restart; the plugin has no table, job or worker door of its own.
- **Rules changed while a call waits:** it's decided by the new rules, and its question is withdrawn.
- **Who answers:** people at Participant or above in the session; the first answer settles it.

This is the same plugin as Pi Roam's recipe `docs/recipes/rc-approvals` ("I want a person to approve an agent's tool
call"); it needs a Pi Roam with `RequestSettled` (see "Develop").

## Files

| File | What |
| --- | --- |
| `rules.ts` | parsing a rules text and the verdict for a command line (pure) |
| `contract.ts` | the rules kind and the approval request (`notice: false`) |
| `worker.ts` | the gate (a harness part of the rules kind) |
| `server.ts` | the rules' value and the request type |
| `rules-settings.tsx`, `web.tsx` | the rules' Settings part, the request's form on its card and in the Inbox |
| `test/rules.test.ts` | the rules |
| `test/e2e.test.ts` | the gate on a real server with real session workers and a scripted model |

## Develop

Pi Roam isn't on npm yet, so `package.json` points `@earendil-works/pi-roam` and its packages at a local release's
tarballs (`file:` paths on the machine this was written on). To build and test it elsewhere, make a local release
from a Pi Roam checkout that has `RequestSettled` (Pi Roam's `docs/writing-plugins.md` §10), point those paths at
its `tarballs/`, then:

```sh
npm install --ignore-scripts
npm run check
npm test        # the rules, and the gate end to end on a real server with a scripted model
```
