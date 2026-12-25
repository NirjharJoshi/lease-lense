# /// script
# requires-python = ">=3.15"
# dependencies = [
#     "pyyaml>=6.0.5",
# ]
# ///
import argparse
import sys
from collections import defaultdict
from datetime import datetime
from pathlib import Path
import yaml

DAG_PATH = Path("docs/07-task-graph.yaml")
BOARD_PATH = Path("docs/08-execution-board.md")
VALID_STATUSES = {"todo", "in_progress", "done"}


def load_dag(path: Path) -> dict:
    if not path.exists():
        raise FileNotFoundError(f"DAG file not found: {path}")
    with path.open("r", encoding="utf-8") as f:
        data = yaml.safe_load(f)
    if not isinstance(data, dict) or not isinstance(data.get("features"), list):
        raise ValueError("Invalid YAML root: expected a mapping with a 'features' list.")
    return data


def sync_and_validate(data: dict) -> tuple[dict, dict, list[str], dict]:
    tasks: dict[str, dict] = {}
    task_to_feature: dict[str, str] = {}
    seen_features: set[str] = set()

    for feat in data["features"]:
        fid = feat.get("id")
        if not fid:
            raise ValueError("Found a feature entry missing 'id'.")
        if fid in seen_features:
            raise ValueError(f"Duplicate feature ID: {fid}")
        seen_features.add(fid)

        feat_tasks = feat.get("tasks")
        if feat_tasks is None:
            feat["tasks"] = []
            feat_tasks = feat["tasks"]
        if not isinstance(feat_tasks, list):
            raise ValueError(f"Feature {fid} has invalid 'tasks' field (expected list).")

        for task in feat_tasks:
            tid = task.get("id")
            if not tid:
                raise ValueError(f"Found a task in feature {fid} missing 'id'.")
            if tid in tasks:
                raise ValueError(f"Duplicate task ID: {tid}")
            if not task.get("title"):
                raise ValueError(f"Task {tid} is missing 'title'.")

            deps = task.get("depends_on")
            if deps is None:
                task["depends_on"] = []
            elif not isinstance(deps, list):
                raise ValueError(f"Task {tid} has invalid 'depends_on' (expected list).")

            status = task.get("status") or "todo"
            if status not in VALID_STATUSES:
                raise ValueError(
                    f"Task {tid} has invalid status '{status}'. "
                    f"Allowed: {sorted(VALID_STATUSES)}"
                )
            task["status"] = status

            tasks[tid] = task
            task_to_feature[tid] = fid

    if not tasks:
        return tasks, {}, [], task_to_feature

    blocks_map: dict[str, set[str]] = defaultdict(set)
    feat_deps: dict[str, set[str]] = defaultdict(set)
    feat_blocks: dict[str, set[str]] = defaultdict(set)

    for tid, task in tasks.items():
        clean_deps = []
        for dep in task["depends_on"]:
            if dep == tid:
                raise ValueError(f"Self-dependency detected on task: {tid}")
            if dep not in tasks:
                raise ValueError(f"Task {tid} depends on missing task ID: {dep}")
            if dep not in clean_deps:
                clean_deps.append(dep)
            blocks_map[dep].add(tid)

            f_curr = task_to_feature[tid]
            f_dep = task_to_feature[dep]
            if f_dep != f_curr:
                feat_deps[f_curr].add(f_dep)
                feat_blocks[f_dep].add(f_curr)

        task["depends_on"] = clean_deps

    for tid, task in tasks.items():
        task["blocks"] = sorted(blocks_map[tid])

    for feat in data["features"]:
        fid = feat["id"]
        feat["depends_on_features"] = sorted(feat_deps[fid])
        feat["blocks_features"] = sorted(feat_blocks[fid])

    waves: dict[str, int] = {}
    best_parent: dict[str, str | None] = {}
    visiting: list[str] = []

    def compute_wave(tid: str) -> int:
        if tid in waves:
            return waves[tid]
        if tid in visiting:
            cycle_start = visiting.index(tid)
            cycle_path = " -> ".join(visiting[cycle_start:] + [tid])
            raise ValueError(f"Circular dependency detected: {cycle_path}")

        visiting.append(tid)
        deps = tasks[tid]["depends_on"]
        if not deps:
            waves[tid] = 0
            best_parent[tid] = None
        else:
            parent_id = max(deps, key=compute_wave)
            waves[tid] = 1 + compute_wave(parent_id)
            best_parent[tid] = parent_id
        visiting.pop()
        return waves[tid]

    for tid in tasks:
        tasks[tid]["wave"] = compute_wave(tid)

    end_task = max(tasks.keys(), key=lambda t: waves[t])
    critical_path: list[str] = []
    curr: str | None = end_task
    while curr is not None:
        critical_path.append(curr)
        curr = best_parent[curr]
    critical_path.reverse()

    return tasks, waves, critical_path, task_to_feature


def apply_status_updates(
    tasks: dict[str, dict],
    to_start: list[str],
    to_done: list[str],
    to_todo: list[str],
    force: bool,
) -> None:
    for tid in to_done:
        if tid not in tasks:
            raise ValueError(f"Unknown task ID in --done: {tid}")
        tasks[tid]["status"] = "done"

    for tid in to_todo:
        if tid not in tasks:
            raise ValueError(f"Unknown task ID in --todo: {tid}")
        tasks[tid]["status"] = "todo"

    for tid in to_start:
        if tid not in tasks:
            raise ValueError(f"Unknown task ID in --start: {tid}")
        unmet = [d for d in tasks[tid]["depends_on"] if tasks[d]["status"] != "done"]
        if unmet and not force:
            raise ValueError(
                f"Cannot start {tid}; waiting on unfinished dependencies: {', '.join(unmet)} "
                f"(use --force to override)"
            )
        tasks[tid]["status"] = "in_progress"


def esc(text: str) -> str:
    return str(text).replace("|", "\\|")


def make_progress_bar(done: int, total: int, width: int = 20) -> str:
    if total == 0:
        return "[" + "-" * width + "] 0%"
    pct = int(round((done / total) * 100))
    filled = int(round((done / total) * width))
    return f"[{'#' * filled}{'-' * (width - filled)}] {pct}% ({done}/{total})"


def write_execution_board(
    data: dict,
    tasks: dict[str, dict],
    waves: dict[str, int],
    critical_path: list[str],
) -> None:
    total = len(tasks)
    done_ids = [tid for tid, t in tasks.items() if t["status"] == "done"]
    in_prog_ids = [tid for tid, t in tasks.items() if t["status"] == "in_progress"]
    ready_ids = [
        tid
        for tid, t in tasks.items()
        if t["status"] == "todo"
        and all(tasks[d]["status"] == "done" for d in t["depends_on"])
    ]
    blocked_ids = [
        tid
        for tid, t in tasks.items()
        if t["status"] == "todo" and tid not in ready_ids
    ]

    project_name = data.get("project", "Project")
    now_str = datetime.now().strftime("%Y-%m-%d %H:%M")

    lines: list[str] = [
        "<!-- AUTO-GENERATED by scripts/sync_dag.py. Do not edit manually. -->",
        f"# Execution Board — {project_name}",
        "",
        f"**Last Synced:** `{now_str}`  ",
        f"**Overall Progress:** `{make_progress_bar(len(done_ids), total)}`",
        "",
        "| Done | In Progress | Ready Now (Unblocked) | Waiting / Blocked | Total |",
        "| :---: | :---: | :---: | :---: | :---: |",
        f"| {len(done_ids)} | {len(in_prog_ids)} | {len(ready_ids)} | {len(blocked_ids)} | {total} |",
        "",
        "---",
        "",
        "## In Progress (Active Now)",
        "",
    ]

    if in_prog_ids:
        lines.extend([
            "| Task ID | Wave | Type | Title | Unblocks |",
            "| :--- | :---: | :--- | :--- | :--- |",
        ])
        for tid in sorted(in_prog_ids, key=lambda x: (waves[x], x)):
            t = tasks[tid]
            unblocks = ", ".join(t["blocks"]) if t["blocks"] else "—"
            lines.append(
                f"| `{tid}` | W{waves[tid]} | `{t.get('type', '-')}` | {esc(t['title'])} | {unblocks} |"
            )
    else:
        lines.append("_Koi task abhi in-progress nahi hai._")

    lines.extend(["", "## Ready to Pick Up (All Dependencies Done)", ""])

    if ready_ids:
        lines.extend([
            "| Task ID | Wave | Type | Title | Unblocks |",
            "| :--- | :---: | :--- | :--- | :--- |",
        ])
        for tid in sorted(ready_ids, key=lambda x: (waves[x], x)):
            t = tasks[tid]
            unblocks = ", ".join(t["blocks"]) if t["blocks"] else "—"
            lines.append(
                f"| `{tid}` | W{waves[tid]} | `{t.get('type', '-')}` | {esc(t['title'])} | {unblocks} |"
            )
    else:
        msg = "_Saare tasks complete ho chuke hain!_" if len(done_ids) == total and total > 0 else "_Abhi koi unblocked task ready nahi hai (active tasks complete karein)._"
        lines.append(msg)

    lines.extend(["", "---", "", "## Feature Progress", ""])
    lines.extend([
        "| Feature | Name | Progress | Depends On |",
        "| :--- | :--- | :--- | :--- |",
    ])
    for feat in data["features"]:
        ftasks = feat.get("tasks", [])
        f_done = sum(1 for t in ftasks if t["status"] == "done")
        f_deps = ", ".join(feat.get("depends_on_features", [])) or "—"
        lines.append(
            f"| `{feat['id']}` | {esc(feat.get('name', ''))} | `{f_done}/{len(ftasks)}` | {f_deps} |"
        )

    lines.extend(["", "---", "", "## Wave-by-Wave Execution Plan", ""])
    wave_groups: dict[int, list[str]] = defaultdict(list)
    for tid, w in waves.items():
        wave_groups[w].append(tid)

    for w in sorted(wave_groups):
        w_ids = sorted(wave_groups[w])
        w_done = sum(1 for tid in w_ids if tasks[tid]["status"] == "done")
        lines.append(f"### Wave {w} (`{w_done}/{len(w_ids)}` done)")
        lines.append("")
        lines.extend([
            "| Status | Task ID | Title | Waiting On / Depends On |",
            "| :--- | :--- | :--- | :--- |",
        ])
        for tid in w_ids:
            t = tasks[tid]
            st = t["status"]
            if st == "done":
                badge = "DONE"
                dep_info = "—"
            elif st == "in_progress":
                badge = "IN PROGRESS"
                dep_info = "Active"
            else:
                unmet = [d for d in t["depends_on"] if tasks[d]["status"] != "done"]
                if not unmet:
                    badge = "READY"
                    dep_info = "Unblocked"
                else:
                    badge = "BLOCKED"
                    dep_info = "Waiting on: " + ", ".join(f"`{d}`" for d in unmet)
            lines.append(f"| **{badge}** | `{tid}` | {esc(t['title'])} | {dep_info} |")
        lines.append("")

    if critical_path:
        cp_done = sum(1 for tid in critical_path if tasks[tid]["status"] == "done")
        cp_chain = " -> ".join(
            f"`{tid}`({'done' if tasks[tid]['status'] == 'done' else tasks[tid]['status']})"
            for tid in critical_path
        )
        lines.extend([
            "---",
            "",
            f"## Critical Path (`{cp_done}/{len(critical_path)}` done)",
            "",
            cp_chain,
            "",
        ])

    BOARD_PATH.write_text("\n".join(lines), encoding="utf-8")


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Validate Task DAG, update task statuses, and generate Execution Board."
    )
    parser.add_argument("--start", nargs="+", default=[], help="Mark task ID(s) as in_progress")
    parser.add_argument("--done", nargs="+", default=[], help="Mark task ID(s) as done")
    parser.add_argument("--todo", nargs="+", default=[], help="Reset task ID(s) to todo")
    parser.add_argument(
        "--force",
        action="store_true",
        help="Allow --start even if upstream dependencies are not done yet",
    )
    return parser.parse_args()


def main() -> None:
    args = parse_args()
    try:
        data = load_dag(DAG_PATH)
        tasks, waves, critical_path, _ = sync_and_validate(data)
        apply_status_updates(tasks, args.start, args.done, args.todo, args.force)
    except Exception as exc:
        print(f"DAG ERROR: {exc}", file=sys.stderr)
        sys.exit(1)

    with DAG_PATH.open("w", encoding="utf-8") as f:
        yaml.safe_dump(data, f, sort_keys=False, allow_unicode=True, indent=2)

    write_execution_board(data, tasks, waves, critical_path)

    done_count = sum(1 for t in tasks.values() if t["status"] == "done")
    ready_count = sum(
        1
        for t in tasks.values()
        if t["status"] == "todo"
        and all(tasks[d]["status"] == "done" for d in t["depends_on"])
    )
    print(
        f"Synced {DAG_PATH} & updated {BOARD_PATH} | "
        f"Done: {done_count}/{len(tasks)} | Ready Now: {ready_count}"
    )


if __name__ == "__main__":
    main()