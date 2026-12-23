#!/usr/bin/env python3
"""Remove stale JAR signing records and move non-runtime META-INF metadata before APK signing.

No content is discarded except signatures from the Gradle-produced intermediate APK;
those signatures are replaced by apksigner after the final alignment pass. Service
provider descriptors stay at META-INF/services because Android/Java ServiceLoader may
need them at runtime. Other META-INF payloads (licenses/notices/build metadata) are
retained under assets/nex-meta-inf so apksigner's v1 verifier has no unsigned metadata
entries in its reserved signature directory.
"""
import argparse
from pathlib import Path
import re
import sys
import zipfile

SIGNATURE_BASENAME = re.compile(r"^(?:MANIFEST\.MF|[^/]+\.(?:SF|RSA|DSA|EC)|SIG-[^/]+)$", re.IGNORECASE)


def is_old_signature(name: str) -> bool:
    if not name.upper().startswith("META-INF/"):
        return False
    relative = name[len("META-INF/"):]
    if "/" in relative:
        return False
    return bool(SIGNATURE_BASENAME.fullmatch(relative))


def prepare(source: Path, output: Path) -> dict[str, int]:
    source = Path(source)
    output = Path(output)
    if source.resolve() == output.resolve():
        raise ValueError("Input and output APK paths must differ")
    output.parent.mkdir(parents=True, exist_ok=True)
    counts = {"preserved": 0, "relocated": 0, "old_signatures_removed": 0}
    with zipfile.ZipFile(source, "r") as src:
        infos = src.infolist()
        names = [item.filename for item in infos]
        if len(names) != len(set(names)):
            raise ValueError("Input APK contains duplicate ZIP entry names")
        with zipfile.ZipFile(output, "w") as dst:
            dst.comment = src.comment
            out_names: set[str] = set()
            for info in infos:
                name = info.filename
                if is_old_signature(name):
                    counts["old_signatures_removed"] += 1
                    continue
                destination = name
                if name.startswith("META-INF/") and not name.endswith("/") and not name.startswith("META-INF/services/"):
                    destination = "assets/nex-meta-inf/" + name[len("META-INF/"):]
                    counts["relocated"] += 1
                else:
                    counts["preserved"] += 1
                if destination in out_names:
                    raise ValueError(f"ZIP path collision while preparing APK: {destination}")
                out_names.add(destination)
                rewritten = zipfile.ZipInfo(destination, date_time=info.date_time)
                rewritten.compress_type = info.compress_type
                rewritten.comment = info.comment
                rewritten.extra = info.extra
                rewritten.internal_attr = info.internal_attr
                rewritten.external_attr = info.external_attr
                rewritten.create_system = info.create_system
                rewritten.flag_bits = info.flag_bits & ~0x1  # APK inputs must not rely on ZIP encryption.
                rewritten.file_size = info.file_size
                dst.writestr(rewritten, src.read(info.filename))
    return counts


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    try:
        counts = prepare(args.input, args.output)
    except (OSError, zipfile.BadZipFile, ValueError) as error:
        print(f"::error::Cannot prepare APK for final signing: {error}")
        return 1
    print("APK metadata prepared before alignment/signing: " + ", ".join(f"{key}={value}" for key, value in counts.items()))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
