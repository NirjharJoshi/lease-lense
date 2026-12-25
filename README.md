# Rent Agreement Red-Flag Scanner

This repository specifies a zero-login, mobile-first application for Indian tenants reviewing English 11-month residential leases, including e-stamp paper. The planned product accepts a PDF or lease photos, identifies red flags and missing safeguards with page-anchored evidence, and suggests polite negotiation edits. It is an informational aid, not legal advice.

The project uses a **spec-driven, DAG-tracked agent workflow**: product scope, architecture, contracts, and task dependencies are versioned in `docs/`; `scripts/sync_dag.py` validates and updates the task graph and execution board.

**Current checkout status:** this is currently a specification and task-planning repository. It does not yet contain the planned frontend/backend application, package manifests, test suites, Makefile, or deployment setup. The DAG and generated board are the authoritative view of implementation progress; `AGENTS.md` describes the intended target architecture and engineering constraints, not proof that those components already exist.

---

## 1. Repository structure and sources of truth

```text
.
├── AGENTS.md                         # Engineering contract and rules for coding agents
├── README.md                         # Project overview and contributor workflow (this file)
├── scripts/
│   └── sync_dag.py                   # DAG validator, task-status CLI, and board generator
└── docs/
    ├── 01-prd-and-horizon.md         # Product scope, horizons, and non-goals
    ├── 02-data-anatomy-and-storage.md # Data flow, storage policy, and architecture seams
    ├── 03-hld-and-tech-stack.md      # High-level architecture, technology choices, and ADRs
    ├── 04-lld-and-contracts.md       # Detailed design, schemas, and interfaces
    ├── 05-enginerring-ops.md         # Engineering, testing, operations, and CI/CD
    ├── 06-extensibility-playbook.md  # Extension seams and future-work recipes
    ├── 07-task-graph.yaml            # SINGLE SOURCE OF TRUTH for tasks and dependencies
    ├── 08-execution-board.md         # AUTO-GENERATED execution dashboard; do not edit by hand
    └── _feature-map.yaml             # Macro feature dependency map
```

### Source-of-truth rules

- **`docs/07-task-graph.yaml`** is authoritative for task definitions, dependencies, and task status.
- **`docs/08-execution-board.md`** is generated from the task graph by `scripts/sync_dag.py`. Never edit it manually.
- **`AGENTS.md`** is the authoritative engineering contract: follow its locked architecture, privacy, security, testing, and non-goal requirements.
- The numbered documents in `docs/` define product scope and technical contracts. Keep them in sync with the task graph when scope or interfaces change.
- Read the task entry and only the specification sections it references before starting a task. Avoid loading unrelated specifications into an implementation session.

---

## 2. One-time setup

After cloning the repository, open a terminal at its root. Install [`uv`](https://docs.astral.sh/uv/) if it is not already available. The script's inline PEP 723 metadata at the top of `scripts/sync_dag.py` specifies Python `>=3.15` and PyYAML `>=6.0.5`; `uv run` reads that metadata and resolves the script environment, so no separate dependency-install command is needed for the current checkout.

Run the DAG validator once to verify the task graph and generate or refresh the execution board:

```bash
uv run scripts/sync_dag.py
```

If the inline dependency declaration is removed in a future version, add PyYAML back to the script with `uv add --script scripts/sync_dag.py pyyaml` before running it. Do **not** run that command for the current version, which already declares PyYAML at the top of the script.

**Caution:** `uv run scripts/sync_dag.py` writes both `docs/07-task-graph.yaml` and `docs/08-execution-board.md`, even when no task-status flag is supplied. There is no read-only or dry-run mode. Preserve any intentional edits and review the diff before and after running it.

Use the task's `verification_command` in `docs/07-task-graph.yaml` as the required check for an implementation task. Those commands describe planned task verification; do not assume a command or application component is currently available unless it exists in the checkout.

---

## 3. Managing progress with `scripts/sync_dag.py`

Use the script to validate dependencies, update task states, recompute graph metadata, and regenerate `docs/08-execution-board.md` together.

| Command                                              | What it does                                                                                                      |
| :--------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------- |
| `uv run scripts/sync_dag.py`                         | Validates the graph and refreshes computed fields and the execution board.                                        |
| `uv run scripts/sync_dag.py --start F02-T01`         | Starts a task after checking that its dependencies are done. Multiple task IDs can be supplied.                   |
| `uv run scripts/sync_dag.py --start F02-T01 --force` | Starts a task even when its dependencies are not done. Use only when deliberately overriding the dependency gate. |
| `uv run scripts/sync_dag.py --done F02-T01`          | Marks one or more tasks done and refreshes the board.                                                             |
| `uv run scripts/sync_dag.py --todo F02-T01`          | Resets one or more tasks to todo and refreshes the board.                                                         |

Replace the example task IDs above with IDs that actually exist in the current graph.

### Script caveats

- The script has no read-only mode. Every invocation that completes normally rewrites `docs/07-task-graph.yaml` and `docs/08-execution-board.md`, including invocations without a task-status flag.
- Manual YAML comments may be removed when the graph is saved. Commit or otherwise preserve deliberate edits before running the script, then review `git diff -- docs/07-task-graph.yaml docs/08-execution-board.md`.
- Invalid YAML, missing or duplicate task IDs, and dependency cycles are validation errors. Do not work around a validation error by hand-editing the generated board.

---

## 4. Daily coding-agent workflow

Keep `main` green and make **one atomic task per short-lived branch and fresh agent session**. Do not combine unrelated DAG tasks in a single implementation change.

### Step 1: Pick unblocked work

Open `docs/08-execution-board.md` and review the **Ready to Pick Up (All Dependencies Done)** section. Confirm the task is still unblocked in `docs/07-task-graph.yaml` before starting.

### Step 2: Choose sequential or parallel execution

| Stage             | Mode                        | When to use                                                                                                                         |
| :---------------- | :-------------------------- | :---------------------------------------------------------------------------------------------------------------------------------- |
| Wave 0 and Wave 1 | Sequential                  | Repository setup, dependencies, shared configuration, test harness, and core interfaces. These are conflict-prone foundations.      |
| Wave 2 and later  | Parallel with Git worktrees | Independent tasks in the same wave that touch separate modules or files. Do not parallelize tasks that edit the same central files. |

### Mode A: Sequential execution

1. On `main`, mark the task started. Keep the status update on `main`; commit it if that is the team's chosen tracking practice:
   ```bash
   uv run scripts/sync_dag.py --start F01-T01
   ```
2. Create a short-lived task branch from `main`:
   ```bash
   git checkout -b task/F01-T01-short-name
   ```
3. Start a fresh coding-agent session and use the execution prompt in [Section 5](#5-coding-agent-execution-prompt), setting `Execution Mode: SEQUENTIAL`.
4. Review the diff and run the exact `verification_command` from the task entry.
5. Merge the task branch into `main`, remove the branch, mark the task done, and commit the refreshed graph and board:
   ```bash
   git checkout main
   git merge --no-ff task/F01-T01-short-name
   git branch -d task/F01-T01-short-name
   uv run scripts/sync_dag.py --done F01-T01
   git add docs/07-task-graph.yaml docs/08-execution-board.md
   git commit -m "chore(dag): mark F01-T01 done and refresh execution board"
   ```

### Mode B: Parallel execution with Git worktrees

Never run two coding agents in the same working directory. Give each parallel task its own branch and worktree.

1. On `main`, mark the independent tasks started and commit the tracking update:
   ```bash
   uv run scripts/sync_dag.py --start F02-T01 F03-T01
   git add docs/07-task-graph.yaml docs/08-execution-board.md
   git commit -m "chore(dag): start parallel batch F02-T01, F03-T01"
   ```
2. Create one worktree per task, based on the updated `main`:
   ```bash
   git worktree add ../wt-F02-T01 -b task/F02-T01 main
   git worktree add ../wt-F03-T01 -b task/F03-T01 main
   ```
   New worktrees do not copy ignored files such as `.env`, `node_modules`, or `.venv`. Install or configure only what the task's verification requires.
3. Run each agent in its assigned worktree with the execution prompt in Section 5 and `Execution Mode: PARALLEL`.
   - **Golden rule:** Parallel agents must not edit `docs/07-task-graph.yaml` or `docs/08-execution-board.md`. Update task tracking on `main` after merging to avoid graph and board conflicts.
4. Review and merge each completed branch into `main`, then run the relevant verification (and the broader suite required by the project contract):
   ```bash
   git checkout main
   git merge --no-ff task/F02-T01
   git merge --no-ff task/F03-T01
   ```
5. Mark the tasks done, refresh the board, and clean up the worktrees and branches:

   ```bash
   uv run scripts/sync_dag.py --done F02-T01 F03-T01
   git add docs/07-task-graph.yaml docs/08-execution-board.md
   git commit -m "chore(dag): mark F02-T01, F03-T01 done and refresh board"

   git worktree remove ../wt-F02-T01
   git worktree remove ../wt-F03-T01
   git branch -d task/F02-T01 task/F03-T01
   ```

---

## 5. Coding-agent execution prompt

Start each task in a fresh session. Replace `<TASK_ID>` and `<MODE>` with a real task ID and either `SEQUENTIAL` or `PARALLEL`.

```text
You are executing one atomic task from this repository's spec-driven task DAG.

Target Task ID: <TASK_ID, for example F02-T01>
Execution Mode: <SEQUENTIAL or PARALLEL>

STRICT WORKFLOW — FOLLOW IN ORDER

1. Verify context and dependencies:
   - Read AGENTS.md and locate only <TASK_ID> in docs/07-task-graph.yaml.
   - Confirm every task in depends_on has status "done". If not, stop and report the blocked dependency.
   - Read only the sections listed in this task's spec_refs; do not load the entire docs directory.

2. Plan before writing code:
   - List the exact files to create or modify.
   - Explain how the change satisfies each acceptance_criteria item and preserves extensibility_guardrail.
   - Wait for approval before editing, unless I explicitly said "auto-execute".

3. Implement and test:
   - Implement only this task's scope. Do not refactor unrelated code or start future tasks.
   - Add or update tests to cover the acceptance criteria.

4. Verify and wrap up:
   - Run the exact verification_command in the task entry and report its result accurately.
   - Do not edit docs/08-execution-board.md by hand.
   - In PARALLEL mode, do not edit docs/07-task-graph.yaml either; status is updated on main after merge.
   - Summarize changed files and suggest a Git commit message.
```

---

## 6. Maintenance, contract changes, and future features

### Keep specifications current

If a task changes a data schema, API shape, module interface, or architectural decision, update the relevant specification in the same change or on `main` before dependent work starts. In particular, keep product scope (`docs/01-prd-and-horizon.md`), data seams (`docs/02-data-anatomy-and-storage.md`), architecture decisions (`docs/03-hld-and-tech-stack.md`), and contracts (`docs/04-lld-and-contracts.md`) consistent with one another and with the DAG's `spec_refs`.

### Add future scope with a delta, not a rewrite

For a new capability or implementation swap:

1. **Design the delta:** Review the relevant product, architecture, contract, and extensibility documents. Record only the needed changes: scope in `docs/01-prd-and-horizon.md`, decisions in `docs/03-hld-and-tech-stack.md`, interfaces and schemas in `docs/04-lld-and-contracts.md`, and extension guidance in `docs/06-extensibility-playbook.md` as applicable.
2. **Append tasks; preserve history:** Add a feature block to `docs/07-task-graph.yaml` and update `docs/_feature-map.yaml` where needed. Use the next unused feature ID. Never renumber or rewrite tasks already marked done. Keep task `spec_refs`, acceptance criteria, dependencies, extensibility guardrails, and verification commands concrete.
3. **Validate and sync:** Review and preserve the raw YAML change, then run:
   ```bash
   uv run scripts/sync_dag.py
   ```
   Review the computed graph fields and regenerated `docs/08-execution-board.md` before merging.

---

## 7. Quick checklist before merging to `main`

- [ ] The change is limited to one atomic task ID.
- [ ] Every acceptance criterion is satisfied and covered by appropriate tests.
- [ ] The task's `extensibility_guardrail` remains intact; module boundaries are not bypassed.
- [ ] The exact task `verification_command` passes, along with any broader checks required by `AGENTS.md`.
- [ ] Schema, interface, architecture, and product-scope documentation are updated when the change affects them.
- [ ] After merge, `scripts/sync_dag.py --done <TASK_ID>` was run on `main`, and both `docs/07-task-graph.yaml` and `docs/08-execution-board.md` were committed.
