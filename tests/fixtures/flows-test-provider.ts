/**
 * The outside service the Flows tests talk to: a pi provider whose agent is scripted
 * turn by turn.
 *
 * FLOWS_TEST_SCRIPT names a JSON file holding an array of steps. Each model request takes
 * the next step:
 *
 *   { "text": "..." }                         finish with this text
 *   { "tool": "bash", "arguments": {...} }    call the named tool
 *
 * A request past the end of the array finishes with "done". The provider writes one JSON
 * object a line per request to FLOWS_TEST_LOG: the step it answered with, and the text of
 * the conversation it was sent, so a test can see that the check's message came back.
 */
import { appendFileSync, readFileSync } from "node:fs";
import type { ExtensionAPI, ProviderConfig } from "@earendil-works/pi-coding-agent";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import { isJsonObject, isText, textOf } from "../../extensions/flows.ts";
import type { JsonRecord } from "../../extensions/flows.ts";

const api = "flows-test";
const log = process.env.FLOWS_TEST_LOG ?? "/dev/null";

/** A scripted provider step, with tool arguments kept as the boundary's JSON record. */
type Step = { text: string } | { tool: string; arguments: JsonRecord };

/** The provider's stream function, taken from pi-coding-agent so no pi-ai type import is needed. */
type TestStreamSimple = NonNullable<ProviderConfig["streamSimple"]>;

type TestModel = Parameters<TestStreamSimple>[0];

/** Whether a parsed script entry is a step the provider can answer with. */
const isStep = (value: unknown): value is Step => {
	if (!isJsonObject(value)) {return false;}

	if (isText(value.text)) {return true;}

	return isText(value.tool) && isJsonObject(value.arguments);
};

const script: Array<Step> = (() => {
	const path = process.env.FLOWS_TEST_SCRIPT;

	if (!path) {return [];}

	let parsed: unknown;

	try {
		parsed = JSON.parse(readFileSync(path, "utf8"));
	} catch (error) {
		throw new Error(`flows-test-provider: cannot parse the script ${path}`, { cause: error });
	}

	if (!Array.isArray(parsed)) {
		throw new Error(`flows-test-provider: the script ${path} is not an array`);
	}

	return parsed.map((entry, index: number) => {
		if (!isStep(entry)) {
			throw new Error(`flows-test-provider: the script ${path} entry ${String(index)} is not a step`);
		}

		return entry;
	});
})();

let request = 0;

const model = (id: string) => ({
	id,
	name: id,
	reasoning: false,
	// SAFETY: the literal holds only "text", the one modality this scripted provider speaks.
	input: ["text"] as Array<"text" | "image">,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 100_000,
	maxTokens: 4096,
});

/** The content blocks this scripted provider answers with. */
type TestContent = { type: "text"; text: string } | { type: "toolCall"; id: string; name: string; arguments: JsonRecord };

/** The message fields this scripted provider varies per step. */
type TestMessageRest = { content?: Array<TestContent>; stopReason?: "stop" | "toolUse" };

const message = (requested: TestModel, rest: TestMessageRest) => ({
	role: "assistant" as const,
	content: new Array<TestContent>(),
	api: requested.api,
	provider: requested.provider,
	model: requested.id,
	usage: {
		input: 1,
		output: 1,
		cacheRead: 0,
		cacheWrite: 0,
		totalTokens: 2,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
	},
	stopReason: "stop" as const,
	timestamp: Date.now(),
	...rest,
});

/** Answer the next model request with the scripted step, logging the conversation's text. */
const streamSimple: TestStreamSimple = (requested, context, _options) => {
	const step = script[request] ?? { text: "done" };
	appendFileSync(
		log,
		`${JSON.stringify({
			step: request,
			messages: context.messages.map(textOf),
		})}\n`,
	);
	request += 1;

	const stream = createAssistantMessageEventStream();

	queueMicrotask(() => {
		if ("text" in step) {
			const answer = message(requested, { content: [{ type: "text", text: step.text }] });
			stream.push({ type: "start", partial: answer });
			stream.push({ type: "text_start", contentIndex: 0, partial: answer });
			stream.push({ type: "text_delta", contentIndex: 0, delta: step.text, partial: answer });
			stream.push({ type: "text_end", contentIndex: 0, content: step.text, partial: answer });
			stream.push({ type: "done", reason: "stop", message: answer });

			return;
		}

		const toolCall = {
			type: "toolCall" as const,
			id: `call_${String(request)}`,
			name: step.tool,
			arguments: step.arguments,
		};

		const answer = message(requested, { content: [toolCall], stopReason: "toolUse" });
		stream.push({ type: "start", partial: answer });
		stream.push({ type: "toolcall_start", contentIndex: 0, partial: answer });
		stream.push({ type: "toolcall_delta", contentIndex: 0, delta: JSON.stringify(step.arguments), partial: answer });
		stream.push({ type: "toolcall_end", contentIndex: 0, toolCall, partial: answer });
		stream.push({ type: "done", reason: "toolUse", message: answer });
	});

	return stream;
};

export default function flowsTestProvider(pi: ExtensionAPI): void {
	pi.registerProvider("test", {
		name: "Flows test provider",
		api,
		apiKey: "test-key",
		baseUrl: "http://localhost:0",
		models: [model("agent")],
		streamSimple,
	});
}
