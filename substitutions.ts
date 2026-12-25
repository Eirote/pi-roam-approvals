// A deliberately small recursive-descent Bash grammar. Never expand or execute a word.
// A placeholder represents unknown output, not the source text of a nested command.
export const OUTPUT = "\0";
export type Simple = { words: string[]; assignments: number; source: string; redirects: string[]; body?: string };
type Heredoc = { delimiter: string; literal: boolean };

export function summary(value: string, limit = 150): string {
	const line = value.replace(/\s+/g, " ").trim();
	return line.length > limit ? `${line.slice(0, limit - 1)}…` : line;
}

/** Visit complete commands inside-out. False means the caller must require review. */
export function walkCommands(text: string, visit: (command: Simple) => void, issue?: (reason: string, source: string) => void): boolean {
	if (text.length > 20000 || text.includes(OUTPUT)) return false;
	let i = 0;
	let current = 0;
	let problem = "Unsupported or incomplete syntax";
	// Only consume a body at a top-level newline. A quoted delimiter disables all expansion.
	function bodyOf(doc: Heredoc): string | undefined {
		problem = "Missing or ambiguous heredoc terminator";
		if (text[i] !== "\n") return undefined;
		const start = ++i;
		let stop = start;
		while (true) {
			const newline = text.indexOf("\n", stop);
			const line = text.slice(stop, newline < 0 ? text.length : newline);
			if (line === doc.delimiter) break;
			if (newline < 0 || (!doc.literal && line.endsWith("\\"))) return undefined;
			stop = newline + 1;
		}
		if (!doc.literal) {
			problem = "Unsupported heredoc expansion";
			// Quotes in an expanding body are data, not shell quoting. Never let a
			// nested command cross the terminator into subsequent shell commands.
			while (i < stop) {
				if (text[i] === "\\") {
					i += 2;
				} else if (text.startsWith("$(", i) || text[i] === "`") {
					const tick = text[i] === "`";
					if (text.startsWith("$((", i)) return undefined;
					i += tick ? 1 : 2;
					const header = current;
					if (!list(tick ? "`" : ")", 1) || i > stop) return undefined;
					current = header;
				} else if (text[i] === "$") {
					const variable = /^\$[A-Za-z_][A-Za-z0-9_]*/.exec(text.slice(i))?.[0];
					if (!variable) return undefined;
					i += variable.length;
				} else i++;
			}
		}
		i = stop + doc.delimiter.length;
		return text.slice(start, stop);
	}
	function list(end: string, depth: number): boolean {
		if (depth > 32) return false;
		let required = true;
		while (true) {
			while (/[ \t\n]/.test(text[i] ?? "")) i++;
			if ((text[i] ?? "") === end) {
				if (end) i++;
				return !required;
			}
			const start = i;
			current = start;
			problem = "Unsupported or incomplete syntax";
			const redirects: string[] = [];
			let doc: Heredoc | undefined;
			const words: string[] = [];
			let assignments = 0;
			while (i < text.length && text[i] !== end && !/[;|&\n]/.test(text[i] ?? "")) {
				current = start;
				const op = /^(?:[0-2]?>&[0-2]|[0-2]?>>?|<<|<)(?!\()/.exec(text.slice(i))?.[0];
				if (op) {
					problem = "Unsupported redirection";
					if (!words.length || end === "`") return false;
					i += op.length;
					if (op.includes("&")) {
						redirects.push(op);
					} else {
						while (text[i] === " " || text[i] === "\t") i++;
						if (op === "<<") {
							problem = "Unsupported heredoc header";
							const match = /^(['"]?)([A-Za-z_][A-Za-z0-9_]*)\1/.exec(text.slice(i));
							if (doc || depth || !match?.[2]) return false;
							doc = { delimiter: match[2], literal: !!match[1] };
							redirects.push(op + match[0]);
							i += match[0].length;
						} else {
							problem = "Dynamic or unsupported redirection target";
							const target = /^(['"]?)([A-Za-z0-9_./+-]+)\1/.exec(text.slice(i));
							if (!target?.[2]) return false;
							redirects.push(op + target[2]);
							i += target[0].length;
						}
					}
					if (i < text.length && text[i] !== end && !/[ \t\n;&|<>]/.test(text.charAt(i))) return false;
					while (text[i] === " " || text[i] === "\t") i++;
					continue;
				}
				if (redirects.length) return false;
				if (assignments === words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(text.slice(i))) assignments++;
				const word = readWord(end, depth);
				if (word === undefined) return false;
				words.push(word);
				while (text[i] === " " || text[i] === "\t") i++;
			}
			if (words.length <= assignments && redirects.length) return false;
			if (!words.length) return false;
			current = start;
			const simple: Simple = { words, assignments, redirects, source: text.slice(start, i).trim() };
			if (doc) {
				const body = bodyOf(doc);
				if (body === undefined) return false;
				simple.body = body;
			}
			visit(simple);
			required = false;
			if (i === text.length || text[i] === end) continue;
			const op = text[i++];
			if (op === "|" || (op === "&" && text[i] === "&")) {
				required = true;
				if (text[i] === op || (op === "|" && text[i] === "&")) i++;
			}
		}
	}
	function readWord(end: string, depth: number): string | undefined {
		const start = i;
		let word = "";
		let quote = "";
		while (i < text.length) {
			const c = text.charAt(i);
			const next = text.charAt(i + 1);
			if (!quote && (c === end || /[ \t\n;&|]/.test(c))) break;
			if (!quote && /[<>]/.test(c) && next !== "(") break;
			if (end === "`" && /[\\'"$]/.test(c)) return undefined;
			if (c === quote) {
				quote = "";
				i++;
			} else if (quote === "'") {
				word += c;
				i++;
			} else if (!quote && (c === "'" || c === '"')) {
				quote = c;
				i++;
			} else if (c === "\\") {
				if (!next || next === "\n" || end === "`") return undefined;
				word += quote && !/["$`\\]/.test(next) ? c + next : next;
				i += 2;
			} else if (c === "`" || (next === "(" && (c === "$" || (!quote && /[<>]/.test(c))))) {
				if (end === "`" || text.startsWith("$((", i)) return undefined;
				i += c === "`" ? 1 : 2;
				if (!list(c === "`" ? "`" : ")", depth + 1)) return undefined;
				word += OUTPUT;
			} else if (c === "$") {
				const name = /^\$[A-Za-z_][A-Za-z0-9_]*/.exec(text.slice(i))?.[0];
				if (!name) return undefined;
				word += OUTPUT;
				i += name.length;
			} else {
				if (!quote && (/[(){}<>]/.test(c) || (c === "#" && start === i))) return undefined;
				word += c;
				i++;
			}
		}
		return quote || start === i ? undefined : word;
	}
	const ok = list("", 0);
	if (!ok) issue?.(problem, text.slice(current).split("\n", 1)[0] ?? "");
	return ok;
}
