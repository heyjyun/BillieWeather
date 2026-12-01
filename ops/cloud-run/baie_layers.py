"""Attach independent, rotatable Secret Manager volumes to a Cloud Run v2 template."""
import re

LAYERS = {"S1": ("GEMINI", ("decision",)), "S2": ("GEMINI", ("flash-lite",)), "S3": ("GEMINI", ("flash", "pro"))}


def attach(template, environment, specifications, *, allowed):
    seen = set()
    container = template["containers"][0]
    for value in specifications:
        parts = value.split(",")
        # Limits are optional administrative settings: omit them, or give 0, for "no limit".
        if len(parts) == 4:
            parts += ["0", "0", "0", "0"]
        if len(parts) != 8:
            raise ValueError("use --baie-layer TIER,FAMILY,MODEL,PROJECT[,RPM,MONTHLY_REQUESTS,TOKENS,COST_MICROS]")
        parts[4:] = [n or "0" for n in parts[4:]]
        tier, family, model, project = parts[:4]
        if tier not in allowed or tier in seen or family not in LAYERS[tier][1]:
            raise ValueError("BAIE tier or family is invalid or duplicated")
        if not re.fullmatch(r"[a-z0-9][a-z0-9._-]{0,119}", model):
            raise ValueError("supply the provider-confirmed model identifier")
        if project and not re.fullmatch(r"[a-z][a-z0-9-]{3,61}[a-z0-9]", project):
            raise ValueError("invalid Google project label")
        limits = parts[4:]
        if not all(n.isascii() and n.isdecimal() and 0 <= int(n) <= 2147483647 for n in limits) or int(limits[0]) > 1000000:
            raise ValueError("BAIE limits must be whole numbers from 0 (no limit) within the supported range")
        seen.add(tier)
        reference = f"BAIE_{tier}_{LAYERS[tier][0]}_API_KEY"
        volume = f"baie-{tier.lower()}"
        path = f"/secrets/{volume}"
        template.setdefault("volumes", []).append({"name": volume, "secret": {
            "secret": f"billie-{environment}-{reference.lower().replace('_', '-')}",
            "items": [{"version": "latest", "path": "key"}]}})
        container.setdefault("volumeMounts", []).append({"name": volume, "mountPath": path})
        namespace = "BILLIE_DEVELOPMENT_" if environment == "dev" else "BILLIE_PRODUCTION_"
        settings = {reference + "_FILE": path + "/key"}
        fields = ("FAMILY", "MODEL", "PROJECT", "REQUESTS_PER_MINUTE", "MONTHLY_REQUESTS", "MONTHLY_TOKENS", "MONTHLY_COST_MICROS")
        settings.update({f"BAIE_{tier}_{field}": arg for field, arg in zip(fields, parts[1:])})
        settings[f"BAIE_{tier}_ENABLED"] = "1"
        container["env"].extend({"name": namespace + key, "value": arg} for key, arg in settings.items())
    if seen:
        volume = "baie-key-registry"
        mount = "/secrets/baie-registry"
        template["volumes"].append({"name": volume, "secret": {"secret": f"billie-{environment}-baie-key-registry",
                                    "items": [{"version": "latest", "path": "registry.json"}]}})
        container["volumeMounts"].append({"name": volume, "mountPath": mount})
        container["env"].append({"name": namespace + "BAIE_KEY_REGISTRY_FILE", "value": mount + "/registry.json"})
