import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
import receivables_sweep_job  # noqa: E402
import scheduled_jobs  # noqa: E402
from test_scheduled_jobs import RAILS  # noqa: E402


def test_renders_the_receivables_sweep_rake_task_from_the_live_rails_service(tmp_path, capsys):
    service = tmp_path / "rails.json"
    service.write_text(json.dumps(RAILS))
    assert receivables_sweep_job.main([str(service)]) == 0
    job = json.loads(capsys.readouterr().out)
    text = json.dumps(job)
    assert "finance:receivables_sweep" in text
    assert "billie:release:check" in text
    assert "billie-prod-rails-database-url" in text  # same numbered secret as the service
    assert "gcsfuse" not in text  # no uploads bucket


def test_the_existing_tasks_are_unchanged():
    assert scheduled_jobs.TASKS["fx"]["args"][-1] == "finance:fx_sync_batch"
    assert {"fx", "identity-retention"} <= set(scheduled_jobs.TASKS)
