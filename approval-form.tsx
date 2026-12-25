import { Button, Stack } from "@earendil-works/elanor-react";
import type { Static } from "@earendil-works/pi-roam/v1";
import type { RequestFormProps } from "@earendil-works/pi-roam/v1/web";
import type { BashApproval } from "./contract.ts";
import { type Simple, summary, walkCommands } from "./substitutions.ts";

type Input = Static<typeof BashApproval.input>;
type Props = RequestFormProps<Input, Static<typeof BashApproval.answer>>;

function breakdown(input: Input) {
	const parts: Simple[] = [];
	const complete = walkCommands(input.command, (part) => parts.push(part));
	const marks = complete && input.review?.length === parts.length ? input.review : "";
	return { parts, complete, marks };
}

// Keep the contract's full description for clients without this form.
export function ApprovalTitle({ input }: { input: Input }) {
	const { parts, marks } = breakdown(input);
	const index = marks.indexOf("!");
	const first = parts[index];
	if (first) return <>Review step {index + 1} of {parts.length}: {summary(first.source, 90)}</>;
	const line = input.command.split("\n", 1)[0] ?? "";
	return <>Run: {summary(line, 90)}{line.length < input.command.length && line.length <= 90 ? " …" : ""}</>;
}

// These are visual cues, not policy verdicts. Never label an unrecognized command safe.
function effect({ words, assignments, redirects }: Simple) {
	const args = words.slice(assignments);
	const name = args[0]?.split("/").at(-1) ?? "";
	const verb = args[1] ?? "";
	if (/^(rm|rmdir|unlink|shred|truncate|dropdb)$/.test(name) || (name === "git" && /^(reset|clean)$/.test(verb)))
		return ["Destructive", "#e25555"] as const;
	if (/^(sudo|doas|su)$/.test(name)) return ["Privileges", "#e25555"] as const;
	if (/^(python[0-9.]*|node|ruby|perl|php|sh|bash|zsh|dash|eval|source|exec|deno|bun)$/.test(name))
		return ["Runs code", "#ad80ef"] as const;
	if (/^(curl|wget|ssh|scp|rsync|gh)$/.test(name) || (name === "git" && /^(push|pull|fetch|clone)$/.test(verb)))
		return ["Network", "#d79b29"] as const;
	if (/^(mkdir|cp|mv|touch|install|tee|chmod|chown|ln|unzip)$/.test(name) ||
		(name === "tar" && args.some((a) => /^(-?[a-zA-Z]*x[a-zA-Z]*|--extract)$/.test(a))) ||
		redirects.some((r) => /^[012]?>/.test(r) && !r.includes("&") && !r.endsWith(">/dev/null")))
		return ["Writes", "#489ce3"] as const;
	return undefined;
}

const preview = { whiteSpace: "pre-wrap", overflowWrap: "anywhere", maxHeight: "18rem", overflow: "auto" } as const;
const amber = "#e2a020";
function Badge({ label, color }: { label: string; color: string }) {
	return <span style={{ display: "inline-block", background: `${color}30`, border: `1px solid ${color}aa`, borderRadius: 4, padding: "0 5px", fontSize: "0.8em", fontWeight: 600, marginRight: 6 }}>{label}</span>;
}

export function ApprovalForm({ input, pending, refreshing, failed, canAnswer, answer, decline }: Props) {
	if (refreshing) return null;
	const { parts, complete, marks } = breakdown(input);
	const review = Array.from(marks, (mark, i) => mark === "!" ? i + 1 : 0).filter(Boolean);
	return (
		<Stack align="stretch" gap="small">
			{complete ? (
				<details open>
					<summary>Operations ({parts.length}){review.length > 0 && ` · Review: ${review.slice(0, 8).join(", ")}${review.length > 8 ? ` and ${review.length - 8} more` : ""}`}</summary>
					<ol style={{ margin: "6px 0", paddingLeft: "2em", overflowWrap: "anywhere", ...(parts.length > 14 ? { maxHeight: "32rem", overflowY: "auto" } : {}) }}>
						{parts.map((part, index) => {
							const { source, body } = part;
							const ask = marks[index] === "!";
							const tag = effect(part);
							return (
								<li key={`${index}:${source}`} style={{ padding: "3px 6px", borderLeft: `3px solid ${ask ? amber : tag?.[1] ?? "transparent"}`, background: ask ? `${amber}1c` : undefined }}>
									{ask && <Badge label="Review" color={amber} />}
									{tag && <Badge label={tag[0]} color={tag[1]} />}
									<code>{summary(source, 160)}</code>
									{body !== undefined && (
										<details open={ask && body.length <= 500 && body.split("\n").length <= 10}>
											<summary>Heredoc contents ({body.length} characters)</summary>
											<pre style={preview}>{body}</pre>
										</details>
									)}
								</li>
							);
						})}
					</ol>
				</details>
			) : <strong>Incomplete analysis — inspect the full command before approving.</strong>}
			<details open={!complete}>
				<summary>Full command ({input.command.length} characters)</summary>
				<pre style={preview}>{input.command}</pre>
			</details>
			{failed && <span role="alert">Could not submit your response. Please try again.</span>}
			{canAnswer && (
				<Stack direction="row" gap="small" wrap="wrap">
					<Button hierarchy="secondary" disabled={pending} onClick={() => void decline()}>Decline</Button>
					<Button disabled={pending} onClick={() => void answer({ allow: true })}>Approve once</Button>
				</Stack>
			)}
		</Stack>
	);
}
