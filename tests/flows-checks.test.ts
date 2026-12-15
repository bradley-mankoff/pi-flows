/**
 * Each check is a short script in checks/ with one job (GLOSSARY.md, `Flow`;
 * fac-qpv.3.1). These tests run a check on its own against a temporary git repo, so a
 * check's name, pass and failure message are settled without the extension around it. A
 * failing check's message ends with the sentence telling the agent what to do about it,
 * which is what these tests pin down.
 */
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const checks = join(import.meta.dirname, "..", "checks");

type Result = { status: number | null; stdout: string; stderr: string };

const runCheck = (name: string, args: Array<string>, cwd: string, env: Record<string, string> = {}): Result => {
	const result = spawnSync(join(checks, name), args, {
		cwd,
		encoding: "utf8",
		// No artifacts folder unless the test names one: when `npm test` itself runs as a
		// node's check, this process inherits the Run's ARTIFACTS_DIR, and a check run here
		// must not write into the real Run's folder or name a file the test did not ask for.
		env: { ...process.env, ARTIFACTS_DIR: "", ...env },
	});

	return { status: result.status, stdout: result.stdout, stderr: result.stderr };
};

/** A fresh temporary folder, removed when the body returns, so a test leaves nothing behind. */
const inTempDir = (body: (dir: string) => void): void => {
	const dir = mkdtempSync(join(tmpdir(), "pi-flows-check-"));

	try {
		body(dir);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
};

/** A git repo with one commit in dir, and the tree it starts on. */
const makeRepo = (dir: string): string => {
	execFileSync("git", ["init", "-q", dir]);
	writeFileSync(join(dir, "README.md"), "the starting tree\n");
	execFileSync("git", ["-C", dir, "add", "README.md"]);
	execFileSync("git", ["-C", dir, "commit", "-qm", "start"]);

	return execFileSync("git", ["-C", dir, "rev-parse", "HEAD^{tree}"], { encoding: "utf8" }).trim();
};

/** A git repo, the artifacts folder beside it, and the tree the repo starts on. */
type RepoAndArtifacts = { repo: string; artifacts: string; startTree: string };

/**
 * A git repo in dir/repo and an artifacts folder beside it, outside the repo so a check
 * writing its output there is not itself part of the tree that output file is named for.
 */
const makeRepoAndArtifacts = (dir: string): RepoAndArtifacts => {
	const repo = join(dir, "repo");
	const artifacts = join(dir, "artifacts");
	const startTree = makeRepo(repo);
	mkdirSync(artifacts, { recursive: true });

	return { repo, artifacts, startTree };
};

/** The closing instruction a failing check-passes message ends with, as README.md documents it. */
const checkPassesClosingInstruction =
	"Read the failure above, fix the cause in the code or the test that is wrong, and run the check again before finishing; do not skip, delete or weaken a test to make it pass.";

/**
 * The message a failing check-passes prints for a check that printed one line then the
 * failing line, naming the output file in it when the check wrote its output to one.
 */
const failingCheckMessage = (outputFile?: string): string =>
	[
		"check-passes: the project's check failed:",
		"first line",
		"the failing line",
		...(outputFile === undefined ? [] : [`The whole output of the check is in ${outputFile}; read it to find the failure.`]),
		checkPassesClosingInstruction,
		"",
	].join("\n");

/**
 * A passing and a failing check run against an artifacts folder no output file can be
 * written to still behave as check-passes did before it wrote one: the pass passes
 * silently, and the failure shows the last lines and the instruction, with no file named.
 */
const assertPassesAndFailsAsBeforeWithoutOutputFile = (cwd: string, artifactsDir: string): void => {
	const passed = runCheck("check-passes", [], cwd, {
		ARTIFACTS_DIR: artifactsDir,
		FLOWS_CHECK: String.raw`printf 'the check passed\n'`,
	});

	assert.equal(passed.status, 0);
	assert.equal(passed.stdout, "");

	const failed = runCheck("check-passes", [], cwd, {
		ARTIFACTS_DIR: artifactsDir,
		FLOWS_CHECK: String.raw`printf 'first line\nthe failing line\n'; exit 3`,
	});

	assert.equal(failed.status, 1);
	assert.equal(failed.stdout, failingCheckMessage());
};

test("changed-files fails when nothing changed, including an empty commit, and passes when a file changed", () => {
	inTempDir((dir) => {
		const startTree = makeRepo(dir);
		const unchanged = runCheck("changed-files", [], dir, { FLOWS_START_TREE: startTree });
		assert.equal(unchanged.status, 1);
		assert.equal(
			unchanged.stdout,
			"changed-files: the work changed no files from the tree the node started on. Make the change the task asks for and commit it; an empty commit does not count.\n",
		);

		execFileSync("git", ["-C", dir, "commit", "--allow-empty", "-qm", "an empty commit"]);
		const empty = runCheck("changed-files", [], dir, { FLOWS_START_TREE: startTree });
		assert.equal(empty.status, 1);

		writeFileSync(join(dir, "work.txt"), "the work\n");
		assert.equal(runCheck("changed-files", [], dir, { FLOWS_START_TREE: startTree }).status, 0);
	});
});

test("no-changes passes when nothing changed and fails when a file changed", () => {
	inTempDir((dir) => {
		const startTree = makeRepo(dir);
		assert.equal(runCheck("no-changes", [], dir, { FLOWS_START_TREE: startTree }).status, 0);
		writeFileSync(join(dir, "found.md"), "findings\n");
		const changed = runCheck("no-changes", [], dir, { FLOWS_START_TREE: startTree });
		assert.equal(changed.status, 1);
		assert.equal(
			changed.stdout,
			"no-changes: the work changed files, and this node must not change any. Undo the changes to files (this node only reads), and give the answer in the final message.\n",
		);
	});
});

test("file-exists passes when the named file is there and fails naming the path when it is not", () => {
	inTempDir((dir) => {
		const missing = runCheck("file-exists", ["findings.md"], dir);
		assert.equal(missing.status, 1);
		assert.equal(
			missing.stdout,
			"file-exists: findings.md does not exist. Write the named file at that path before finishing.\n",
		);

		writeFileSync(join(dir, "findings.md"), "the answer\n");
		assert.equal(runCheck("file-exists", ["findings.md"], dir).status, 0);
	});
});

test("check-passes passes when the command in FLOWS_CHECK exits 0", () => {
	inTempDir((dir) => {
		assert.equal(runCheck("check-passes", [], dir, { FLOWS_CHECK: String.raw`printf 'the check passed\n'` }).status, 0);
	});
});

test("check-passes writes a failing check's whole output to a file in the artifacts folder, including what the last 40 lines leave out", () => {
	inTempDir((dir) => {
		const { repo, artifacts, startTree } = makeRepoAndArtifacts(dir);
		const checkCommand = String.raw`printf 'the failing test: the early failure\n' >&2; i=1; while [ "$i" -le 50 ]; do printf 'passing test %s\n' "$i"; i=$((i + 1)); done; printf 'summary: 50 passed, 1 failed\n'; exit 3`;
		const failed = runCheck("check-passes", [], repo, { ARTIFACTS_DIR: artifacts, FLOWS_CHECK: checkCommand });
		assert.equal(failed.status, 1);
		assert.equal(failed.stdout.includes("the failing test: the early failure"), false);
		const outputFile = join(artifacts, `check-passes-${startTree}.txt`);
		const output = readFileSync(outputFile, "utf8");
		assert.equal(output.includes("the failing test: the early failure\n"), true);
		assert.equal(output.includes("passing test 50\n"), true);
		assert.equal(output.includes("summary: 50 passed, 1 failed\n"), true);
	});
});

test("check-passes says the Workflow names no check command when FLOWS_CHECK is not set", () => {
	inTempDir((dir) => {
		const unset = runCheck("check-passes", [], dir, { FLOWS_CHECK: "" });
		assert.equal(unset.status, 1);
		assert.equal(
			unset.stdout,
			"check-passes: FLOWS_CHECK is not set, so the Workflow names no check command; say in the final message that the check command is missing.\n",
		);
	});
});

test("check-passes prints a failing check's output and the instruction for fixing it", () => {
	inTempDir((dir) => {
		const failed = runCheck("check-passes", [], dir, { FLOWS_CHECK: String.raw`printf 'first line\nthe failing line\n'; exit 3` });
		assert.equal(failed.status, 1);
		assert.equal(failed.stdout, failingCheckMessage());
	});
});

test("check-passes names the output file in a failing message, says to read it, and ends with the instruction for fixing it", () => {
	inTempDir((dir) => {
		const { repo, artifacts, startTree } = makeRepoAndArtifacts(dir);

		const failed = runCheck("check-passes", [], repo, {
			ARTIFACTS_DIR: artifacts,
			FLOWS_CHECK: String.raw`printf 'first line\nthe failing line\n'; exit 3`,
		});

		assert.equal(failed.status, 1);
		assert.equal(failed.stdout, failingCheckMessage(join(artifacts, `check-passes-${startTree}.txt`)));
	});
});

test("check-passes writes a passing check's whole output to the artifacts folder too", () => {
	inTempDir((dir) => {
		const { repo, artifacts, startTree } = makeRepoAndArtifacts(dir);

		const passed = runCheck("check-passes", [], repo, {
			ARTIFACTS_DIR: artifacts,
			FLOWS_CHECK: String.raw`printf 'the check passed\n'`,
		});

		assert.equal(passed.status, 0);
		assert.equal(passed.stdout, "");
		assert.equal(readFileSync(join(artifacts, `check-passes-${startTree}.txt`), "utf8"), "the check passed\n");
	});
});

test("check-passes gives runs on different files different output files, and leaves the first run's file as it was", () => {
	inTempDir((dir) => {
		const { repo, artifacts, startTree } = makeRepoAndArtifacts(dir);
		const firstEnv = { ARTIFACTS_DIR: artifacts, FLOWS_CHECK: String.raw`printf 'first run\n'` };
		assert.equal(runCheck("check-passes", [], repo, firstEnv).status, 0);
		writeFileSync(join(repo, "work.txt"), "the work\n");
		const secondEnv = { ARTIFACTS_DIR: artifacts, FLOWS_CHECK: String.raw`printf 'second run\n'` };
		assert.equal(runCheck("check-passes", [], repo, secondEnv).status, 0);
		const files = readdirSync(artifacts);
		assert.equal(files.length, 2);
		assert.equal(readFileSync(join(artifacts, `check-passes-${startTree}.txt`), "utf8"), "first run\n");
		const contents = files.map((file) => readFileSync(join(artifacts, file), "utf8")).sort();
		assert.deepEqual(contents, ["first run\n", "second run\n"]);
	});
});

test("check-passes behaves as before when ARTIFACTS_DIR is empty", () => {
	inTempDir((dir) => {
		const failed = runCheck("check-passes", [], dir, {
			ARTIFACTS_DIR: "",
			FLOWS_CHECK: String.raw`printf 'first line\nthe failing line\n'; exit 3`,
		});

		assert.equal(failed.status, 1);
		assert.equal(failed.stdout, failingCheckMessage());
	});
});

test("check-passes behaves as before when ARTIFACTS_DIR cannot be written", () => {
	inTempDir((dir) => {
		const artifactsFile = join(dir, "artifacts");
		writeFileSync(artifactsFile, "a file, not a folder\n");

		assertPassesAndFailsAsBeforeWithoutOutputFile(dir, artifactsFile);
	});
});

test("check-passes behaves as before when its output file cannot be written", () => {
	inTempDir((dir) => {
		const { repo, artifacts, startTree } = makeRepoAndArtifacts(dir);
		const outputFileName = `check-passes-${startTree}.txt`;
		// A folder named like the output file: the check cannot write its output over it,
		// whatever the permissions on the artifacts folder, with no chmod to undo.
		mkdirSync(join(artifacts, outputFileName), { recursive: true });

		assertPassesAndFailsAsBeforeWithoutOutputFile(repo, artifacts);
		assert.deepEqual(readdirSync(artifacts), [outputFileName]);
	});
});

test("check-passes names its output file after its pid when no tree can be read", () => {
	inTempDir((dir) => {
		const artifacts = join(dir, "artifacts");
		mkdirSync(artifacts, { recursive: true });

		const passed = runCheck("check-passes", [], dir, {
			ARTIFACTS_DIR: artifacts,
			FLOWS_CHECK: String.raw`printf 'the check passed\n'`,
		});

		assert.equal(passed.status, 0);
		const files = readdirSync(artifacts);
		assert.equal(files.length, 1);
		assert.match(files[0], /^check-passes-\d+\.txt$/);
		assert.equal(readFileSync(join(artifacts, files[0]), "utf8"), "the check passed\n");
	});
});

test("check-passes writes no output file when the test passes no ARTIFACTS_DIR, even if this process inherited one", () => {
	inTempDir((dir) => {
		const artifacts = join(dir, "artifacts");
		mkdirSync(artifacts, { recursive: true });
		const inheritedArtifactsDir = process.env.ARTIFACTS_DIR;
		process.env.ARTIFACTS_DIR = artifacts;

		try {
			const failed = runCheck("check-passes", [], dir, {
				FLOWS_CHECK: String.raw`printf 'first line\nthe failing line\n'; exit 3`,
			});

			assert.equal(failed.status, 1);
			assert.equal(failed.stdout, failingCheckMessage());
			assert.equal(readdirSync(artifacts).length, 0);
		} finally {
			if (inheritedArtifactsDir === undefined) {
				delete process.env.ARTIFACTS_DIR;
			} else {
				process.env.ARTIFACTS_DIR = inheritedArtifactsDir;
			}
		}
	});
});

/** Writes a made-up final message where the Flows extension leaves one for a check, and gives its path. */
const writeFinalMessage = (dir: string, text: string): string => {
	const path = join(dir, "final-message");
	writeFileSync(path, text);

	return path;
};

test("closing-account without an account ends by asking for the account in the stated form", () => {
	inTempDir((dir) => {
		const finalMessage = writeFinalMessage(
			dir,
			"I added the helper and its test. Some work remains: the commit is not made.\n",
		);

		const result = runCheck("closing-account", [], dir, { FLOWS_FINAL_MESSAGE: finalMessage });
		assert.equal(result.status, 1);
		assert.equal(
			result.stdout,
			'closing-account: the final message has no closing account. End it with the account in the stated form: "Acceptance criteria:" and one line per criterion, "- met: <criterion> — <evidence>" or "- unmet: <criterion> — <what is missing>".\n',
		);
	});
});

test("closing-account names an unmet line and ends with the instruction to do the work it names", () => {
	inTempDir((dir) => {
		const finalMessage = writeFinalMessage(
			dir,
			[
				"Acceptance criteria:",
				"- met: prompts/work.md asks for the account — written in prompts/work.md.",
				"- unmet: the extension sends the agent back — the check has not run in a session yet.",
			].join("\n"),
		);

		const result = runCheck("closing-account", [], dir, { FLOWS_FINAL_MESSAGE: finalMessage });
		assert.equal(result.status, 1);
		assert.equal(
			result.stdout,
			[
				"closing-account: the closing account marks a criterion unmet:",
				"- unmet: the extension sends the agent back — the check has not run in a session yet.",
				"",
				"Do the work each unmet line names, run the project's check again, then end with a fresh account; mark a criterion met only with evidence of it, never by rewording the line.",
				"",
			].join("\n"),
		);
	});
});

test("closing-account passes when every line of the account is marked met", () => {
	inTempDir((dir) => {
		const finalMessage = writeFinalMessage(
			dir,
			[
				"The check now reads the agent's final message.",
				"",
				"Acceptance criteria:",
				"- met: prompts/work.md asks for the account — prompts/work.md says so.",
				"- met: the check fails on a missing account or an unmet line — tests/flows-checks.test.ts covers both.",
				"- met: a session is sent back with the unmet line — tests/flows.test.ts covers it.",
			].join("\n"),
		);

		const result = runCheck("closing-account", [], dir, { FLOWS_FINAL_MESSAGE: finalMessage });
		assert.equal(result.status, 0, result.stdout);
	});
});

test("file-exists finds a relative path in the Run's artifacts folder, where research and demo nodes write", () => {
	inTempDir((dir) => {
		const artifacts = join(dir, "artifacts");
		mkdirSync(artifacts, { recursive: true });
		writeFileSync(join(artifacts, "findings.md"), "the answer\n");
		assert.equal(runCheck("file-exists", ["findings.md"], dir, { ARTIFACTS_DIR: artifacts }).status, 0);
	});
});
