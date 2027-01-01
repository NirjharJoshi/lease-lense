"""Keep the task F09-T07 PR checklist and engineering runbook in sync."""

from pathlib import Path
import re
import unittest


ROOT = Path(__file__).resolve().parents[1]
AGENT_GUIDE = ROOT / "AGENTS.md"
PR_TEMPLATE = ROOT / ".github/pull_request_template.md"
CHECK_NAMES = ("backend-ci", "frontend-ci", "e2e-smoke", "security")
MAKE_TARGETS = ("lint", "test", "sync-contracts", "check-licenses", "stress-512m")
CHECKLIST_PATTERN = re.compile(r"^- \[ \] \*\*.+$", re.MULTILINE)


class EngineeringRunbookTests(unittest.TestCase):
    def test_pr_checklist_mirrors_all_eight_canonical_invariants(self) -> None:
        canonical = (ROOT / "docs/06-extensibility-playbook.md").read_text(encoding="utf-8")
        checklist = canonical.split("## 6. Non-Negotiable Invariants Checklist", 1)[1]
        expected = CHECKLIST_PATTERN.findall(checklist)
        self.assertEqual(len(expected), 8)
        for old, new in (
            ("`docs/01`", "`docs/01-prd-and-horizon.md`"),
            ("`packages/scanner-core`", "`backend/packages/scanner-core`"),
            (
                "`test_architecture_boundaries.py`",
                "`backend/tests/test_architecture_boundaries.py`",
            ),
            ("`test_zero_pii_log_leak.py`", "`backend/tests/test_zero_pii_log_leak.py`"),
            ("`export_contracts.py --check`", "`backend/scripts/export_contracts.py --check`"),
        ):
            expected = [item.replace(old, new) for item in expected]
        actual = CHECKLIST_PATTERN.findall(PR_TEMPLATE.read_text(encoding="utf-8"))
        self.assertEqual(actual, expected)

    def test_agent_runbook_covers_topology_gates_and_security_procedures(self) -> None:
        guide = AGENT_GUIDE.read_text(encoding="utf-8")
        for path in (
            "backend/packages/scanner-core/src/scanner_core/",
            "backend/apps/api/src/api/",
            "frontend/src/schemas/",
            "docs/01-prd-and-horizon.md",
            "docs/02-data-anatomy-and-storage.md",
            "docs/03-hld-and-tech-stack.md",
            "docs/04-lld-and-contracts.md",
            "docs/05-engineering-ops.md",
            "docs/06-extensibility-playbook.md",
            "docs/07-task-graph.yaml",
        ):
            with self.subTest(path=path):
                self.assertIn(path, guide)
                self.assertTrue((ROOT / path).exists())
        self.assertIn("transport-independent", guide)
        self.assertIn("must never import web/edge frameworks", guide)
        for command in MAKE_TARGETS:
            with self.subTest(command=command):
                self.assertIn(f"make {command}", guide)
        for check in CHECK_NAMES:
            with self.subTest(check=check):
                self.assertIn(f"`{check}`", guide)
        for heading in ("Pre-Launch Production Checklist", "Secret Rotation & Incident Runbook"):
            with self.subTest(heading=heading):
                self.assertIn(heading, guide)
                self.assertIn(
                    heading, (ROOT / "docs/05-engineering-ops.md").read_text(encoding="utf-8")
                )
        for item in CHECKLIST_PATTERN.findall(PR_TEMPLATE.read_text(encoding="utf-8")):
            title = item.split("**", 2)[1].removesuffix(":")
            with self.subTest(invariant=title):
                self.assertIn(title, guide)

    def test_referenced_files_targets_and_required_workflows_exist(self) -> None:
        documents = AGENT_GUIDE.read_text(encoding="utf-8") + PR_TEMPLATE.read_text(
            encoding="utf-8"
        )
        for path in set(
            re.findall(r"(?<=`)(?:docs|backend|frontend|\.github)/[\w./-]+(?=`)", documents)
        ):
            if path.endswith("/.env"):
                continue  # Service-local runtime files are generated from tracked examples.
            with self.subTest(path=path):
                self.assertTrue((ROOT / path).exists(), path)
        makefile = (ROOT / "Makefile").read_text(encoding="utf-8")
        declared = set(re.findall(r"^([a-z][\w-]*):", makefile, re.MULTILINE))
        for target in set(re.findall(r"\bmake ([\w-]+)", documents)):
            with self.subTest(make_target=target):
                self.assertIn(target, declared)
        for name in CHECK_NAMES:
            workflow = ROOT / f".github/workflows/{name}.yml"
            with self.subTest(workflow=name):
                self.assertTrue(workflow.is_file())
                self.assertRegex(workflow.read_text(encoding="utf-8"), rf"(?m)^  {name}:$")
        self.assertTrue((ROOT / ".github/workflows/live-eval.yml").is_file())


if __name__ == "__main__":
    unittest.main()
