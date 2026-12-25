import { Button, Stack } from "@earendil-works/elanor-react";
import type { Static } from "@earendil-works/pi-roam/v1";
import type { RequestFormProps } from "@earendil-works/pi-roam/v1/web";
import type { BashApproval } from "./contract.ts";
import { type Simple, summary, walkCommands } from "./substitutions.ts";

type Input = Static<typeof BashApproval.input>;
type Props = RequestFormProps<Input, Static<typeof BashApproval.answer>>;

// Keep the contract's full description for clients without this form.
export function ApprovalTitle({ input }: { input: Input }) {
	const first = input.command.split("\n", 1)[0] ?? "";
	return <>Run: {summary(first, 90)}{first.length < input.command.length ? " …" : ""}</>;
}

const preview = { whiteSpace: "pre-wrap", overflowWrap: "anywhere", maxHeight: "18rem", overflow: "auto" } as const;

export function ApprovalForm({ input, pending, refreshing, failed, canAnswer, answer, decline }: Props) {
	if (refreshing) return null;
	const operations: Simple[] = [];
	const complete = walkCommands(input.command, (part) => operations.push(part));
	return (
		<Stack align="stretch" gap="small">
			{complete ? (
				<details>
					<summary>Operations ({operations.length}), including nested commands</summary>
					<ol style={preview}>
						{operations.map(({ source, body }, index) => (
							<li key={`${index}:${source}`}>
								<code>{summary(source, 120)}</code>
								{body !== undefined && (
									<details>
										<summary>Heredoc contents ({body.length} characters)</summary>
										<pre style={preview}>{body}</pre>
									</details>
								)}
							</li>
						))}
					</ol>
				</details>
			) : <strong>Incomplete analysis — inspect the full command before approving.</strong>}
			<details>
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
