#!/usr/bin/env python3
"""Generate package and file evidence for the bundled minimal TeX payload.

This intentionally does not hash files. The installer build owns artifact
verification, while this report records licensing scope and source locations.
"""

from __future__ import annotations

import argparse
import json
import re
import shutil
import zipfile
from dataclasses import dataclass, field
from pathlib import Path


LICENSE_FILE = re.compile(
    r"^(license(?:[._-].*)?|copying(?:[._-].*)?|copyright(?:[._-].*)?|ofl(?:[._-].*)?)$",
    re.IGNORECASE,
)
FONT_SUFFIXES = {".afm", ".mf", ".otf", ".pfa", ".pfb", ".ttc", ".ttf"}
FILE_SECTIONS = {"runfiles", "binfiles", "docfiles", "srcfiles"}


@dataclass
class Package:
    name: str
    properties: dict[str, str] = field(default_factory=dict)
    files: set[str] = field(default_factory=set)


def parse_tlpdb(path: Path) -> dict[str, Package]:
    packages: dict[str, Package] = {}
    current = None
    in_files = False
    for line in path.read_text(encoding="utf-8-sig").splitlines():
        if line.startswith(" ") and current is not None and in_files:
            current.files.add(line.strip().partition(" details=")[0].partition(" language=")[0])
            continue
        key, _, value = line.partition(" ")
        in_files = key in FILE_SECTIONS
        if key == "name":
            current = Package(value)
            packages[value] = current
        elif current is not None and key in {"category", "revision", "catalogue", "catalogue-license"}:
            current.properties[key] = value
    return packages


def package_sources(name: str, metadata: dict[str, Package]) -> tuple[str | None, str]:
    package = metadata.get(name, Package(name))
    base = metadata.get(name.removesuffix(".windows"), package)
    licence = package.properties.get("catalogue-license") or base.properties.get("catalogue-license")
    if package.properties.get("category") == "TLCore":
        return licence, "https://www.tug.org/svn/texlive/"
    catalogue_name = base.properties.get("catalogue", base.name)
    return licence, f"https://ctan.org/pkg/{catalogue_name}"


def write_report(payload: Path, tlpdb: Path, closure: Path, output: Path) -> None:
    output.mkdir(parents=True, exist_ok=True)
    metadata = parse_tlpdb(tlpdb)
    declared = set(json.loads(closure.read_text(encoding="utf-8-sig"))["packages"])
    with zipfile.ZipFile(payload) as archive:
        names = {item.filename for item in archive.infolist() if not item.is_dir()}
        manifest = json.loads(archive.read("runtime-manifest.json"))
    if manifest.get("runtimeId") != "bundled-minimal-texlive-2025":
        raise ValueError("Expected a bundled-minimal-texlive-2025 payload")

    packages = []
    owners: dict[str, list[str]] = {}
    for name in sorted(declared):
        package = metadata.get(name, Package(name))
        matched = sorted(names & package.files)
        licence, source = package_sources(name, metadata)
        for path in matched:
            owners.setdefault(path, []).append(name)
        packages.append(
            {
                "name": name,
                "revision": package.properties.get("revision"),
                "license": licence or "unresolved",
                "category": package.properties.get("category"),
                "source": source,
                "fileCount": len(matched),
                "inDeclaredClosure": name in declared,
            }
        )

    license_files = sorted(name for name in names if LICENSE_FILE.fullmatch(Path(name).name))
    font_owners = {}
    for name in sorted(names):
        if name.startswith("texmf-dist/fonts/") and Path(name).suffix.lower() in FONT_SUFFIXES:
            font_owners[name] = owners.get(name, [])

    actual = {item["name"] for item in packages if item["fileCount"]}
    payload_package_candidates = sorted(
        name for name, package in metadata.items() if names & package.files and name not in declared
    )
    unassigned = sorted(names - owners.keys())
    report = {
        "runtimeId": manifest.get("runtimeId"),
        "evidenceId": manifest.get("evidenceId"),
        "verificationState": manifest.get("verificationState"),
        "payload": payload.name,
        "payloadFileCount": len(names),
        "packageCount": len(packages),
        "packages": packages,
        "declaredPackagesWithoutFiles": sorted(declared - actual),
        "packagesOutsideDeclaredClosure": sorted(actual - declared),
        "payloadPackageCandidatesOutsideDeclaredClosure": payload_package_candidates,
        "licenseFilesInPayload": license_files,
        "unassignedFileCountsByDirectory": {
            prefix: sum(item.startswith(prefix) for item in unassigned)
            for prefix in ("bin/", "tlpkg/tlperl/", "texmf-dist/", "texmf-var/", "licenses/")
        },
        "unassignedFilesOutsidePerl": [name for name in unassigned if not name.startswith("tlpkg/tlperl/")],
    }
    (output / "package-inventory.json").write_text(
        json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    (output / "font-inventory.json").write_text(
        json.dumps(font_owners, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    shutil.copyfile(tlpdb.parent.parent / "LICENSE.TL", output / "TeX-Live-LICENSE.TL")
    with zipfile.ZipFile(payload) as archive:
        notices = output / "payload-notices"
        notices.mkdir(exist_ok=True)
        for index, name in enumerate(license_files, 1):
            (notices / f"{index:02d}-{Path(name).name}").write_bytes(archive.read(name))
    unresolved = sum(item["license"] == "unresolved" for item in packages)
    (output / "STATUS.md").write_text(
        "# 生成状态\n\n"
        f"- payload: `{payload.name}`\n"
        f"- runtimeId: `{manifest.get('runtimeId')}`\n"
        f"- 文件数: **{len(names)}**\n"
        f"- 包记录: **{len(packages)}**\n"
        f"- unresolved 许可字段: **{unresolved}**\n\n"
        "`unresolved` 需要按包页、包内声明或源码归档补齐。\n",
        encoding="utf-8",
    )


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--payload", type=Path, required=True)
    parser.add_argument("--tlpdb", type=Path, required=True)
    parser.add_argument("--closure", type=Path, required=True, help="JSON with a packages array from the build closure")
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    if not args.payload.is_file():
        raise SystemExit(f"payload not found: {args.payload}")
    if not args.tlpdb.is_file():
        raise SystemExit(f"tlpdb not found: {args.tlpdb}")
    if not args.closure.is_file():
        raise SystemExit(f"closure not found: {args.closure}")
    write_report(args.payload, args.tlpdb, args.closure, args.output)


if __name__ == "__main__":
    main()
