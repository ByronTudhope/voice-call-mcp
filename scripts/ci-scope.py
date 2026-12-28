"""Choose checks for the entire PR merge diff or push, including both sides of renames."""
import subprocess
import sys

ALL = {"pages", "pbx", "bridge", "calls", "semgrep"}


def checks(path):
    if path in {"prompts/base.md", "prompts/operator-rules.md"}:
        # These are runtime inputs even though they are Markdown.
        return {"bridge", "calls"} if path == "prompts/base.md" else {"calls"}
    if path in {"README.md", "LICENSE", "agent-install.md", "prompts/call-operator.md"}:
        return {"pages"}
    if path.endswith(".md"):
        if path.startswith("docs/"):
            return {"pages"}  # The site links to headings in these files.
        if "/" not in path or path.startswith(".github/") or path == "resources/README.md":
            return set()
    if path.startswith("site/") or path == "scripts/build-site.py":
        return {"pages", "semgrep"} if path.endswith((".py", ".html", ".js")) else {"pages"}
    if path in {"bridge/Dockerfile", "bridge/.dockerignore", "scripts/ci-mock-calls.sh"}:
        return {"calls", "semgrep"}
    if path == "bridge/tsconfig.json" or (path.startswith("bridge/test/") and path.endswith("-check.ts")):
        return {"bridge", "semgrep"}
    if path.startswith("bridge/"):
        return {"bridge", "calls", "semgrep"}
    if path.startswith("asterisk/") or path in {
        ".env.example", "docker-compose.yml", "scripts/init-env.sh", "scripts/render-config.sh"
    }:
        return {"pbx", "calls", "semgrep"}
    if path.startswith("resources/"):
        return {"pages", "semgrep"}
    return ALL  # New paths, workflow changes and this selector get full coverage.


def select(base, head="HEAD"):
    if not base or not base.strip("0"):
        return ALL
    # Diff the checked-out merge result against its base. A push may span multiple commits.
    paths = subprocess.check_output([
        "git", "diff", "--no-renames", "--name-only", "-z", base, head, "--"
    ]).decode("utf-8", "surrogateescape").split("\0")[:-1]
    if not paths:
        return ALL
    if any(path.endswith(".md") for path in paths):
        subprocess.run(["git", "diff", "--check", base, head, "--", "*.md"], check=True, stdout=sys.stderr)
    return set().union(*(checks(path) for path in paths))


if __name__ == "__main__":
    selected = select(sys.argv[1])
    for job in sorted(ALL):
        print(f"{job}={str(job in selected).lower()}")
