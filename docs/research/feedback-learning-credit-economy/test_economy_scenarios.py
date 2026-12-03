"""Offline sensitivity checks with synthetic inputs, independent of commercial policy."""

import unittest

from economy_scenarios import evaluate


def scenario(**overrides):
    row = dict(name="illustration", submissions=12, validated=5, units_per_validation=11,
               redeemed=12, reviewer_minutes=20, provider_cost_micros=60, successful_tasks=3)
    return {**row, **overrides}


class EconomyScenariosTest(unittest.TestCase):
    def test_uncapped_original_inputs_remain_usable(self):
        result = evaluate(scenario())
        self.assertEqual(55, result["issued_units"])
        self.assertEqual(43, result["outstanding_units"])
        self.assertEqual(20, result["provider_cost_micros_per_success"])
        self.assertEqual(4, result["minutes_per_validation"])
        self.assertEqual(0, result["capped_units"])
        self.assertEqual(0, result["expired_units"])
        self.assertIsNone(result["cost_micros_per_useful_validation"])

    def test_cohort_cap_and_expired_units_conserve_the_issued_balance(self):
        row = scenario(issuance_cap_units=42, expired_units=7, invalidly_rewarded=2, review_cost_micros=15)
        result = evaluate(row)
        self.assertEqual(42, result["issued_units"])
        self.assertEqual(13, result["capped_units"])
        self.assertEqual(7, result["expired_units"])
        self.assertEqual(23, result["outstanding_units"])
        self.assertEqual(result["issued_units"], row["redeemed"] + result["expired_units"] + result["outstanding_units"])
        self.assertEqual(3, result["useful_validations"])
        self.assertEqual(25, result["cost_micros_per_useful_validation"])

    def test_zero_cost_differs_from_unknown_cost_and_an_empty_denominator(self):
        zero = evaluate(scenario(provider_cost_micros=0, review_cost_micros=0))
        self.assertEqual(0, zero["cost_micros_per_useful_validation"])
        unknown = evaluate(scenario(provider_cost_micros=None, review_cost_micros=0))
        self.assertIsNone(unknown["provider_cost_micros_per_success"])
        self.assertIsNone(unknown["cost_micros_per_useful_validation"])
        no_useful = evaluate(scenario(invalidly_rewarded=5, review_cost_micros=10))
        self.assertEqual(0, no_useful["useful_validations"])
        self.assertIsNone(no_useful["cost_micros_per_useful_validation"])

    def test_invalid_counts_cannot_create_spendable_or_expirable_units(self):
        invalid = [
            dict(issuance_cap_units=-1), dict(issuance_cap_units=True),
            dict(issuance_cap_units=11),  # below the 12 units already redeemed
            dict(issuance_cap_units=20, expired_units=9),  # only eight units remain
            dict(expired_units=-1), dict(expired_units=0.5),
            dict(invalidly_rewarded=6), dict(invalidly_rewarded=-1),
            dict(review_cost_micros=-1), dict(provider_cost_micros=-1),
        ]
        for changes in invalid:
            with self.subTest(changes=changes), self.assertRaises(ValueError):
                evaluate(scenario(**changes))


if __name__ == "__main__":
    unittest.main()
