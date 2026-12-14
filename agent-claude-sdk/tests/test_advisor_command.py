"""`/advisor` is a command in the thread, not a column or a live session.

The harness replays the thread on every turn, so the last valid command in the history is the
state: `/advisor opus` makes the next session open with that advisor, `/advisor off` clears it, and
an unknown value is answered in the conversation with the options. `/tide-report` and every other
slash text still go to the model.
"""

import json
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest

from test_slash_text_reaches_model import (  # noqa: F401  (pytest fixtures)
    REPLY,
    _run,
    app,
    messages_api,
)

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from src.advisor import (
    advisor_command,
    advisor_from_thread,
    advisor_reply,
    advisor_settings_file,
)


def message(role, text, message_id="m"):
    return SimpleNamespace(id=message_id, role=role, content=text)


def wire(role, text, message_id="m"):
    return {"id": message_id, "role": role, "content": text}


def body(thread_id, run_id, messages):
    return {
        "threadId": thread_id,
        "runId": run_id,
        "state": {},
        "messages": messages,
        "tools": [],
        "context": [],
        "forwardedProps": {},
    }


@pytest.fixture
def advisor_dir(monkeypatch, tmp_path):
    path = tmp_path / "advisors"
    monkeypatch.setenv("OPENBOT_ADVISOR_DIR", str(path))
    return path


def test_only_the_exact_advisor_command_is_a_command():
    assert advisor_command(message("user", "/advisor opus")).kind == "set"
    assert advisor_command(message("user", "  /advisor OFF  ")).kind == "off"
    assert advisor_command(message("user", "/advisor xyz")).kind == "invalid"
    assert advisor_command(message("user", "/advisor")).kind == "invalid"
    assert advisor_command(message("user", "/advisorbot opus")) is None
    assert advisor_command(message("user", "/tide-report faróis")) is None
    assert advisor_command(message("assistant", "/advisor opus")) is None


def test_the_last_valid_command_wins_and_invalid_ones_do_not_change_it():
    thread = [
        message("user", "/advisor opus"),
        message("assistant", "Conselheiro: Opus, a partir daqui."),
        message("user", "Qual é o plano?"),
        message("user", "/advisor xyz"),
        message("assistant", "Não conheço esse conselheiro."),
    ]
    assert advisor_from_thread(thread) == "opus"
    assert advisor_from_thread([*thread, message("user", "/advisor off")]) is None
    assert advisor_reply(advisor_command(message("user", "/advisor sonnet"))) == (
        "Conselheiro: Sonnet, a partir daqui."
    )
    assert advisor_reply(advisor_command(message("user", "/advisor off"))) == (
        "Conselheiro desligado."
    )


def test_the_settings_file_keeps_keys_it_does_not_own(tmp_path):
    existing = tmp_path / "existing.json"
    existing.write_text(json.dumps({"permissions": {"allow": ["Bash"]}}))
    path = advisor_settings_file("thread", "fable", str(existing))
    assert json.loads(Path(path).read_text()) == {
        "permissions": {"allow": ["Bash"]},
        "advisorModel": "fable",
    }


def test_the_command_turn_answers_without_asking_the_model(
    app, messages_api, advisor_dir
):  # noqa: F811
    _, asked = messages_api
    answer = _run(
        app,
        "/",
        body("adv-1", "run-adv-1", [wire("user", "/advisor opus", "u1")]),
    )
    assert answer == "Conselheiro: Opus, a partir daqui."
    assert asked == []


def test_the_next_turn_opens_the_session_with_the_advisor(
    app, messages_api, advisor_dir
):  # noqa: F811
    _, asked = messages_api
    answer = _run(
        app,
        "/",
        body(
            "adv-2",
            "run-adv-2",
            [
                wire("user", "/advisor opus", "u1"),
                wire("assistant", "Conselheiro: Opus, a partir daqui.", "a1"),
                wire("user", "Qual é o plano?", "u2"),
            ],
        ),
    )
    assert answer == REPLY
    files = list(advisor_dir.glob("openbot-advisor-*.json"))
    assert len(files) == 1
    assert json.loads(files[0].read_text()) == {"advisorModel": "opus"}
    request = json.dumps(asked[-1]["messages"])
    assert "plano" in request
    assert "/advisor opus" not in request


def test_off_answers_and_clears_the_choice(app, messages_api, advisor_dir):  # noqa: F811
    _, asked = messages_api
    answer = _run(
        app,
        "/",
        body(
            "adv-3",
            "run-adv-3",
            [
                wire("user", "/advisor opus", "u1"),
                wire("assistant", "Conselheiro: Opus, a partir daqui.", "a1"),
                wire("user", "/advisor off", "u2"),
            ],
        ),
    )
    assert answer == "Conselheiro desligado."
    assert asked == []
    assert advisor_from_thread(
        [
            message("user", "/advisor opus"),
            message("user", "/advisor off"),
        ]
    ) is None


def test_an_unknown_advisor_lists_the_options_without_the_model(
    app, messages_api, advisor_dir
):  # noqa: F811
    _, asked = messages_api
    answer = _run(
        app,
        "/",
        body("adv-4", "run-adv-4", [wire("user", "/advisor xyz", "u1")]),
    )
    assert "Use /advisor opus, /advisor sonnet, /advisor fable ou /advisor off." in answer
    assert asked == []
