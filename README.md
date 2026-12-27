# pi-flows

Flows for pi: short checks named in a prompt run when the agent tries to finish, and a failing check sends it back.

Moved out of the Factory (github.com/bradley-mankoff/factory) at its commit 9aaed8d on 2026-11-08, because pi extensions and herdr plugins are tools of the Human's own setup rather than parts of the Factory (Factory Bead fac-qpv.8). The Factory installs it as a dependency.

Install: `pi install git:github.com/bradley-mankoff/pi-flows`

## The marker line

A prompt that wants checks carries one line. The marker is this package's own convention;
the package reads nothing else from the prompt.

```
FLOWS {"node":"work","flows":"flows","artifacts":"artifacts","check":"npm test"}
```

The example's folders are relative, so a session that opens this file carries no marker; a
Run's marker names its artifacts folder with an absolute path.

A node's checks live only in its flows file. Nothing else replaces them: a Bead whose
definition of done differs gets a forked Workflow with that node's flows file.

- `node`: the node's name; it prefixes each line of the failure report in `flows-failed.txt`.
- `flows`: folder holding one file per node, named after the node, one check per line.
- `artifacts`: folder for the Run's notes; a check still failing at the end is written to `flows-failed.txt` there, `check-passes` writes each run's whole output there, and `check-passes` keeps its record of check runs there too: `check-passes-runs.txt`, beside the output files (see Settings for its name and line format). Its path must be absolute; a marker naming a relative path is ignored, so a placeholder cannot choose a folder.
- `check`: optional; the command `check-passes` runs.

## What a send-back says

When the agent tries to finish and a check fails, the extension sends it back with one
message. It begins with a line naming the send-back, then the message of each check script
that failed, which ends with what to do about it in the agent's terms:

```
This is send-back 1 of 2.

check-passes: the project's check failed:
<the last lines of the check's output>
The whole output of the check is in <that file's absolute path>; read it to find the failure.
Read the failure above, fix the cause in the code or the test that is wrong, and run the check again before finishing; do not skip, delete or weaken a test to make it pass. If the check fails without your change too, or could only pass by something the task does not want, change nothing for it, show how you know in your closing message, and finish; the Epic Owner decides.
```

Two send-backs are allowed per node. After the second, the agent may finish, and the
failures still standing are written to `flows-failed.txt` in the artifacts folder.

Each check's failure message ends with its instruction:

- `closing-account`, no account: end the final message with the account in the stated form.
  With a line marked unmet: do the work each unmet line names, run the project's check
  again, then end with a fresh account. If a line is out of your reach because it needs a
  person or something outside this worktree, keep it marked unmet, say what it needs, and
  finish again. Mark a criterion met only with evidence of it, never by rewording the line.
- `check-passes`: read the failure above and, when a file is named, the whole output in
  that file; fix the cause in the code or the test that is wrong, and run the check again
  before finishing; do not skip, delete or weaken a test to make it pass. If the check
  fails without your change too, or could only pass by something the task does not want,
  change nothing for it, show how you know in the closing message, and finish; the Epic
  Owner decides. A marker that names no check command instead says the check command is
  missing, because the Workflow owns that setting rather than the agent.
- `changed-files`: if the task needs a change, make it and commit it; an empty commit does
  not count. If you are sure the task needs none, do not invent one: say why in the final
  message and finish again, and the failure is recorded for whoever runs the Workflow.
- `file-exists`: write the named file at that path before finishing.
- `no-changes`: undo the changes to files (this node only reads), and give the answer in
  the final message.

## Settings

`check-passes` runs the command in `FLOWS_CHECK` in the worktree and passes when it exits 0.
The extension sets `FLOWS_CHECK` from the marker's `check` field. Its default is the empty string: a
marker with no `check` field sets `FLOWS_CHECK` to `""`, and `check-passes` then fails, saying
the Workflow names no check command.

`check-passes` writes the command's combined standard output and standard error to a file
`mktemp` creates for that run alone in `ARTIFACTS_DIR`, on every run, pass or fail:
`check-passes-<tree>-<fingerprint>-<unique>`, where `<tree>` is the git tree
`checks/worktree-tree` prints for the worktree as it stands when the check starts,
`<fingerprint>` is the lowercase hex SHA-256 of the exact bytes of the check command, and
`<unique>` is the random suffix `mktemp` puts in place of the `XXXXXX` in its template. No
two runs share a file: not runs on different files or with different commands, not the same
command run again on the same tree after a failure, and not two runs of one Run at the same
time, so a later run cannot overwrite the output an earlier run's record line points to.
When that tree cannot be read, the file is named `check-passes-<unique>`; when no SHA-256
tool is available to fingerprint the command, the file is named
`check-passes-<tree>-<unique>`, still created for that run alone. A check still failing at the
end leaves its file there for whoever reads `flows-failed.txt`.
When `ARTIFACTS_DIR` is empty or cannot be written, no file is written and a failing message
shows only the last 40 lines, as before.

`check-passes` also keeps a record of its runs in `ARTIFACTS_DIR`, in a file named
`check-passes-runs.txt`, beside those output files. The record and the output files are part
of this package's interface. After every run that read a tree and wrote its output file,
`check-passes` adds one line to the record:

```
<tree> <command-fingerprint> <passed|failed> <output-file>
```

One line per run, the four fields separated by a single space, the output file's absolute
path as the rest of the line (so it may contain spaces). `<tree>` is the git tree
`checks/worktree-tree` prints for the worktree as it stands when the run starts, committed
or not, with git-ignored files left out, so a commit alone does not change it.
`<command-fingerprint>` is the lowercase hex SHA-256 of the exact bytes of the check
command, with no trailing newline added — for example, `printf %s "$FLOWS_CHECK" | shasum -a 256`
prints that fingerprint followed by ` -`. `<passed|failed>` says whether the command exited
0. `<output-file>` is that run's `check-passes-<tree>-<fingerprint>-<unique>` named above,
so it holds that run's own output. A reader takes the path from the line: the `<unique>`
part is `mktemp`'s random suffix, so a reader cannot compute the file name from the tree
and the command alone. A run with a different command on the same tree, or the same command
run again on the same tree after a failure, writes a new file of its own and leaves the
earlier run's file where its line points to it, while the same command on the same tree
after a pass does not run again at all.

Before running the command, `check-passes` passes at once, with no output, when the record
holds a passing line with the same tree and the same command fingerprint, so a send-back
caused by another check does not run the same check on the same files again. A changed file,
committed or not, changes the tree and runs it again, as does a different command; a failure
always runs again. `check-passes` is the record's only writer. A reader of the record must
compute the tree for the files it is looking at and the fingerprint of its own command, and
compare both with a line before trusting it: a line whose tree or command fingerprint differs
says nothing about the reader's files or command, and only a line marked `passed` says the
check passed on those files. When the folder is not a git checkout, `worktree-tree` fails, no
SHA-256 tool is available to fingerprint the command, or the record cannot be read or written,
`check-passes` runs the check exactly as it did before there was a record: no line is trusted,
and no line is added for a run that read no tree or wrote no output file.

The extension also sets, for every check:

- `ARTIFACTS_DIR`: the marker's artifacts folder.
- `FLOWS_START_TREE`: the git tree the node started on.
- `FLOWS_FINAL_MESSAGE`: a file holding the agent's final message.
