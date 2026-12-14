"""DV-06: the production box never serves the open posture, and never serves the docs.

Locked properties:
- ``ai_require_internal_token`` on + no token (unset or empty) -> Settings() refuses to build,
  with a message that names the setting;
- on + a token -> builds; off (the default) -> the open posture is still allowed (local, CI);
- ``ai_api_docs_enabled`` false -> /docs, /redoc and /openapi.json are not mounted, while
  ``app.openapi()`` still builds the schema in-process;
- the production overlay hardcodes both, so no env value can relax them;
- the boot log names the armed real-call tasks.
"""

from __future__ import annotations

import importlib
import logging
from collections.abc import Iterator
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

import app.config as app_config
from app.config import Settings
from app.llm_input_policy import log_real_call_posture

TOKEN = "test-service-token-0123456789abcdef"
REPO_ROOT = Path(__file__).resolve().parents[3]


class TestTokenRequired:
    def test_required_without_a_token_refuses_to_build(self) -> None:
        with pytest.raises(ValidationError) as caught:
            Settings(ai_require_internal_token=True)
        assert "AI_REQUIRE_INTERNAL_TOKEN" in str(caught.value)

    def test_required_with_an_EMPTY_token_refuses_too(self) -> None:
        """Empty means unset (#858), so the compose pass-through of a missing secret fails."""
        with pytest.raises(ValidationError):
            Settings(ai_require_internal_token=True, ai_internal_token="")

    def test_required_with_a_token_builds(self) -> None:
        settings = Settings(ai_require_internal_token=True, ai_internal_token=TOKEN)
        assert settings.ai_internal_token == TOKEN

    def test_not_required_by_default_so_local_and_CI_keep_the_open_posture(self) -> None:
        settings = Settings()
        assert settings.ai_require_internal_token is False
        assert settings.ai_internal_token is None


@pytest.fixture
def docs_off(monkeypatch: pytest.MonkeyPatch) -> Iterator[object]:
    """Rebuild app.main with the docs switched off; restore the default module after."""
    import app.main as main_module

    prior = app_config._settings
    monkeypatch.setenv("AI_API_DOCS_ENABLED", "false")
    app_config._settings = None
    try:
        yield importlib.reload(main_module).app
    finally:
        monkeypatch.delenv("AI_API_DOCS_ENABLED", raising=False)
        app_config._settings = prior
        importlib.reload(main_module)


class TestDocs:
    def test_docs_are_served_by_default(self) -> None:
        from app.main import app

        client = TestClient(app)
        assert client.get("/openapi.json").status_code == 200
        assert client.get("/docs").status_code == 200

    def test_docs_off_mounts_none_of_the_three_routes(self, docs_off) -> None:
        client = TestClient(docs_off)
        for path in ("/docs", "/redoc", "/openapi.json"):
            assert client.get(path).status_code == 404, path
        # The schema still builds in-process for tests and tooling.
        assert "/health" in docs_off.openapi()["paths"]


class TestProductionOverlay:
    def test_the_production_overlay_hardcodes_both_settings(self) -> None:
        text = (REPO_ROOT / "docker-compose.staging.yml").read_text(encoding="utf-8")
        assert 'AI_REQUIRE_INTERNAL_TOKEN: "true"' in text
        assert 'AI_API_DOCS_ENABLED: "false"' in text
        # Never an overridable default.
        assert "${AI_REQUIRE_INTERNAL_TOKEN" not in text
        assert "${AI_API_DOCS_ENABLED" not in text


class TestRealCallPostureLog:
    def test_the_boot_log_names_the_armed_tasks(self, caplog: pytest.LogCaptureFixture) -> None:
        settings = Settings(
            ai_real_call_tasks="resume_generation, profiling_chat_turn",
            ai_real_call_tasks_deny="resume_generation",
        )
        with caplog.at_level(logging.INFO):
            log_real_call_posture(settings)
        record = next(r for r in caplog.records if r.getMessage() == "real-call posture")
        extra = record.__dict__["extra"]
        assert extra["real_call_tasks"] == ["profiling_chat_turn", "resume_generation"]
        assert extra["real_call_tasks_deny"] == ["resume_generation"]
        assert extra["real_calls_enabled"] is settings.real_calls_enabled
