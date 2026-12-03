# Membership lifecycle

A user can simultaneously hold a founding_patron and founding_member grant. Check Community::Honor kind, active interval and owner under a row lock. A cached badge can outlive revocation in the same request.

Test a grant revoked between selection and posting with two actual PostgreSQL connections. The eligibility audit should link the grant and policy revision; never delete earlier issued credits as a side effect of revocation.
