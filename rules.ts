// Bash rules: which commands an agent runs at once, which wait for a person, and which it may not run.
// Pure, no Pi Roam import: the worker's gate decides with it, the page checks a text with it, the tests call it.
//
// A rules text is one rule per line: `allow <pattern>`, `ask <pattern>`, `deny <pattern>`, `otherwise allow|ask|deny`
// (the verdict for a command no pattern matches; `ask` without the line), blank lines and `#` comments. A pattern
// matches a whole simple command, words compared with whitespace collapsed: `*` matches any text, and a pattern
// ending in ` *` also matches the command without arguments (`git diff *` matches `git diff` and `git diff a.txt`).
//
// A command line is split into its simple commands at `;`, `&`, `&&`, `|`, `||` and line breaks, each checked on its
// own: the strictest verdict wins (deny over ask over allow), and in each command deny patterns win over ask
// patterns, which win over allow patterns (`allow git *` with `ask git push *` asks for a push). The split ignores
// quotes, so a quoted separator splits too: that can only make a verdict stricter. A command the split can't see
// into (`$(…)`, backticks, `<(…)`, `>(…)`) is asked at least by default. Leading `NAME=value` assignments and grouping
// (`(`, `{`, `!`) are skipped before matching.
//
// Rules are a convenience, not a sandbox: `allow find *` also allows `find . -exec rm {} +`, and `allow echo *` a
// redirection into any file. Allow narrow patterns.

import { OUTPUT, summary, walkCommands, type Simple } from "./substitutions.ts";

/** A rule's verdict; also what an unmatched command gets (`otherwise`). */
export type Verdict = "allow" | "ask" | "deny";

/** One parsed rule: its verdict, its pattern as written, and its matcher. */
export type Rule = { readonly verdict: Verdict; readonly pattern: string; readonly matches: RegExp };

/** A parsed rules text: its rules in order, the verdict for an unmatched command, and the lines it couldn't read. */
export type Rules = {
	readonly rules: readonly Rule[];
	readonly otherwise: Verdict;
	readonly substitutions: "ask" | "check" | "deny";
	readonly problems: readonly { readonly line: number; readonly text: string }[];
};

/** What `decide` answers: the verdict, and the rule that gave it (none: `otherwise`, or a command it can't see into). */
export type Decision = { readonly verdict: Verdict; readonly because: string };

/** The rules a new rules thing starts with: read-only commands allowed, the rest asked. */
export const DEFAULT_RULES = `# One rule per line: allow, ask or deny a pattern; * matches anything.
# The strictest rule that matches wins: deny, then ask, then allow.
allow ls *
allow cat *
allow pwd
allow git status *
allow git diff *
allow git log *
allow rg *
ask git push *
deny rm -rf /*
otherwise ask
`;

const VERDICTS: readonly Verdict[] = ["allow", "ask", "deny"];

/** Parses a rules text; a line it can't read is listed in `problems` and otherwise skipped. */
export function parseRules(text: string): Rules {
	const rules: Rule[] = [];
	const problems: { line: number; text: string }[] = [];
	let substitutions: Rules["substitutions"] = "ask";
	let otherwise: Verdict = "ask";
	text.split("\n").forEach((raw, index) => {
		const line = raw.trim();
		if (line === "" || line.startsWith("#")) return;
		const [word = "", ...rest] = line.split(/\s+/);
		const pattern = rest.join(" ");
		const verdict = VERDICTS.find((each) => each === pattern);
		if (word === "otherwise" && verdict !== undefined) otherwise = verdict;
		else if (word === "substitutions" && (pattern === "ask" || pattern === "check" || pattern === "deny")) substitutions = pattern;
		else if (isVerdict(word) && pattern !== "") rules.push({ verdict: word, pattern, matches: matcher(pattern) });
		else problems.push({ line: index + 1, text: raw });
	});
	return { rules, otherwise, substitutions, problems };
}

/** The verdict for `command` under every one of `rules` (a parsed text per rules thing): the strictest. */
export function decide(rules: readonly Rules[], command: string): Decision {
	const [first, ...rest] = rules.map((each) => decideOne(each, command));
	if (first === undefined) return { verdict: "allow", because: "no rules" };
	return rest.reduce((strictest, each) => (rank(each.verdict) > rank(strictest.verdict) ? each : strictest), first);
}

/** The verdict of one rules text for a whole command line: its strictest simple command's. */
function decideOne(rules: Rules, command: string): Decision {
	const opaque = /\$\(|`|<\(|>\(/.test(command);
	if (opaque && rules.substitutions === "deny") return { verdict: "deny", because: "substitutions deny" };
	if (rules.substitutions === "check" && (opaque || /[<>]/.test(command))) return checkSubstitutions(rules, command);
	let strictest: Decision | undefined = opaque
		? { verdict: rules.otherwise === "deny" ? "deny" : "ask", because: "substitutions ask: command or process substitution" }
		: undefined;
	const parts = simpleCommands(command);
	for (const simple of parts) {
		const decision = decideSimple(rules, simple);
		if (strictest === undefined || rank(decision.verdict) > rank(strictest.verdict)) {
			strictest = parts.length > 1 ? { ...decision, because: `${decision.because} — ${simple}` } : decision;
		}
	}
	return strictest ?? { verdict: rules.otherwise, because: "otherwise" };
}

function checkSubstitutions(rules: Rules, command: string): Decision {
	let result: Decision = { verdict: "allow", because: "substitutions check" };
	function record(decision: Decision, source: string) {
		if (rank(decision.verdict) > rank(result.verdict)) {
			result = { verdict: decision.verdict, because: `${decision.because} — ${source}` };
		}
	}
	let failure = "Unsupported or incomplete syntax";
	let trigger = command;
	const complete = walkCommands(command, (simple) => {
		record(checkOperation(rules, simple), simple.source);
	}, (reason, source) => {
		failure = reason;
		trigger = source;
	});
	if (!complete) {
		// Preserve explicit refusals even when the input is outside the supported grammar.
		for (const part of simpleCommands(command)) {
			const decision = decideSimple(rules, part);
			if (decision.verdict === "deny") record(decision, part);
		}
		record({ verdict: rules.otherwise === "deny" ? "deny" : "ask", because: failure }, summary(trigger, 96));
	}
	return result;
}

function checkOperation(rules: Rules, simple: Simple): Decision {
	let result: Decision = { verdict: "allow", because: "substitutions check" };
	// Check explicit restrictions on the original spelling too, before quote removal.
	const raw = simple.source.replace(/\s+/g, " ");
	const base = simple.words.slice(simple.assignments).join(" ").replace(/\s+/g, " ");
	const spellings = [raw, base];
	for (const redirect of simple.redirects) {
		// Check each destination even if a later redirect replaces it.
		for (const spelling of new Set([redirect, redirect.replace(/^1>/, ">")])) {
			spellings.push(`${base} ${spelling}`, `${base} ${spelling.replace(/^([0-2]?[<>]+)/, "$1 ")}`);
		}
	}
	for (const rule of rules.rules) {
		if (rule.verdict !== "allow" && spellings.some((value) => rule.matches.test(value))) {
			if (rank(rule.verdict) > rank(result.verdict)) result = { verdict: rule.verdict, because: `${rule.verdict} ${rule.pattern}` };
		}
	}
	const normalized = checkSimple(rules, simple);
	return rank(normalized.verdict) > rank(result.verdict) ? normalized : result;
}

/** Snapshot only the positions that asked. Never send rules or guess at a split that doesn't line up. */
export function reviewSteps(rules: readonly Rules[], command: string): string {
	const parts: Simple[] = [];
	if (!walkCommands(command, (part) => parts.push(part))) return "";
	const marks = parts.map(() => ".");
	for (const policy of rules) {
		if (policy.substitutions === "check" && /\$\(|`|[<>]/.test(command)) {
			parts.forEach((part, i) => {
				if (checkOperation(policy, part).verdict === "ask") marks[i] = "!";
			});
		} else {
			const split = simpleCommands(command);
			if (split.length !== parts.length || parts.some((part, i) => {
				const one = simpleCommands(part.source);
				return one.length !== 1 || one[0] !== split[i];
			})) continue;
			split.forEach((part, i) => {
				if (decideSimple(policy, part).verdict === "ask") marks[i] = "!";
			});
		}
	}
	return marks.includes("!") ? marks.join("") : "";
}

const INDIRECT = new Set([
	"if", "then", "else", "elif", "fi", "while", "until", "do", "done", "for", "select", "case", "esac", "in",
	"function", "coproc", "time", "!", "[[", "eval", "source", ".", "exec", "command", "builtin", "env", "bash", "sh",
	"zsh", "dash", "xargs",
]);

function checkSimple(rules: Rules, { words, assignments, redirects, body }: Simple): Decision {
	const args = words.slice(assignments);
	const name = args[0];
	const command = [...(name === undefined ? words : args), ...redirects].join(" ").replace(/\s+/g, " ");
	const decision = decideSimple(rules, command);
	if (decision.verdict === "deny") return decision;
	const review = (because: string): Decision => ({ verdict: "ask", because });
	if (name === undefined) {
		// A plain assignment introduces no executable beyond its already checked substitutions.
		if (decision.because === "otherwise ask" && command.includes(OUTPUT)) return { verdict: "allow", because: "assignment" };
		return decision;
	}
	if (!name || name.includes(OUTPUT) || /[?*\[]/.test(name)) return review("Dynamic command name");
	if (body !== undefined && name !== "cat" && name !== "/bin/cat" && name !== "/usr/bin/cat") {
		return review("Heredoc input to a program other than cat");
	}
	if (INDIRECT.has(name.split("/").at(-1) ?? name)) return review("Shell control flow or indirect execution");
	if (decision.verdict === "allow" && command.includes(OUTPUT)) {
		// An unknown argument could complete a stricter pattern (git $(verb), rm $(flags), ...).
		const prefix = command.slice(0, command.indexOf(OUTPUT));
		for (const rule of rules.rules) {
			if (rule.verdict === "allow") continue;
			const fixed = rule.pattern.split("*", 1)[0] ?? "";
			if (fixed.startsWith(prefix) || prefix.startsWith(fixed) || prefix.trimEnd() === fixed.trimEnd()) {
				return review(`Dynamic argument may match ${rule.verdict} ${rule.pattern}`);
			}
		}
	}
	return decision;
}

/** One simple command's verdict: deny patterns first, then ask, then allow, then `otherwise`. */
function decideSimple(rules: Rules, command: string): Decision {
	for (const verdict of ["deny", "ask", "allow"] as const) {
		const rule = rules.rules.find((each) => each.verdict === verdict && each.matches.test(command));
		if (rule !== undefined) return { verdict, because: `${rule.verdict} ${rule.pattern}` };
	}
	return { verdict: rules.otherwise, because: `otherwise ${rules.otherwise}` };
}

/** A command line's simple commands, whitespace collapsed, assignments and grouping in front skipped. */
export function simpleCommands(command: string): string[] {
	return command
		.split(/&&|\|\||[;&|\n]/)
		.map((part) =>
			part
				.replace(/^[\s({!]+/, "")
				.replace(/[\s)}]+$/, "")
				.replace(/^(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)+/, "")
				.replace(/\s+/g, " "),
		)
		.filter((part) => part !== "");
}

/** A pattern's matcher over a whole simple command. */
function matcher(pattern: string): RegExp {
	const words = pattern.replace(/\s+/g, " ");
	const open = words.endsWith(" *");
	const body = (open ? words.slice(0, -2) : words)
		.split("*")
		.map((piece) => piece.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
		.join(".*");
	return new RegExp(`^${body}${open ? "(?: .*)?" : ""}$`, "s");
}

function isVerdict(word: string): word is Verdict {
	return VERDICTS.some((each) => each === word);
}

function rank(verdict: Verdict): number {
	return VERDICTS.indexOf(verdict);
}
