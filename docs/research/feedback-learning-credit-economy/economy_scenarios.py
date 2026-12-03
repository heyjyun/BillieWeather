"""Offline sensitivity model; JSON scenarios on stdin or the built-in illustrative assumptions."""
import json
import sys

DEFAULTS = [
    dict(name="structured pilot", submissions=100, validated=20, units_per_validation=30, redeemed=150, reviewer_minutes=120, provider_cost_micros=0, successful_tasks=0),
    dict(name="review bottleneck", submissions=240, validated=12, units_per_validation=30, redeemed=60, reviewer_minutes=240, provider_cost_micros=0, successful_tasks=0),
    dict(name="higher redemption", submissions=100, validated=20, units_per_validation=30, redeemed=480, reviewer_minutes=120, provider_cost_micros=90000, successful_tasks=15),
]

def evaluate(row):
    for key in DEFAULTS[0].keys() - {"name"}:
        if type(row[key]) is not int or row[key] < 0:
            raise ValueError(f"invalid {key}")
    issued = row["validated"] * row["units_per_validation"]
    if row["validated"] > row["submissions"] or row["redeemed"] > issued:
        raise ValueError("inconsistent scenario")
    def rate(total, denominator):
        return round(total / denominator, 3) if denominator else None
    return dict(scenario=row["name"], issued_units=issued, outstanding_units=issued-row["redeemed"],
                validation_rate=rate(row["validated"], row["submissions"]),
                minutes_per_validation=rate(row["reviewer_minutes"], row["validated"]),
                provider_cost_micros_per_success=rate(row["provider_cost_micros"], row["successful_tasks"]))

if __name__ == "__main__":
    data = sys.stdin.read().strip()
    for scenario in json.loads(data) if data else DEFAULTS:
        print(json.dumps(evaluate(scenario)))
