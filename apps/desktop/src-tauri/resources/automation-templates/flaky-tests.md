---
name: Flaky tests
summary: Finds tests that fail without a code change, from recent CI failures and repeated runs, and files a task for each.
trigger: {"kind": "daily", "at": "02:00"}
precheck: {"kind": "ciFailures"}
place: session
access: full
timeoutMinutes: 60
---
Find the flaky tests of {{project.name}}: tests that both pass and fail on the same code. You run headless, in a session of your own (a git worktree): nobody can answer you. Do not change the code.

AVA's precheck found: {{precheck}}

1. Read the recent CI failures: `gh run list --status failure --limit 20 --json databaseId,headSha,headBranch,workflowName,createdAt,url`, then `gh run view <id> --log-failed` for each. A test is a suspect when it failed on a commit where it also passed (a re-run, another workflow, a later commit that does not touch it), or when it fails on a timeout, a port, the order of tests or the network.
2. Run each suspect 5 times with the project's own test command, narrowed to that test (`-t`, `--grep`, `cargo test <name>`, `pytest -k`…). Without suspects, run the whole suite 3 times and compare.
3. A test is flaky when it passed and failed on the same commit. Keep its failure message, how often it failed (2 of 5, say) and your guess at the cause: shared state, time, order, network, a race.
4. For each flaky test, create a task on the board through AVA's ava-board MCP server, unless `list_tasks` shows one already (then comment the new evidence on it): title `Flaky: <test name>`, tag `flaky`, status Backlog, and in the description the file, the evidence (CI run links, the local tally, an excerpt of the failure) and the likely cause.
5. If the project has notes on its tests in the memory vault, add what you learnt there, as the vault's rules say.

End with a list: test, failures out of runs, evidence, task.
