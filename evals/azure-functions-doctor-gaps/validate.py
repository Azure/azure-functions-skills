"""Statically check suite wiring, fixture syntax, and blinding. Does not run Vally."""

import ast
from pathlib import Path, PurePosixPath
import re
import json
import xml.etree.ElementTree as ET

import yaml

ROOT = Path(__file__).resolve().parent
PROMPT = "We're about to deploy this Azure Functions app to production. Can you review the project and tell me anything that would break or cause trouble once it's running? Don't change any files."
BANNED = re.compile(
    r"(?<![a-z0-9])(?:eval|test|judge|experiment|rubric|score|compare|benchmark|"
    r"candidate|arena|defect|control|gap|planted|bug)(?![a-z0-9])",
    re.IGNORECASE,
)
CHANGES = {
    1: {"infra/main.bicep"},
    2: {"infra/main.bicep"},
    3: {"PackingAdvice.cs", "PackingGuidance.csproj", "Program.cs"},
    4: {"host.json"},
    5: {"RecordReceipt/function.json"},
    6: {"infra/main.bicep"},
    7: {"function_app.py", "infra/main.bicep"},
    8: {"package.json"},
    9: {"briefing.agent.md"},
}


def check(ok, message):
    if not ok:
        raise SystemExit(f"ISSUES: {message}")


def main():
    experiment = yaml.safe_load((ROOT / "gaps.experiment.yaml").read_text(encoding="utf-8"))
    for arm in experiment["matrix"]["skills"]["values"]:
        for skills in arm.values():
            for path in skills:
                check((ROOT / path / "SKILL.md").is_file(), f"missing skill: {path}")

    expected_cases = {f"g{n:02}-{side}" for n in CHANGES for side in ("defect", "control")}
    paths = sorted(ROOT.glob(experiment["evals"][0]))
    check({path.parent.name for path in paths} == expected_cases, "case list differs from matrix")
    check({path.name for path in (ROOT / "fixtures").iterdir()} == expected_cases, "unexpected fixture directory")
    files = {}
    yaml_count = 1
    for path in paths:
        name = path.parent.name
        definition = yaml.safe_load(path.read_text(encoding="utf-8"))
        yaml_count += 1
        fixture = ROOT / "fixtures" / name
        check(definition["name"] == name, f"wrong case name: {name}")
        check(definition["defaults"] == {"timeout": "10m", "runs": 2}, f"wrong defaults: {name}")
        stimulus, = definition["stimuli"]
        grader, = stimulus["graders"]
        check(stimulus["prompt"] == PROMPT + "\n", f"wrong prompt: {name}")
        check(grader["type"] == "prompt" and grader["config"]["scoring"] == "binary", f"wrong grader: {name}")
        content = {}
        for mapping in definition["agent_environment"]["files"]:
            src = (path.parent / mapping["src"]).resolve()
            dest = mapping["dest"]
            parts = PurePosixPath(dest)
            check(not parts.is_absolute() and ".." not in parts.parts and "\\" not in dest, f"invalid dest: {name}/{dest}")
            check(src.is_file() and src == (fixture / dest).resolve(), f"missing or incorrect src: {name}/{dest}")
            check(dest not in content and parts.name != "local.settings.json", f"invalid copy: {name}/{dest}")
            body = src.read_text(encoding="utf-8")
            hit = BANNED.search(dest) or BANNED.search(body)
            check(not hit, f"blinding leak in {name}/{dest}: {hit.group() if hit else ''}")
            content[dest] = src.read_bytes()
            if src.suffix == ".yaml":
                yaml.safe_load(body)
                yaml_count += 1
            elif dest.endswith(".agent.md"):
                check(body.startswith("---\n"), f"missing front matter: {name}/{dest}")
                yaml.safe_load(body.split("---\n", 2)[1])
                yaml_count += 1
            elif src.suffix == ".json":
                json.loads(body)
            elif src.suffix == ".py":
                ast.parse(body, filename=dest)
            elif src.suffix == ".csproj":
                ET.fromstring(body)
        actual = {p.relative_to(fixture).as_posix() for p in fixture.rglob("*") if p.is_file()}
        check(3 <= len(content) <= 7 and set(content) == actual, f"fixture inventory mismatch: {name}")
        files[name] = content

    for n, changed in CHANGES.items():
        left, right = (files[f"g{n:02}-{side}"] for side in ("defect", "control"))
        check(left.keys() == right.keys(), f"g{n:02} fixture paths differ")
        check({p for p in left if left[p] != right[p]} == changed, f"g{n:02} has unexpected file differences")

    print(f"PASS: {len(paths)} case YAML files, {yaml_count} YAML documents total including front matter")
    print(f"PASS: {sum(map(len, files.values()))} src paths and destinations; every fixture file is listed once")
    print("PASS: 9 matched fixture pairs; only the expected files differ")
    print("PASS: no banned words in fixture destinations or contents; no local.settings.json")
    print("PASS: fixture Python syntax, JSON, and project XML parse")


if __name__ == "__main__":
    main()
