from unittest.mock import MagicMock

import pytest
from fastapi import Response

from app import main


@pytest.mark.parametrize(
    "revision, status",
    [
        ("0049", 200),
        ("0048", 503),
        ("0047", 503),
        ("0046", 503),
        ("0045", 503),
        ("0041", 503),
        ("0040", 503),
        ("0034", 503),
        ("0033", 503),
        ("0032", 503),
        ("0027", 503),
        ("0026", 503),
        ("0025", 503),
        ("0024", 503),
        ("0023", 503),
        ("0022", 503),
        ("0021", 503),
        ("0020", 503),
        ("0019", 503),
        ("0015", 503),
        (None, 503),
    ],
)
def test_readiness_requires_current_migrations(monkeypatch, revision, status):
    engine = MagicMock()
    result = engine.connect.return_value.__enter__.return_value.execute.return_value
    result.scalars.return_value = [revision] if revision else []
    monkeypatch.setattr(main, "engine", engine)
    response = Response()
    payload = main.readyz(response)
    assert response.status_code == status
    assert payload["status"] == ("ready" if status == 200 else "not_ready")


def test_readiness_does_not_leak_database_errors(monkeypatch):
    engine = MagicMock()
    engine.connect.side_effect = RuntimeError("database credentials must remain private")
    monkeypatch.setattr(main, "engine", engine)
    response = Response()
    assert main.readyz(response) == {"service": "api", "status": "not_ready"}
    assert response.status_code == 503
