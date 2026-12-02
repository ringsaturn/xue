"""Fail when a workflow or composite action uses a third-party action by a movable ref.

A tag or branch can be re-pointed by whoever controls the action's repository,
so every non-local `uses:` names a full commit SHA, with the release it
corresponds to in a trailing comment. Local actions and reusable workflows of
this repository (`./...`) are exempt: they move with the checkout.
"""

import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
USES = re.compile(r"^\s*(?:-\s+)?uses:\s*['\"]?(?P<ref>[^\s'\"#]+)")
PINNED = re.compile(r"^[\w.-]+/[\w./-]+@[0-9a-f]{40}$")


def files() -> list[pathlib.Path]:
    github = ROOT / ".github"
    found = [*github.glob("workflows/*.yml"), *github.glob("workflows/*.yaml")]
    found += [*github.glob("actions/**/*.yml"), *github.glob("actions/**/*.yaml")]
    return sorted(found)


def main() -> int:
    bad = []
    for path in files():
        for number, line in enumerate(path.read_text().splitlines(), start=1):
            match = USES.match(line)
            if not match:
                continue
            ref = match["ref"]
            if ref.startswith("./") or PINNED.match(ref):
                continue
            bad.append(f"{path.relative_to(ROOT)}:{number}: {ref}")
    if bad:
        print("actions not pinned to a full commit SHA (uses: owner/repo@<sha> # vX.Y.Z):")
        print("\n".join(bad))
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
