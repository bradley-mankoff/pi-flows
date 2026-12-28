/**
 * flows: runs the checks a node's flows file names when its agent tries to finish.
 *
 * A Workflow assigns checks to its nodes in a flows/ folder beside its YAML: one file per
 * node, named after the node, one check per line. A node's checks come only from that file,
 * so a Bead whose definition of done differs gets a forked Workflow. A checked node's
 * prompt carries the marker line README.md documents, naming the node, folders and the
 * optional check command. Its artifacts path must be absolute; a marker naming any other
 * is no marker at all, so a placeholder line cannot choose a working folder.
 *
 * On pi 1.3.0's agent_before_settle, the last point where an extension can keep the agent
 * going, this extension reads the marker from the prompt through the handler's ctx, runs
 * the node's checks in the Run's worktree, and sends the agent back with a line naming the
 * send-back and the failing checks' messages. Each check's message ends with what to do
 * about it, so the agent knows how to fix it, or how to finish when it is not its own to
 * fix. Two send-backs are allowed per node; when the agent finishes with a check still
 * failing, the failures go to the Run's artifacts folder as flows-failed.txt, and the next
 * node or the Project Manager can read them.
 *
 * The marker is read from the context, never from process.env: a Run's nodes share this
 * loaded extension, so this process's environment is not one node's. Handlers use their
 * ctx and this file's own state, never pi.*, for the same reason.
 *
 * Checks run as child processes the handler awaits, never with spawnSync. A synchronous
 * spawn stops this whole process for as long as the check runs, and the process hosts every
 * node of the Run: a full test suite under load took 521 seconds and Archon's idle watchdog
 * ended the node at 5 minutes (pi-flows-hwd). Awaiting keeps the process responsive, but it
 * does not by itself reset that watchdog: pi sends Archon nothing while a boundary handler
 * runs, so the node's idle_timeout must still outlast its slowest check.
 *
 * Check scripts live in the checks/ folder beside this package's extensions/, one short
 * script each, and exit 0 to pass or print, and exit 1 to fail, the message to send back;
 * that message ends with a sentence saying what to do about the failure, in the agent's
 * terms. Each gets the worktree as its working directory, the args its flows line names,
 * and this pi process's environment — which carries the project's .archon/.env, the file
 * Archon loads at start-up — plus these values this extension sets:
 *
 *   ARTIFACTS_DIR        the Run's artifacts folder, from the marker
 *   FLOWS_CHECK          the check command, from the marker's check field
 *   FLOWS_START_TREE     the git tree the node started on
 *   FLOWS_FINAL_MESSAGE  a file holding the agent's final message, which closing-account reads
 *
 * check-passes keeps its whole output in the artifacts folder as
 * check-passes-<tree>-<fingerprint>-<unique>, named after the tree checks/worktree-tree prints
 * when the check starts and a fingerprint of the exact command, where <unique> is the random
 * suffix of the file mktemp creates for that run alone, so neither a different command on the
 * same tree, nor the same command run again after a failure, nor two runs at the same time
 * can overwrite an earlier run's output, on passes and failures alike. When no tree can
 * be read the file is check-passes-<unique>, and when no SHA-256 tool can fingerprint the
 * command it is check-passes-<tree>-<unique>. A failing check-passes message shows the
 * last 40 lines, then names that file and says to read it, then ends with its
 * instruction, so the agent reads the failure instead of running the check again; a check
 * still failing at the end leaves the file for whoever reads flows-failed.txt. The
 * extension does not write the file: check-passes does, and when ARTIFACTS_DIR is empty or
 * cannot be written there is no file and the message is as it was before.
 *
 * check-passes also keeps the record of its runs in the artifacts folder, in
 * check-passes-runs.txt beside the output files: one line per run holding the tree, a
 * fingerprint of the exact command (its hex SHA-256), whether it passed, and the output
 * file's absolute path. It passes at once, without running the command, when the record
 * already holds a pass on the same tree with the same command, so a send-back from
 * another check costs no second run; README.md documents the record's file name and line
 * format as part of this package's interface. check-passes is the record's only writer,
 * and a reader must compare the tree and command fingerprint with its own before trusting
 * a line; when the tree cannot be read, no SHA-256 tool can fingerprint the command, or
 * the record cannot be read or written, the check runs as it did before there was a record.
 *
 * The current tree comes from checks/worktree-tree, the same script this extension takes
 * the node's start tree with. The start tree is kept in the Run's artifacts folder at
 * flows-start-tree: Archon opens a new pi session for each attempt of a node, and a retry
 * after the work's commit would otherwise take the committed tree as its baseline, so
 * changed-files would compare the tree with itself. A node's first attempt writes the
 * file, later attempts read it, and a fresh node has a fresh artifacts folder.
 */
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import type {
	AgentBeforeSettleEvent,
	AgentBeforeSettleEventResult,
	BeforeAgentStartEvent,
	ExtensionAPI,
	ExtensionContext,
	SessionStartEvent,
} from "@earendil-works/pi-coding-agent";

/**
 * What a checked node's prompt carries: the marker line README.md documents. The node and
 * folders are required, and the artifacts folder must be absolute; the check command is
 * optional, and a key the marker does not define is ignored.
 */
type Marker = {
	node: string;
	flows: string;
	artifacts: string;
	check?: string;
};

/** One check from a node's flows file: its name and its arguments. */
type Check = { name: string; args: Array<string> };

/** One session's state, kept apart by session id because a Run's nodes share this module. */
type Session = { marker?: Marker; startTree?: string; checks?: Array<Check>; sendBacks: number };

const MAX_SEND_BACKS = 2;
const sessions = new Map<string, Session>();

/** The check scripts, in the package's checks/ folder beside extensions/. */
const checksDir = (): string => join(import.meta.dirname, "..", "checks");

/** The worktree's git tree at a node's start; undefined when the folder is not a git checkout. */
const startTree = (cwd: string): string | undefined => {
	const result = spawnSync(join(checksDir(), "worktree-tree"), [], { cwd, encoding: "utf8" });

	if (result.status !== 0) {return undefined;}

	const tree = result.stdout.trim();

	return tree === "" ? undefined : tree;
};

/**
 * The one boundary this file parses pi's untyped input at. JSON from a Run's prompt and
 * the messages pi hands the handlers arrive without a typed contract, so these guards turn
 * them into named types here; everything below takes what these guards establish, and no
 * typeof check or cast reads unparsed input anywhere else. The local JSON and message types
 * below stand in for pi's own AgentMessage, TextContent and JsonObject, which
 * @earendil-works/pi-coding-agent does not re-export and package.json does not declare:
 * keeping the boundary local avoids importing the sibling pi-ai and pi-agent-core packages
 * for types alone.
 */

/** JSON this boundary parses: the marker line and the logs the tests read back. */
export type JsonValue = null | boolean | number | string | ReadonlyArray<JsonValue> | JsonRecord;

export type JsonRecord = { [key: string]: JsonValue };

/** A pi message as textOf reads it: its role fixes it, its content stays unparsed. */
type PiMessageInput = { readonly role: string; readonly content?: unknown };

/** A session line as textOf reads it: its type fixes it, its content stays unparsed. */
type TestSessionInput = { readonly type: string; readonly content?: unknown; readonly customType?: unknown };

/** What textOf reads: pi's messages and the session lines the tests read back, still unparsed. */
export type MessageInput = PiMessageInput | TestSessionInput | null | undefined;

/** Whether a parsed value is text. */
export const isText = (value: unknown): value is string => typeof value === "string";

/** Whether a parsed value is an object with named fields, so its fields can be read. */
export const isJsonObject = (value: unknown): value is JsonRecord =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/** Whether a message block carries text. */
type TextBlock = { readonly type: "text"; readonly text: string };

const isTextBlock = (part: unknown): part is TextBlock => {
	if (!isJsonObject(part)) {return false;}

	return part.type === "text" && isText(part.text);
};

/** Whether a message carries a content field, so textOf can read it. Primitives fail the object check before the in check, so they read as no content rather than throwing. */
const hasContent = (message: MessageInput): message is PiMessageInput | TestSessionInput =>
	typeof message === "object" && message !== null && "content" in message;

/** The text a message carries: what the marker is looked for in, and what the tests read. */
export const textOf = (message: MessageInput): string => {
	if (!hasContent(message)) {return "";}

	const content: unknown = message.content;

	if (isText(content)) {return content;}

	if (!Array.isArray(content)) {return "";}

	return content.filter(isTextBlock).map((block) => block.text).join("\n");
};

/** The marker in a prompt or system prompt, when one is there. */
const markerIn = (text: string): Marker | undefined => {
	const line = text
		.split("\n")
		.map((candidate) => candidate.trim())
		.find((candidate) => candidate.startsWith("FLOWS "));

	if (!line) {return undefined;}

	let parsed: unknown;

	try {
		parsed = JSON.parse(line.slice("FLOWS ".length));
	} catch {
		return undefined;
	}

	if (!isJsonObject(parsed)) {return undefined;}

	const { node, flows, artifacts, check } = parsed;

	if (!isText(node) || !isText(flows) || !isText(artifacts) || !isAbsolute(artifacts)) {return undefined;}

	const marker: Marker = { node, flows, artifacts };

	if (isText(check)) {marker.check = check;}

	return marker;
};

/** The marker in a session's prompt: the system prompt first, then the conversation. */
const markerOf = (ctx: ExtensionContext, event: AgentBeforeSettleEvent): Marker | undefined => {
	const fromSystem = markerIn(ctx.getSystemPrompt());

	if (fromSystem) {return fromSystem;}

	for (const message of event.context.contextMessages) {
		const found = markerIn(textOf(message));

		if (found) {return found;}
	}

	return undefined;
};

/** The checks a node's flows file names, in order; no file means no checks. */
const checksFor = (marker: Marker): Array<Check> => {
	const path = join(marker.flows, marker.node);

	if (!existsSync(path)) {return [];}

	return readFileSync(path, "utf8")
		.split("\n")
		.map((line) => line.trim())
		.filter((line) => line !== "")
		.map((line) => {
			const [name, ...args] = line.split(/\s+/);

			return { name, args };
		});
};

/** The agent's final message: the last assistant message the run ended on. */
const finalMessageOf = (event: AgentBeforeSettleEvent): string => {
	for (let index = event.context.contextMessages.length - 1; index >= 0; index -= 1) {
		const message = event.context.contextMessages[index];

		if (message.role === "assistant") {return textOf(message);}
	}

	return "";
};

/** How a check's process ended: its exit code and output, or the error that kept it from running. */
type CheckResult = { status: number | null; stdout: string; stderr: string; error?: Error };

/** The bytes a child process's output chunks carried, as text. */
const chunksText = (chunks: Array<Buffer>): string => Buffer.concat(chunks).toString("utf8");

/** Run a script as a child process and wait for it without blocking this process's event loop. */
const runScript = (script: string, args: Array<string>, cwd: string, env: NodeJS.ProcessEnv): Promise<CheckResult> =>
	new Promise((resolve) => {
		const stdout: Array<Buffer> = [];
		const stderr: Array<Buffer> = [];
		const child = spawn(script, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
		child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
		child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
		// A spawn that fails emits error and may never emit close, so either one settles the wait.
		child.once("error", (error) => resolve({ status: null, stdout: chunksText(stdout), stderr: chunksText(stderr), error }));
		child.once("close", (status) => resolve({ status, stdout: chunksText(stdout), stderr: chunksText(stderr) }));
	});

/** Run one check in the worktree; undefined when it passed, else the message to send back. */
const runCheck = async (
	check: Check,
	marker: Marker,
	session: Session,
	cwd: string,
	finalMessageFile: string,
): Promise<string | undefined> => {
	const script = join(checksDir(), check.name);

	if (!existsSync(script)) {
		return `flows: the check "${check.name}" is not in the checks folder.`;
	}

	const result = await runScript(script, check.args, cwd, {
		...process.env,
		ARTIFACTS_DIR: marker.artifacts,
		FLOWS_CHECK: marker.check ?? "",
		FLOWS_START_TREE: session.startTree ?? "",
		FLOWS_FINAL_MESSAGE: finalMessageFile,
	});

	if (result.error) {return `flows: cannot run "${check.name}": ${result.error.message}`;}

	if (result.status === 0) {return undefined;}

	return result.stdout.trim() || result.stderr.trim() || `flows: the check "${check.name}" failed with exit code ${String(result.status)}.`;
};

/** Record the checks still failing when the agent may finish anyway. */
const recordFailures = (marker: Marker, failures: Array<string>): void => {
	if (failures.length === 0) {return;}

	try {
		mkdirSync(marker.artifacts, { recursive: true });
		const lines = failures.map((failure) => `${marker.node}: ${failure}`).join("\n");
		appendFileSync(join(marker.artifacts, "flows-failed.txt"), `${lines}\n`);
	} catch (error) {
		console.error(`flows: cannot write the failed checks to ${marker.artifacts}: ${error instanceof Error ? error.message : String(error)}`);
	}
};

/**
 * A session's state at this moment: the tree it opens on, which the marker may replace
 * with the tree the Run's artifacts folder kept, and no send-backs yet.
 */
const newSession = (ctx: ExtensionContext): Session => ({ startTree: startTree(ctx.cwd), sendBacks: 0 });

/**
 * Keep one start tree for every attempt at a node. The first attempt writes the tree it
 * opened on to the Run's artifacts folder; a later attempt reads that tree back instead
 * of taking the tree it opens on, so the work's own commit does not become the baseline.
 */
const keepStartTree = (session: Session, marker: Marker): void => {
	const path = join(marker.artifacts, "flows-start-tree");

	try {
		const keptTree = existsSync(path) ? readFileSync(path, "utf8").trim() : "";

		if (keptTree !== "") {
			session.startTree = keptTree;

			return;
		}

		if (session.startTree === undefined) {return;}

		mkdirSync(marker.artifacts, { recursive: true });
		writeFileSync(path, `${session.startTree}\n`);
	} catch (error) {
		console.error(`flows: cannot keep the node's start tree in ${marker.artifacts}: ${error instanceof Error ? error.message : String(error)}`);
	}
};

/**
 * Record a session's first marker, which fixes the start tree its checks compare against:
 * the tree it opened on, or the one the Run's artifacts folder kept from an earlier attempt.
 */
const rememberMarker = (session: Session, marker: Marker): void => {
	if (session.marker) {return;}

	session.marker = marker;
	keepStartTree(session, marker);
};

/** A session's state, opened on first use and kept, so its start tree and send-backs stay put. */
const sessionFor = (ctx: ExtensionContext): Session => {
	const id = ctx.sessionManager.getSessionId();
	const session = sessions.get(id) ?? newSession(ctx);
	sessions.set(id, session);

	return session;
};

/**
 * Open a session on the tree it starts on. The marker's arrival replaces that tree with the
 * one the Run's artifacts folder kept, and later turns keep whichever one is in place.
 */
const onSessionStart = (_event: SessionStartEvent, ctx: ExtensionContext): void => {
	sessions.set(ctx.sessionManager.getSessionId(), newSession(ctx));
};

/** Read the marker as the prompt arrives, before a long node's compaction can push it out of context. */
const onBeforeAgentStart = (event: BeforeAgentStartEvent, ctx: ExtensionContext): void => {
	const session = sessionFor(ctx);
	const prompt = event.messageType === "user" ? event.prompt : textOf(event.message);
	const marker = session.marker ?? markerIn(event.systemPrompt) ?? markerIn(prompt);

	if (marker) {rememberMarker(session, marker);}
};

/**
 * Run the node's checks when its agent tries to finish. A failing check sends the agent
 * back with a line naming the send-back and each failing check's message; after two
 * send-backs the agent may finish, and the failures go to the artifacts folder. A session
 * without a marker is left alone.
 */
const onBeforeSettle = async (
	event: AgentBeforeSettleEvent,
	ctx: ExtensionContext,
): Promise<AgentBeforeSettleEventResult | undefined> => {
	if (event.outcome !== "completed") {return undefined;}

	const session = sessionFor(ctx);
	const marker = session.marker ?? markerOf(ctx, event);

	if (!marker) {return undefined;}

	rememberMarker(session, marker);
	session.checks ??= checksFor(marker);

	if (session.checks.length === 0) {return undefined;}

	const checks = session.checks;
	const finalMessageDir = mkdtempSync(join(tmpdir(), "flows-final-"));
	const finalMessageFile = join(finalMessageDir, "final-message");
	const failures: Array<string> = [];

	try {
		writeFileSync(finalMessageFile, finalMessageOf(event));

		for (const check of checks) {
			const failure = await runCheck(check, marker, session, ctx.cwd, finalMessageFile);

			if (failure !== undefined) {failures.push(failure);}
		}
	} finally {
		rmSync(finalMessageDir, { recursive: true, force: true });
	}

	if (failures.length === 0) {return undefined;}

	if (session.sendBacks >= MAX_SEND_BACKS) {
		recordFailures(marker, failures);

		return undefined;
	}

	session.sendBacks += 1;
	const sendBackLine = `This is send-back ${String(session.sendBacks)} of ${String(MAX_SEND_BACKS)}.`;

	return {
		entries: [
			{
				type: "custom_message",
				customType: "flows",
				content: `${sendBackLine}\n\n${failures.join("\n\n")}`,
				display: true,
			},
		],
		continue: true,
	};
};

export default function flows(pi: ExtensionAPI): void {
	pi.on("session_start", onSessionStart);
	pi.on("before_agent_start", onBeforeAgentStart);
	pi.on("agent_before_settle", onBeforeSettle);
}
