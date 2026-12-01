"""The Cloud Run Rails image must carry every executable the application shells out to at runtime.

Regression (2026-12-01): Finance::Fx::Providers::Http runs `curl`, but the runtime stage installed only
ca-certificates, libpq5 and libvips42, so Production could never fetch an exchange rate.
"""
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parents[2]
DOCKERFILE = ROOT / "ops/cloud-run/rails.Dockerfile"


def runtime_packages():
    text = DOCKERFILE.read_text()
    # The final image is built FROM base; the build stage's packages are not in it.
    base = text.split("FROM base AS build")[0]
    packages = set()
    for command in re.findall(r"apt-get install([^&]*)", base.replace("\\\n", " ")):
        packages.update(word for word in command.split() if not word.startswith("-"))
    return packages


def test_final_stage_derives_from_base():
    stages = re.findall(r"^FROM (\S+)", DOCKERFILE.read_text(), re.M)
    assert stages[-1] == "base"


def test_runtime_has_curl_because_fx_providers_shell_out_to_it():
    providers = (ROOT / "app/services/finance/fx/providers.rb").read_text()
    assert 'Open3.capture2("curl"' in providers
    assert "curl" in runtime_packages()


def test_runtime_keeps_existing_libraries():
    assert {"ca-certificates", "libpq5", "libvips42"} <= runtime_packages()
