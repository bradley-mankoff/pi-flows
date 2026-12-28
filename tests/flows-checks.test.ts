/**
 * Each check is a short script in checks/ with one job (GLOSSARY.md, `Flow`;
 * fac-qpv.3.1). These tests run a check on its own against a temporary git repo, so a
 * check's name, pass and failure message are settled without the extension around it. A
 * failing check's message ends with the sentence telling the agent what to do about it,
 * which is what these tests pin down.
 */
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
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

/**
 * A check command that appends one line to a counter file each time it runs, so a test can
 * count its runs. The counter sits outside the repo, so appending to it does not change the
 * tree the check runs on.
 */
const countingCheck = (counter: string): string => String.raw`printf 'run\n' >> '${counter}'`;

/** What a counting check has left in its counter file: one `run` line per time it ran. */
const counterText = (counter: string): string => readFileSync(counter, "utf8");

/**
 * The fingerprint README.md documents for a command: the hex SHA-256 of its exact bytes,
 * with no trailing newline added, computed here with Node's crypto rather than the script's
 * own tools so the two can disagree.
 */
const fingerprintOf = (command: string): string => createHash("sha256").update(command).digest("hex");

/**
 * The lines of the record of check runs in an artifacts folder, as README.md documents it:
 * one line per run that read a tree and wrote its output file.
 */
const recordLinesOf = (artifacts: string): Array<string> =>
	readFileSync(join(artifacts, "check-passes-runs.txt"), "utf8").trimEnd().split("\n");

/** The output file a record line names: the fourth field, and the rest of the line. */
const recordedOutputFileOf = (line: string): string => line.split(" ").slice(3).join(" ");

/** The output file a failing check-passes message names for the agent to read. */
const outputFileNamedIn = (message: string): string => {
	const named = message.match(/The whole output of the check is in (.+); read it to find the failure\./);
	assert.ok(named, message);

	return named[1];
};

/**
 * A path is an output file named as README.md documents for a tree and command fingerprint:
 * check-passes-<tree>-<fingerprint>-<unique> in the artifacts folder, where <unique> is the
 * suffix mktemp creates for this run alone. A reader gets the path from the record or the
 * failure message; it cannot compute the unique part itself.
 */
const assertOutputFilePath = (artifacts: string, tree: string, fingerprint: string, outputPath: string): void => {
	assert.equal(outputPath, join(artifacts, basename(outputPath)));
	assert.match(basename(outputPath), new RegExp(`^check-passes-${tree}-${fingerprint}-[A-Za-z0-9]+$`));
};

/** The closing instruction a failing check-passes message ends with, as README.md documents it. */
const checkPassesClosingInstruction =
	"Read the failure above, fix the cause in the code or the test that is wrong, and run the check again before finishing; do not skip, delete or weaken a test to make it pass. If the check fails without your change too, or could only pass by something the task does not want, change nothing for it, show how you know in your closing message, and finish; the Epic Owner decides.";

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
			"changed-files: the work changed no files from the tree the node started on. If the task needs a change, make it and commit it; an empty commit does not count. If you are sure the task needs none, do not invent one: say why in the final message and finish again, and the failure is recorded for whoever runs the Workflow.\n",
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
		const outputFile = outputFileNamedIn(failed.stdout);
		assertOutputFilePath(artifacts, startTree, fingerprintOf(checkCommand), outputFile);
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
		const checkCommand = String.raw`printf 'first line\nthe failing line\n'; exit 3`;

		const failed = runCheck("check-passes", [], repo, {
			ARTIFACTS_DIR: artifacts,
			FLOWS_CHECK: checkCommand,
		});

		assert.equal(failed.status, 1);
		const outputFile = outputFileNamedIn(failed.stdout);
		assertOutputFilePath(artifacts, startTree, fingerprintOf(checkCommand), outputFile);
		assert.equal(failed.stdout, failingCheckMessage(outputFile));
	});
});

test("check-passes writes a passing check's whole output to the artifacts folder too", () => {
	inTempDir((dir) => {
		const { repo, artifacts, startTree } = makeRepoAndArtifacts(dir);
		const checkCommand = String.raw`printf 'the check passed\n'`;

		const passed = runCheck("check-passes", [], repo, {
			ARTIFACTS_DIR: artifacts,
			FLOWS_CHECK: checkCommand,
		});

		assert.equal(passed.status, 0);
		assert.equal(passed.stdout, "");
		const lines = recordLinesOf(artifacts);
		assert.equal(lines.length, 1);
		const outputFile = recordedOutputFileOf(lines[0]);
		assertOutputFilePath(artifacts, startTree, fingerprintOf(checkCommand), outputFile);
		assert.equal(readFileSync(outputFile, "utf8"), "the check passed\n");
	});
});

test("check-passes gives runs on different files different output files, and leaves the first run's file as it was", () => {
	inTempDir((dir) => {
		const { repo, artifacts } = makeRepoAndArtifacts(dir);
		const firstEnv = { ARTIFACTS_DIR: artifacts, FLOWS_CHECK: String.raw`printf 'first run\n'` };
		assert.equal(runCheck("check-passes", [], repo, firstEnv).status, 0);
		writeFileSync(join(repo, "work.txt"), "the work\n");
		const secondEnv = { ARTIFACTS_DIR: artifacts, FLOWS_CHECK: String.raw`printf 'second run\n'` };
		assert.equal(runCheck("check-passes", [], repo, secondEnv).status, 0);
		// The record of runs sits beside the output files; this test counts only the output files.
		const files = readdirSync(artifacts).filter((file) => file !== "check-passes-runs.txt");
		assert.equal(files.length, 2);
		const lines = recordLinesOf(artifacts);
		assert.equal(lines.length, 2);
		const firstFile = recordedOutputFileOf(lines[0]);
		const secondFile = recordedOutputFileOf(lines[1]);
		assert.notEqual(firstFile, secondFile);
		assert.equal(readFileSync(firstFile, "utf8"), "first run\n");
		assert.equal(readFileSync(secondFile, "utf8"), "second run\n");
	});
});

test("check-passes adds one line to the record after every run, holding the tree, the command fingerprint, whether it passed, and the output file's absolute path", () => {
	inTempDir((dir) => {
		const { repo, artifacts, startTree } = makeRepoAndArtifacts(dir);
		const passingCommand = String.raw`printf 'the check passed\n'`;
		assert.equal(runCheck("check-passes", [], repo, { ARTIFACTS_DIR: artifacts, FLOWS_CHECK: passingCommand }).status, 0);

		let lines = recordLinesOf(artifacts);
		assert.equal(lines.length, 1);
		const passingOutputFile = recordedOutputFileOf(lines[0]);
		assertOutputFilePath(artifacts, startTree, fingerprintOf(passingCommand), passingOutputFile);
		assert.equal(lines[0], `${startTree} ${fingerprintOf(passingCommand)} passed ${passingOutputFile}`);

		const failingCommand = String.raw`printf 'the check failed\n'; exit 3`;
		assert.equal(runCheck("check-passes", [], repo, { ARTIFACTS_DIR: artifacts, FLOWS_CHECK: failingCommand }).status, 1);

		lines = recordLinesOf(artifacts);
		assert.equal(lines.length, 2);
		const failingOutputFile = recordedOutputFileOf(lines[1]);
		assertOutputFilePath(artifacts, startTree, fingerprintOf(failingCommand), failingOutputFile);
		assert.equal(lines[1], `${startTree} ${fingerprintOf(failingCommand)} failed ${failingOutputFile}`);
	});
});

test("check-passes keeps each run's output in its own file when two commands run on the same tree", () => {
	inTempDir((dir) => {
		const { repo, artifacts, startTree } = makeRepoAndArtifacts(dir);
		const passingCommand = String.raw`printf 'scoped ok\n'`;
		const failingCommand = String.raw`printf 'full broke\n'; exit 1`;

		assert.equal(runCheck("check-passes", [], repo, { ARTIFACTS_DIR: artifacts, FLOWS_CHECK: passingCommand }).status, 0);
		assert.equal(runCheck("check-passes", [], repo, { ARTIFACTS_DIR: artifacts, FLOWS_CHECK: failingCommand }).status, 1);

		// Each line of the record names its own run's output file, and that file still holds
		// that run's output after the later run on the same tree.
		const lines = recordLinesOf(artifacts);
		assert.equal(lines.length, 2);
		const passingFile = recordedOutputFileOf(lines[0]);
		const failingFile = recordedOutputFileOf(lines[1]);
		assertOutputFilePath(artifacts, startTree, fingerprintOf(passingCommand), passingFile);
		assertOutputFilePath(artifacts, startTree, fingerprintOf(failingCommand), failingFile);
		assert.equal(lines[0], `${startTree} ${fingerprintOf(passingCommand)} passed ${passingFile}`);
		assert.equal(lines[1], `${startTree} ${fingerprintOf(failingCommand)} failed ${failingFile}`);
		assert.equal(readFileSync(passingFile, "utf8"), "scoped ok\n");
		assert.equal(readFileSync(failingFile, "utf8"), "full broke\n");
	});
});

test("check-passes keeps each run's output in its own file when the same command runs twice on the same tree, failing then passing", () => {
	inTempDir((dir) => {
		const { repo, artifacts, startTree } = makeRepoAndArtifacts(dir);
		// One command that fails the first time it runs and passes the second, as a flaky
		// check does: the marker file outside the repo is what changes between the runs.
		const firstRunMarker = join(dir, "first-run-marker");
		const command = String.raw`if [ -f '${firstRunMarker}' ]; then printf 'second-run-passed\n'; else printf 'first-run-failed\n'; touch '${firstRunMarker}'; exit 1; fi`;
		const env = { ARTIFACTS_DIR: artifacts, FLOWS_CHECK: command };

		assert.equal(runCheck("check-passes", [], repo, env).status, 1);
		assert.equal(runCheck("check-passes", [], repo, env).status, 0);

		// A failure always runs again, so there are two lines for the one tree and command;
		// each names its own run's output file, and each file still holds its own output.
		const lines = recordLinesOf(artifacts);
		assert.equal(lines.length, 2);
		const firstFile = recordedOutputFileOf(lines[0]);
		const secondFile = recordedOutputFileOf(lines[1]);
		assertOutputFilePath(artifacts, startTree, fingerprintOf(command), firstFile);
		assertOutputFilePath(artifacts, startTree, fingerprintOf(command), secondFile);
		assert.equal(lines[0], `${startTree} ${fingerprintOf(command)} failed ${firstFile}`);
		assert.equal(lines[1], `${startTree} ${fingerprintOf(command)} passed ${secondFile}`);
		assert.notEqual(firstFile, secondFile);
		assert.equal(readFileSync(firstFile, "utf8"), "first-run-failed\n");
		assert.equal(readFileSync(secondFile, "utf8"), "second-run-passed\n");
	});
});

test("check-passes passes at once without running the command again on the same tree with the same command after a pass", () => {
	inTempDir((dir) => {
		const { repo, artifacts } = makeRepoAndArtifacts(dir);
		const counter = join(dir, "counter.txt");
		const env = { ARTIFACTS_DIR: artifacts, FLOWS_CHECK: countingCheck(counter) };

		assert.equal(runCheck("check-passes", [], repo, env).status, 0);
		const again = runCheck("check-passes", [], repo, env);

		assert.equal(again.status, 0);
		assert.equal(again.stdout, "");
		assert.equal(counterText(counter), "run\n");
	});
});

test("check-passes does not run again when only a commit was made on the same files", () => {
	inTempDir((dir) => {
		const { repo, artifacts } = makeRepoAndArtifacts(dir);
		const counter = join(dir, "counter.txt");
		const env = { ARTIFACTS_DIR: artifacts, FLOWS_CHECK: countingCheck(counter) };

		assert.equal(runCheck("check-passes", [], repo, env).status, 0);
		execFileSync("git", ["-C", repo, "commit", "--allow-empty", "-qm", "an empty commit"]);
		assert.equal(runCheck("check-passes", [], repo, env).status, 0);

		assert.equal(counterText(counter), "run\n");
	});
});

test("check-passes runs again when a file changed without being committed", () => {
	inTempDir((dir) => {
		const { repo, artifacts } = makeRepoAndArtifacts(dir);
		const counter = join(dir, "counter.txt");
		const env = { ARTIFACTS_DIR: artifacts, FLOWS_CHECK: countingCheck(counter) };

		assert.equal(runCheck("check-passes", [], repo, env).status, 0);
		writeFileSync(join(repo, "work.txt"), "the work\n");
		assert.equal(runCheck("check-passes", [], repo, env).status, 0);

		assert.equal(counterText(counter), "run\nrun\n");
	});
});

test("check-passes runs again when a changed file is committed", () => {
	inTempDir((dir) => {
		const { repo, artifacts } = makeRepoAndArtifacts(dir);
		const counter = join(dir, "counter.txt");
		const env = { ARTIFACTS_DIR: artifacts, FLOWS_CHECK: countingCheck(counter) };

		assert.equal(runCheck("check-passes", [], repo, env).status, 0);
		writeFileSync(join(repo, "work.txt"), "the work\n");
		execFileSync("git", ["-C", repo, "add", "work.txt"]);
		execFileSync("git", ["-C", repo, "commit", "-qm", "the work"]);
		assert.equal(runCheck("check-passes", [], repo, env).status, 0);

		assert.equal(counterText(counter), "run\nrun\n");
	});
});

test("check-passes runs again when the command differs on the same tree", () => {
	inTempDir((dir) => {
		const { repo, artifacts } = makeRepoAndArtifacts(dir);
		const counter = join(dir, "counter.txt");

		assert.equal(runCheck("check-passes", [], repo, { ARTIFACTS_DIR: artifacts, FLOWS_CHECK: countingCheck(counter) }).status, 0);
		const otherCommand = String.raw`printf 'again\n' >> '${counter}'`;
		assert.equal(runCheck("check-passes", [], repo, { ARTIFACTS_DIR: artifacts, FLOWS_CHECK: otherCommand }).status, 0);

		assert.equal(counterText(counter), "run\nagain\n");
	});
});

test("check-passes runs again after an earlier failure on the same tree with the same command", () => {
	inTempDir((dir) => {
		const { repo, artifacts } = makeRepoAndArtifacts(dir);
		const counter = join(dir, "counter.txt");
		const env = { ARTIFACTS_DIR: artifacts, FLOWS_CHECK: String.raw`printf 'run\n' >> '${counter}'; exit 3` };

		assert.equal(runCheck("check-passes", [], repo, env).status, 1);
		assert.equal(runCheck("check-passes", [], repo, env).status, 1);

		assert.equal(counterText(counter), "run\nrun\n");
	});
});

test("check-passes runs the check as before when the folder is not a git checkout", () => {
	inTempDir((dir) => {
		const plain = join(dir, "plain");
		const artifacts = join(dir, "artifacts");
		mkdirSync(plain, { recursive: true });
		mkdirSync(artifacts, { recursive: true });
		const counter = join(dir, "counter.txt");
		const env = { ARTIFACTS_DIR: artifacts, FLOWS_CHECK: countingCheck(counter) };

		assert.equal(runCheck("check-passes", [], plain, env).status, 0);
		assert.equal(runCheck("check-passes", [], plain, env).status, 0);

		assert.equal(counterText(counter), "run\nrun\n");
	});
});

test("check-passes runs the check as before when the record cannot be read or written", () => {
	inTempDir((dir) => {
		const { repo, artifacts, startTree } = makeRepoAndArtifacts(dir);
		// A folder named like the record: it cannot be read as a record nor appended to.
		mkdirSync(join(artifacts, "check-passes-runs.txt"), { recursive: true });
		const counter = join(dir, "counter.txt");
		const env = { ARTIFACTS_DIR: artifacts, FLOWS_CHECK: countingCheck(counter) };

		assert.equal(runCheck("check-passes", [], repo, env).status, 0);
		assert.equal(runCheck("check-passes", [], repo, env).status, 0);
		assert.equal(counterText(counter), "run\nrun\n");

		const fingerprint = fingerprintOf(env.FLOWS_CHECK);

		// Each run still wrote its own output file beside the record it could not write.
		const outputFileNames = readdirSync(artifacts).filter((file) =>
			file.startsWith(`check-passes-${startTree}-${fingerprint}-`),
		);

		assert.equal(outputFileNames.length, 2);

		for (const outputFileName of outputFileNames) {
			assertOutputFilePath(artifacts, startTree, fingerprint, join(artifacts, outputFileName));

			assert.equal(readFileSync(join(artifacts, outputFileName), "utf8"), "");
		}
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
		const { repo, artifacts } = makeRepoAndArtifacts(dir);
		// A read-only artifacts folder: mktemp cannot create an output file in it, so
		// no file is named and no record line is added, and the check runs as before.
		chmodSync(artifacts, 0o555);

		try {
			assertPassesAndFailsAsBeforeWithoutOutputFile(repo, artifacts);
		} finally {
			chmodSync(artifacts, 0o755);
		}

		assert.deepEqual(readdirSync(artifacts), []);
	});
});

test("check-passes gives its output file a unique suffix when no tree can be read", () => {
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
		assert.match(files[0], /^check-passes-[A-Za-z0-9]+$/);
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

test("closing-account names an unmet line and ends with the instruction to do the work it names, or to keep it unmet and finish again when it is out of reach", () => {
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
				"Do the work each unmet line names, run the project's check again, then end with a fresh account. If a line is out of your reach because it needs a person or something outside this worktree, keep it marked unmet, say what it needs, and finish again. Mark a criterion met only with evidence of it, never by rewording the line.",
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
