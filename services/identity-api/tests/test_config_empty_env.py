"""A blank value in .env (the copied .env.example leaves PWNED_CHECK= empty) means unset, not an invalid bool."""
from identity_api.config import Settings


def test_blank_env_values_are_treated_as_unset(tmp_path, monkeypatch):
    env_file = tmp_path / ".env"
    env_file.write_text("PWNED_CHECK=                # empty = default\nMAIL_FROM=\nDATABASE_URL=postgresql://x/y\n")
    monkeypatch.delenv("PWNED_CHECK", raising=False)
    monkeypatch.delenv("MAIL_FROM", raising=False)
    settings = Settings(_env_file=env_file)
    assert settings.pwned_check is None
    assert settings.mail_from == ""


def test_blank_process_env_value_is_treated_as_unset(monkeypatch):
    monkeypatch.setenv("PWNED_CHECK", "")
    assert Settings(_env_file=None, database_url="postgresql://x/y").pwned_check is None
    monkeypatch.setenv("PWNED_CHECK", "1")
    assert Settings(_env_file=None, database_url="postgresql://x/y").pwned_check is True
