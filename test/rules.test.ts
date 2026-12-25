// The rules: parsing a text, and the verdict for a command line.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DEFAULT_RULES, decide, parseRules, reviewSteps, simpleCommands } from "../rules.ts";

const rules = parseRules(`
# a comment
allow git *
allow ls *
allow npm test *
ask git push *
deny rm -rf *
otherwise ask
`);

const verdict = (command: string, texts = [rules]) => decide(texts, command).verdict;

describe("parsing", () => {
	it("reads the rules in order, `otherwise`, and names the lines it can't read", () => {
		const parsed = parseRules("allow ls *\nnonsense here\nallow\notherwise deny\n");
		assert.deepEqual(
			parsed.rules.map(({ verdict, pattern }) => [verdict, pattern]),
			[["allow", "ls *"]],
		);
		assert.equal(parsed.otherwise, "deny");
		assert.deepEqual(parsed.problems, [
			{ line: 2, text: "nonsense here" },
			{ line: 3, text: "allow" },
		]);
	});

	it("asks for an unmatched command without an `otherwise` line", () => {
		assert.equal(parseRules("allow ls").otherwise, "ask");
	});

	it("reads the default rules without a problem", () => {
		assert.deepEqual(parseRules(DEFAULT_RULES).problems, []);
	});
});

describe("a pattern", () => {
	it("matches the whole command; a trailing ` *` also matches it without arguments", () => {
		assert.equal(verdict("git"), "allow", "`git *` with no arguments");
		assert.equal(verdict("git status"), "allow");
		assert.equal(verdict("gitk"), "ask");
		assert.equal(verdict("ls"), "allow");
		assert.equal(verdict("ls -la src"), "allow");
	});

	it("compares words with whitespace collapsed", () => {
		assert.equal(verdict("  git    status  "), "allow");
		assert.equal(verdict("npm\ttest   --watch"), "allow");
	});

	it("takes `*` in the middle as any text", () => {
		assert.equal(verdict("cat a.txt", [parseRules("allow cat *.txt")]), "allow");
		assert.equal(verdict("cat a.md", [parseRules("allow cat *.txt")]), "ask");
	});

	it("matches special characters literally", () => {
		assert.equal(verdict("echo a+b", [parseRules("allow echo a+b")]), "allow");
		assert.equal(verdict("echo aab", [parseRules("allow echo a+b")]), "ask");
	});
});

describe("the verdict", () => {
	it("prefers deny over ask over allow within a command", () => {
		assert.equal(verdict("git push origin main"), "ask", "ask git push * over allow git *");
		assert.equal(verdict("rm -rf build"), "deny");
	});

	it("checks every simple command of a line and takes the strictest", () => {
		assert.equal(verdict("git status && ls"), "allow");
		assert.equal(verdict("git status && git push"), "ask");
		assert.equal(verdict("ls; rm -rf /"), "deny");
		assert.equal(verdict("ls | head"), "ask", "head has no rule: otherwise ask");
		assert.equal(verdict("ls\nrm -rf x"), "deny");
		assert.equal(verdict("ls & rm -rf x"), "deny");
		assert.equal(verdict("ls || rm -rf x"), "deny");
	});

	it("asks at least for a command it can't see into", () => {
		assert.equal(verdict("ls $(rm -rf x)"), "ask", "not matched inside: asked");
		assert.equal(verdict("ls $(whoami)", [parseRules("allow ls *\notherwise deny")]), "deny", "otherwise deny");
		assert.equal(verdict("ls $(whoami)"), "ask");
		assert.equal(verdict("ls `whoami`"), "ask");
		assert.equal(verdict("diff <(ls a) <(ls b)", [parseRules("allow diff *\nallow ls *")]), "ask");
	});

	it("skips assignments and grouping in front of a command", () => {
		assert.equal(verdict("CI=1 FOO=bar npm test"), "allow");
		assert.equal(verdict("(git status)"), "allow");
		assert.equal(verdict("{ ls; }"), "allow");
	});

	it("is the strictest of several rules texts", () => {
		const lenient = parseRules("allow *");
		assert.equal(verdict("git push", [lenient]), "allow");
		assert.equal(verdict("git push", [lenient, rules]), "ask");
		assert.equal(verdict("rm -rf x", [rules, lenient]), "deny");
	});

	it("names the rule that decided", () => {
		assert.deepEqual(decide([rules], "git push"), { verdict: "ask", because: "ask git push *" });
		assert.equal(decide([rules], "ls; git push origin").because, "ask git push * — git push origin");
		assert.deepEqual(decide([rules], "make"), { verdict: "ask", because: "otherwise ask" });
	});
});

describe("splitting a line", () => {
	it("splits at separators and ignores quotes, which can only make it stricter", () => {
		assert.deepEqual(simpleCommands("git status '; rm -rf /'"), ["git status '", "rm -rf /'"]);
		assert.equal(verdict("git status '; rm -rf /'"), "deny");
	});
});

describe("substitution policy", () => {
	const policy = parseRules("substitutions check\nask git push *\ndeny gh auth token *\ndeny rm *\notherwise allow");
	const check = (command: string) => decide([policy], command).verdict;

	it("defaults to review, reports invalid modes and respects stricter scopes", () => {
		assert.equal(parseRules("").substitutions, "ask");
		assert.equal(parseRules("substitutions allow").problems.length, 1);
		assert.equal(verdict("echo $(pwd)", [policy, parseRules("substitutions ask\notherwise allow")]), "ask");
		assert.equal(verdict("echo $(pwd)", [policy, parseRules("substitutions deny")]), "deny");
	});

	it("checks assignments, nested lists, process substitutions and simple backticks", () => {
		for (const command of [
			'P=$(cat /tmp/vrroot)', 'export PATH=$(dirname $(find .)):$PATH',
			'ls $(dirname $(which node))', 'echo "$(git status && pwd | cat)"',
			'diff <(ls a) <(ls b)', 'echo `pwd`', "echo '$(rm x)'", 'echo \\`hello\\`',
		]) assert.equal(check(command), "allow", command);
		assert.equal(verdict("P=$(cat file)", [parseRules("substitutions check\nallow cat *")]), "allow");
		assert.equal(verdict("echo $(pwd)", [parseRules("substitutions check\nallow echo *")]), "ask");
	});

	it("reports the deciding nested command and rule", () => {
		assert.deepEqual(decide([policy], 'echo "$(pwd; git push origin main)"'), {
			verdict: "ask", because: "ask git push * — git push origin main",
		});
		for (const command of [
			'X=$(gh auth token)', 'echo "$(cat $(rm x))"', 'git push && cat >(rm x)',
			'echo `rm x`', 'rm $(pwd)', 'FOO=$(pwd) rm x', 'echo $(pwd | rm x)', 'echo $("rm" file)',
		]) assert.equal(check(command), "deny", command);
	});

	it("requires review for dynamic verbs, ambiguity, unsupported syntax and excessive nesting", () => {
		for (const command of [
			'$(pwd) arg', 'git $(echo push)', 'eval "$(pwd)"', 'echo $(pwd', 'echo $(pwd &&)',
			'echo $(())', 'echo ${X:-$(pwd)}', 'echo $(cat <<EOF\ntext\nEOF\n)',
			'echo $('.repeat(40) + 'pwd' + ')'.repeat(40),
		]) assert.equal(check(command), "ask", command);
	});
});

describe("redirection and heredocs in check mode", () => {
	const policy = parseRules("substitutions check\nask git push *\ndeny rm -rf *\ndeny cat > /protected\notherwise allow");
	const check = (command: string) => decide([policy], command);

	it("treats a quoted body as data, then resumes parsing after its terminator", () => {
		const edit = `set -e; cd /data/plugin-sources; cp -a pi-roam-weather $(mktemp -d)/prototype; cd pi-roam-weather; rm report.test.mjs; cat >plugin.json <<'EOF'
{
  "name": "eirote.weather",
  "literal": "$(rm -rf x)"
}
EOF`;
		assert.equal(check(edit).verdict, "allow");
		assert.equal(check(`${edit}\ngit push`).verdict, "ask");
		assert.equal(check(`${edit}\nrm -rf x`).verdict, "deny");
		assert.equal(check(`cat <<"DATA" >file\nrm -rf x\nDATA\n`).verdict, "allow");
	});

	it("checks unquoted expansions even inside literal quote characters", () => {
		assert.equal(check("cat <<END\n$(pwd) $HOME\nEND").verdict, "allow");
		assert.equal(check("cat <<END\n'$(git push)'\nEND").verdict, "ask");
		assert.equal(check("cat <<END\n$(echo $(rm -rf x))\nEND").verdict, "deny");
		assert.equal(check("cat <<END\n`rm -rf x`\nEND").verdict, "deny");
		assert.equal(check("cat <<END\n\\$(git push)\nEND").verdict, "allow");
	});

	it("checks static redirects and keeps explicit restrictions", () => {
		for (const cmd of ["echo hi >file", "echo hi >> file", "cat <input >out 2>&1", "echo $(pwd 2>/dev/null)"]) {
			assert.equal(check(cmd).verdict, "allow", cmd);
		}
		assert.equal(check("cat 1>'/protected' <<'EOF'\nhi\nEOF").verdict, "deny");
		assert.equal(check("git push 2>&1").verdict, "ask");
		assert.equal(check("rm -rf file 2>/dev/null").verdict, "deny");
	});

	it("requests review for dynamic paths, interpreter input, ambiguous or incomplete syntax", () => {
		for (const cmd of [
			'cat >"$file"', 'cat >$(pwd)', 'cat >f*', 'cat <<-EOF\nhi\nEOF', 'cat <<EOF\nhi',
			'cat <<EOF\n${x:-$(pwd)}\nEOF', 'bash <<\'EOF\necho hello\nEOF', 'python3 - <<EOF\npass\nEOF',
			'cat <<EOF | bash\nhi\nEOF', 'cat <<EOF\nx\\\nEOF\nEOF', 'cat <<EOF <<B\nEOF\nB',
		]) assert.equal(check(cmd).verdict, "ask", cmd);
		const issue = check("pwd; echo $(pwd); cat >$file <<'EOF'\nsecret body\nEOF");
		assert.equal(issue.because, "Dynamic or unsupported redirection target — cat >$file <<'EOF'");
	});
});

describe("approval highlights", () => {
	const policy = parseRules("substitutions check\notherwise allow\nask git push *");
	it("marks only the interpreter in a mixed script, not cat data", () => {
		const command = "set -e; mkdir tmp; cd tmp; python3 - <<'PY'\nprint(42)\nPY\ncat <<'EOF'\ngit push\nEOF\npwd";
		assert.equal(reviewSteps([policy], command), "...!..");
	});
	it("combines scopes in parser order for nested and ordinary commands", () => {
		const other = parseRules("substitutions check\nask touch *\notherwise allow");
		assert.equal(reviewSteps([policy, other], "echo $(git push); touch x"), "!.!");
		assert.equal(reviewSteps([policy, other], "pwd; git push; touch x"), ".!!");
	});
	it("does not invent a trigger when parsing was incomplete", () => {
		assert.equal(reviewSteps([policy], "pwd; cat >$file"), "");
	});
});
