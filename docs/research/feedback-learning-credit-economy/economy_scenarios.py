"""Offline sensitivity model. Supply JSON on stdin or run the illustrative scenarios."""
import json
import sys

PILOT = dict(name="structured pilot", submissions=100, validated=20, units_per_validation=30,
             redeemed=150, reviewer_minutes=120, provider_cost_micros=0, successful_tasks=0)
POLICY_EXAMPLE = dict(PILOT, review_cost_micros=120000, invalidly_rewarded=2,
                      provider_cost_micros=90000, successful_tasks=15,
                      provider_cost_by_tier_micros={"S0": 0, "S1": 10000, "S2": 50000, "S3": 30000})
DEFAULTS = [
    PILOT,
    dict(PILOT, name="review bottleneck", submissions=240, validated=12, redeemed=60, reviewer_minutes=240),
    dict(PILOT, name="higher redemption", redeemed=480, provider_cost_micros=90000, successful_tasks=15),
    dict(POLICY_EXAMPLE, name="uncapped, no expiry"),
    dict(POLICY_EXAMPLE, name="window cap", issuance_cap_units=420),
    dict(POLICY_EXAMPLE, name="window cap and grant expiry", issuance_cap_units=420, expired_units=120),
]


def units(value, field):
    if type(value) is not int or value < 0:
        raise ValueError(f"invalid {field}")
    return value


def rate(total, denominator):
    return round(total / denominator, 3) if total is not None and denominator else None


def evaluate(row):
    for key in ("submissions", "validated", "units_per_validation", "redeemed", "reviewer_minutes", "successful_tasks"):
        units(row[key], key)
    gross = row["validated"] * row["units_per_validation"]
    issued = min(gross, units(row.get("issuance_cap_units", gross), "issuance_cap_units"))
    expired = units(row.get("expired_units", 0), "expired_units")
    invalid = units(row.get("invalidly_rewarded", 0), "invalidly_rewarded")
    useful = row["validated"] - invalid
    outstanding = issued - row["redeemed"] - expired
    if row["validated"] > row["submissions"] or useful < 0 or outstanding < 0:
        raise ValueError("inconsistent scenario")

    provider = row.get("provider_cost_micros")
    if provider is not None:
        units(provider, "provider_cost_micros")
    tiers = row.get("provider_cost_by_tier_micros")
    if tiers is not None:
        if not isinstance(tiers, dict) or set(tiers) != {"S0", "S1", "S2", "S3"} or tiers["S0"] != 0:
            raise ValueError("expected S0 through S3, with zero external cost for S0")
        estimates = [units(value, tier) for tier, value in tiers.items() if value is not None]
        if len(estimates) == len(tiers):
            if provider is not None and provider != sum(estimates):
                raise ValueError("tier costs disagree with the provider total")
            provider = sum(estimates)
    review = row.get("review_cost_micros")
    if review is not None:
        units(review, "review_cost_micros")
    combined_cost = review + provider if review is not None and provider is not None else None
    return dict(scenario=row["name"], issued_units=issued, capped_units=gross-issued, redeemed_units=row["redeemed"],
                expired_units=expired, outstanding_units=outstanding, useful_validations=useful, invalidly_rewarded=invalid,
                validation_rate=rate(row["validated"], row["submissions"]),
                minutes_per_validation=rate(row["reviewer_minutes"], row["validated"]),
                provider_cost_micros_per_success=rate(provider, row["successful_tasks"]),
                provider_cost_by_tier_micros=tiers, cost_micros_per_useful_validation=rate(combined_cost, useful))


if __name__ == "__main__":
    data = sys.stdin.read().strip()
    for scenario in json.loads(data) if data else DEFAULTS:
        print(json.dumps(evaluate(scenario)))
