// A deliberately small recursive-descent Bash grammar. Never expand or execute a word.
// A placeholder represents unknown output, not the source text of a nested command.
export const OUTPUT = "\0";
export type Simple = { words: string[]; assignments: number; source: string };

/** Visit complete commands inside-out. False means the caller must require review. */
export function walkCommands(text: string, visit: (command: Simple) => void): boolean {
	if (text.length > 20000 || text.includes(OUTPUT)) return false;
	let i = 0;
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
			const words: string[] = [];
			let assignments = 0;
			while (i < text.length && text[i] !== end && !/[;|&\n]/.test(text[i] ?? "")) {
				if (assignments === words.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(text.slice(i))) assignments++;
				const word = readWord(end, depth);
				if (word === undefined) return false;
				words.push(word);
				while (text[i] === " " || text[i] === "\t") i++;
			}
			if (!words.length) return false;
			visit({ words, assignments, source: text.slice(start, i).trim() });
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
	return list("", 0);
}
