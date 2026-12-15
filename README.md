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
- `artifacts`: folder for the Run's notes; a check still failing at the end is written to `flows-failed.txt` there, and `check-passes` writes each run's whole output there too (see Settings). Its path must be absolute; a marker naming a relative path is ignored, so a placeholder cannot choose a folder.
- `check`: optional; the command `check-passes` runs.

## What a send-back says

When the agent tries to finish and a check fails, the extension sends it back with one
message. It begins with a line naming the send-back, then the message of each check script
that failed, which ends with what to do about it in the agent's terms:

```
This is send-back 1 of 2; you may not finish until the checks pass.

check-passes: the project's check failed:
<the last lines of the check's output>
The whole output of the check is in <that file's absolute path>; read it to find the failure.
Read the failure above, fix the cause in the code or the test that is wrong, and run the check again before finishing; do not skip, delete or weaken a test to make it pass.
```

Two send-backs are allowed per node. After the second, the agent may finish, and the
failures still standing are written to `flows-failed.txt` in the artifacts folder.

Each check's failure message ends with its instruction:

- `closing-account`, no account: end the final message with the account in the stated form.
  With a line marked unmet: do the work each unmet line names, run the project's check
  again, then end with a fresh account; mark a criterion met only with evidence of it,
  never by rewording the line.
- `check-passes`: read the failure above and, when a file is named, the whole output in
  that file; fix the cause in the code or the test that is wrong, and run the check again
  before finishing; do not skip, delete or weaken a test to make it pass. A marker that
  names no check command instead says the check command is missing, because the Workflow
  owns that setting rather than the agent.
- `changed-files`: make the change the task asks for and commit it; an empty commit does
  not count.
- `file-exists`: write the named file at that path before finishing.
- `no-changes`: undo the changes to files (this node only reads), and give the answer in
  the final message.

## Settings

`check-passes` runs the command in `FLOWS_CHECK` in the worktree and passes when it exits 0.
The extension sets `FLOWS_CHECK` from the marker's `check` field. Its default is the empty string: a
marker with no `check` field sets `FLOWS_CHECK` to `""`, and `check-passes` then fails, saying
the Workflow names no check command.

`check-passes` writes the command's combined standard output and standard error to a file in
`ARTIFACTS_DIR` on every run, pass or fail: `check-passes-<tree>.txt`, where `<tree>` is the git
tree `checks/worktree-tree` prints for the worktree as it stands when the check starts, so two
runs on different files never share a file. When that tree cannot be read, the file is named
`check-passes-<pid>.txt` after the script's pid, which also keeps each run's file apart. A
check still failing at the end leaves its file there for whoever reads `flows-failed.txt`.
When `ARTIFACTS_DIR` is empty or cannot be written, no file is written and a failing message
shows only the last 40 lines, as before.

The extension also sets, for every check:

- `ARTIFACTS_DIR`: the marker's artifacts folder.
- `FLOWS_START_TREE`: the git tree the node started on.
- `FLOWS_FINAL_MESSAGE`: a file holding the agent's final message.
