#!/usr/bin/env python3
"""Prove the conformance checks reject corrupted fixtures, without network."""

from __future__ import annotations

import json
import shutil
import subprocess
import sys
import tempfile
import unittest
from collections.abc import Callable
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
VECTOR_PATH = Path("test-vectors/security-wire-v1")


class WireCheckRegressionTests(unittest.TestCase):
    root: Path

    @classmethod
    def setUpClass(cls) -> None:
        # Negative tests must not pass merely because a dependency is missing.
        for command in (
            ["node", "scripts/check-security-wire.mjs"],
            [sys.executable, "scripts/generate-security-wire-vectors.py", "--check"],
        ):
            subprocess.run(command, cwd=ROOT, check=True, capture_output=True)

    def setUp(self) -> None:
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        for directory in (
            "scripts",
            "proto",
            "test-vectors/security-wire-v1",
            "examples/wire-v1",
        ):
            shutil.copytree(
                ROOT / directory,
                self.root / directory,
                ignore=shutil.ignore_patterns("__pycache__"),
            )

    def mutate_json(self, name: str, change: Callable[[dict], object]) -> None:
        path = self.root / VECTOR_PATH / name
        document = json.loads(path.read_text(encoding="utf-8"))
        change(document)
        path.write_text(json.dumps(document), encoding="utf-8")

    def rejects(self, message: str, *, binary: bool = False) -> None:
        command = (
            [sys.executable, "scripts/generate-security-wire-vectors.py", "--check"]
            if binary
            else ["node", "scripts/check-security-wire.mjs"]
        )
        result = subprocess.run(command, cwd=self.root, capture_output=True, text=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn(message, result.stdout + result.stderr)

    def test_missing_required_attack_evidence_is_not_a_valid_fixture(self) -> None:
        self.mutate_json(
            "finding-minimal/request.json",
            lambda value: value["findings"][0].pop("attack_evidence"),
        )
        self.rejects("semantic validity: finding-minimal")

    def test_null_required_messages_in_examples_are_rejected(self) -> None:
        path = self.root / "examples/wire-v1/finding-full.json"
        original = json.loads(path.read_text(encoding="utf-8"))
        for field in ("sink", "coverage", "attackEvidence"):
            with self.subTest(field=field):
                document = dict(original)
                document[field] = None
                path.write_text(json.dumps(document), encoding="utf-8")
                self.rejects("wire example: finding-full")

    def test_required_messages_must_be_objects_but_may_be_empty(self) -> None:
        path = self.root / "examples/wire-v1/finding-full.json"
        original = json.loads(path.read_text(encoding="utf-8"))
        for field in ("sink", "coverage"):
            for value in ([], "present", 1, False, {}):
                with self.subTest(field=field, value=value):
                    document = dict(original)
                    document[field] = value
                    path.write_text(json.dumps(document), encoding="utf-8")
                    if isinstance(value, dict):
                        subprocess.run(
                            ["node", "scripts/check-security-wire.mjs"],
                            cwd=self.root,
                            check=True,
                            capture_output=True,
                        )
                    else:
                        self.rejects("wire example: finding-full")

    def test_null_required_messages_in_vectors_are_rejected(self) -> None:
        name = "finding-minimal/request.json"
        path = self.root / VECTOR_PATH / name
        original = path.read_text(encoding="utf-8")
        for field in ("sink", "coverage", "attack_evidence"):
            with self.subTest(field=field):
                path.write_text(original, encoding="utf-8")
                self.mutate_json(
                    name, lambda value: value["findings"][0].update({field: None})
                )
                self.rejects("semantic validity: finding-minimal")

    def test_negative_response_rejection_policy_is_checked(self) -> None:
        manifest = json.loads(
            (self.root / VECTOR_PATH / "manifest.json").read_text(encoding="utf-8")
        )
        for vector in manifest["vectors"]:
            if vector["valid"]:
                continue
            name = f"{vector['name']}/response.json"
            path = self.root / VECTOR_PATH / name
            original = path.read_text(encoding="utf-8")
            for change in (
                {"retryable": True},
                {"code": "quota_exceeded"},
                {"code": ""},
            ):
                with self.subTest(vector=vector["name"], change=change):
                    path.write_text(original, encoding="utf-8")
                    self.mutate_json(
                        name,
                        lambda value: value["partial_success"]["rejected"][0].update(
                            change
                        ),
                    )
                    self.rejects(f"rejection policy: {vector['name']}")
            path.write_text(original, encoding="utf-8")

    def test_wrong_hash_is_detected(self) -> None:
        self.mutate_json(
            "snapshot-hash-v1.json",
            lambda value: value["vectors"][0].update(sha256="0" * 64),
        )
        self.rejects("empty")

    def test_incorrect_assembled_inventory_is_detected(self) -> None:
        def change(value: dict) -> None:
            scenario = next(
                row
                for row in value["scenarios"]
                if row["name"] == "out-of-order-and-duplicate-parts"
            )
            scenario["steps"][-1]["expect"]["inventory"]["dependencies"].pop()

        self.mutate_json("receiver-scenarios.json", change)
        self.rejects("out-of-order-and-duplicate-parts: inventory")

    def test_binary_drift_is_detected(self) -> None:
        path = self.root / VECTOR_PATH / "finding-minimal/request.bin"
        path.write_bytes(path.read_bytes() + b"\x00")
        self.rejects("Wire vector drift: finding-minimal", binary=True)

    def test_proto_source_drift_is_detected(self) -> None:
        path = self.root / "proto/beacon/security/v1/finding.proto"
        path.write_bytes(path.read_bytes() + b"\n// changed source\n")
        self.rejects("Proto source digests differ", binary=True)


if __name__ == "__main__":
    unittest.main()
