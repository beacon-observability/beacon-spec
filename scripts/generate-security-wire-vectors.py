#!/usr/bin/env python3
"""Build/check reference protobuf bytes offline; no Beacon SDK is imported."""

from __future__ import annotations

import argparse
import hashlib
import importlib
import json
import re
import subprocess
import sys
import tempfile
from importlib.metadata import version
from pathlib import Path
from typing import Any

from google.protobuf.json_format import MessageToDict, ParseDict
from grpc_tools import protoc

ROOT = Path(__file__).resolve().parents[1]
VECTORS = ROOT / "test-vectors/security-wire-v1"


def canonical_dependencies(rows: list[dict[str, str]]) -> str:
    encoded = []
    for row in rows:
        if not isinstance(row.get("name"), str) or not row["name"]:
            raise ValueError("Component names must be non-empty strings")
        item = {"name": row.get("name", ""), "version": row.get("version", "")}
        for field in ("identity_hash", "artifact_sha256"):
            if field in row:
                item[field] = row[field]
        if not all(isinstance(value, str) for value in item.values()):
            raise ValueError("Component hash fields must be strings")
        encoded.append(
            json.dumps(item, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
        )
    encoded.sort(key=lambda value: value.encode("utf-8"))
    return "[" + ",".join(encoded) + "]"


def check_hashes() -> None:
    vectors = json.loads(
        (VECTORS / "snapshot-hash-v1.json").read_text(encoding="utf-8")
    )
    for vector in vectors["vectors"]:
        canonical = canonical_dependencies(vector["dependencies"])
        if (
            canonical != vector["canonical_json"]
            or hashlib.sha256(canonical.encode("utf-8")).hexdigest() != vector["sha256"]
        ):
            raise ValueError(f"Snapshot canonical hash drift: {vector['name']}")
    for vector in vectors["invalid_inputs"]:
        try:
            canonical_dependencies(vector["dependencies"])
        except (ValueError, UnicodeError):
            continue
        raise ValueError(f"Invalid hash input accepted: {vector['name']}")


def check_presence(messages: Any, requests: dict[str, Any]) -> None:
    zero = requests["finding-optional-zero"].findings[0]
    if zero.time_unix_nano != 1790899200123456789:
        raise ValueError("Nanosecond precision was lost")
    if not all(
        (
            zero.request.HasField("status_code"),
            zero.request.status_code == 0,
            zero.evidence.sources[0].HasField("value_length"),
            zero.evidence.ranges[0].HasField("end"),
            zero.evidence.propagation[0].HasField("parent_id"),
            zero.evidence.propagation[0].parent_id == 0,
        )
    ):
        raise ValueError("Optional zero presence was lost")
    minimal = requests["finding-minimal"].findings[0]
    if not all(
        minimal.HasField(field) for field in ("sink", "coverage", "attack_evidence")
    ):
        raise ValueError("Required empty/default message presence was lost")
    resource = requests["finding-resource-values"].context.resource
    values = {entry.key: entry.value for entry in resource.attributes}
    expected = {
        "int": "int_value",
        "bool": "bool_value",
        "double": "double_value",
        "bytes": "bytes_value",
        "array": "array_value",
        "map": "kvlist_value",
    }
    for name, kind in expected.items():
        if values["test." + name].WhichOneof("value") != kind:
            raise ValueError(f"Resource value kind drift: {name}")
    array = values["test.array"].array_value.values
    if (
        len(array) != 2
        or array[0].WhichOneof("value") is not None
        or array[1].int_value != 7
    ):
        raise ValueError("Empty Resource array slot was removed")
    if values["test.empty"].WhichOneof("value") is not None:
        raise ValueError("Empty Resource value acquired a type")
    part = requests["sbom-multipart-0"].snapshot
    if not part.HasField("part_index") or part.part_index != 0:
        raise ValueError("Part zero presence was lost")
    # Independently ParseDict every response-policy example as the actual schema.
    policy = json.loads(
        (VECTORS / "partial-success-v1.json").read_text(encoding="utf-8")
    )
    for vector in policy["vectors"]:
        ParseDict(vector["response"], messages.ExportFindingsResponse())


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--check",
        action="store_true",
        help="Check without rewriting committed binaries",
    )
    args = parser.parse_args()
    for distribution, expected in (
        ("grpcio-tools", "1.78.0"),
        ("grpcio", "1.78.0"),
        ("protobuf", "6.33.6"),
    ):
        if version(distribution) != expected:
            sys.exit("Install scripts/requirements-security-wire-vectors.txt")
    manifest = json.loads((VECTORS / "manifest.json").read_text(encoding="utf-8"))
    sources = {
        path.relative_to(ROOT / "proto").as_posix(): hashlib.sha256(
            path.read_bytes()
        ).hexdigest()
        for path in (ROOT / "proto").rglob("*.proto")
    }
    if sources != manifest["proto_sha256"]:
        sys.exit("Proto source digests differ from the reviewed vector manifest")
    with tempfile.TemporaryDirectory() as directory:
        result = protoc.main(
            [
                "grpc_tools.protoc",
                f"--proto_path={ROOT / 'proto'}",
                f"--python_out={directory}",
                *sorted(sources),
            ]
        )
        if result:
            sys.exit(result)
        sys.path.insert(0, directory)
        messages = importlib.import_module("beacon.security.v1.export_pb2")
        finding_module = importlib.import_module("beacon.security.v1.finding_pb2")
        sbom_module = importlib.import_module("beacon.security.v1.sbom_pb2")
        for name, message_type in (
            ("finding-minimal", finding_module.Finding),
            ("finding-full", finding_module.Finding),
            ("sbom-snapshot", sbom_module.SbomSnapshot),
        ):
            path = ROOT / "examples/wire-v1" / (name + ".json")
            message = ParseDict(
                json.loads(path.read_text(encoding="utf-8")), message_type()
            )
            if message_type.FromString(message.SerializeToString()) != message:
                raise ValueError(f"Wire example round trip drift: {name}")
        types = {
            "beacon.security.v1.ExportFindingsRequest": messages.ExportFindingsRequest,
            "beacon.security.v1.PublishSbomRequest": messages.PublishSbomRequest,
        }
        requests = {}
        for vector in manifest["vectors"]:
            name = vector["name"]
            if (
                not re.fullmatch(r"[a-z][a-z0-9-]*", name)
                or vector["type"] not in types
            ):
                raise ValueError("Invalid vector name or request type")
            folder = VECTORS / name
            message_type = types[vector["type"]]
            known = ParseDict(
                json.loads((folder / "request.json").read_text(encoding="utf-8")),
                message_type(),
            )
            encoded = known.SerializeToString(deterministic=True)
            encoded += bytes.fromhex(vector.get("unknown_field_suffix_hex", ""))
            decoded = message_type.FromString(encoded)
            decoded.DiscardUnknownFields()
            if decoded != known:
                raise ValueError(
                    f"Unknown-field extension changed known fields: {name}"
                )
            if args.check:
                if (folder / "request.bin").read_bytes() != encoded:
                    raise ValueError(f"Wire vector drift: {name}")
            else:
                (folder / "request.bin").write_bytes(encoded)
            # The JSON is a readable ProtoJSON projection, not a second wire format.
            round_trip = ParseDict(
                MessageToDict(decoded, preserving_proto_field_name=True), message_type()
            )
            if round_trip != known:
                raise ValueError(f"Known-field round trip drift: {name}")
            response_type = (
                messages.ExportFindingsResponse
                if vector["type"].endswith("ExportFindingsRequest")
                else messages.PublishSbomResponse
            )
            ParseDict(
                json.loads((folder / "response.json").read_text(encoding="utf-8")),
                response_type(),
            )
            requests[name] = known
        check_presence(messages, requests)
    check_hashes()
    subprocess.run(
        ["node", str(ROOT / "scripts/check-security-wire.mjs")], check=True, cwd=ROOT
    )
    print(
        f"PASS: {len(requests)} protobuf reference requests/responses, presence and independent canonical hashes"
    )


if __name__ == "__main__":
    main()
