"""Short-lived, single-use sign-in assertions for "Sign in with Google" in the apps.

The apps' session tokens are issued only by Rails (ClientApi::SessionToken). After this service has
verified a Google identity for an account, it signs a JWT that Rails exchanges, once, for a normal app
session at `POST /api/client/v1/session/google`. Rails holds only the Ed25519 public key, so it can
verify an assertion but never mint one.

Claims: iss (this service's public origin), aud "billieweather-client-session", sub (users.id),
google_uid, email, env (IDENTITY_ENV), iat, exp = iat + 60, jti (random, single use in Rails), binding
(how the Google flow was bound to the device: loopback / app / browser, or legacy for the unbound flow).
Each environment has its own key pair and `env` claim, so a Development assertion is refused by
Production even if the keys were ever mixed up.
"""
from __future__ import annotations

import hashlib
import secrets
import time

import jwt
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

AUDIENCE = "billieweather-client-session"
REAUTH_AUDIENCE = "billieweather-reauth"
LIFETIME_SECONDS = 60
ALGORITHM = "EdDSA"


class AssertionKeyError(ValueError):
    pass


def load_private_key(pem: str) -> Ed25519PrivateKey:
    """PKCS#8 PEM (block label "PRIVATE KEY") holding an Ed25519 key. Escaped newlines are accepted."""
    text = pem.strip().replace("\\n", "\n")
    try:
        key = serialization.load_pem_private_key(text.encode(), password=None)
    except (ValueError, TypeError):
        raise AssertionKeyError("GOOGLE_ASSERTION_PRIVATE_KEY is not an unencrypted PKCS#8 PEM key") from None
    if not isinstance(key, Ed25519PrivateKey):
        raise AssertionKeyError("GOOGLE_ASSERTION_PRIVATE_KEY must be an Ed25519 key")
    return key


def key_id(key: Ed25519PrivateKey) -> str:
    """Public, non-secret identifier of the key pair (SHA-256 of the SPKI DER, first 16 hex chars)."""
    der = key.public_key().public_bytes(serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo)
    return hashlib.sha256(der).hexdigest()[:16]


class AssertionSigner:
    def __init__(self, key: Ed25519PrivateKey, issuer: str, environment: str, clock=time.time):  # noqa: ANN001
        self._key = key
        self._kid = key_id(key)
        self.issuer = issuer
        self.environment = environment
        self.clock = clock

    def __repr__(self) -> str:  # never shows the key
        return f"AssertionSigner(kid={self._kid}, env={self.environment})"

    def sign(self, *, user_id: int, google_uid: str, email: str, binding: str | None = None,
             purpose: str | None = None) -> dict:
        now = int(self.clock())
        claims = {"iss": self.issuer, "aud": AUDIENCE, "sub": str(user_id), "google_uid": google_uid, "email": email,
                  "env": self.environment, "iat": now, "exp": now + LIFETIME_SECONDS, "jti": secrets.token_urlsafe(24)}
        if purpose is not None:
            claims.update(aud=REAUTH_AUDIENCE, purpose=purpose)
        if binding:
            claims["binding"] = binding  # how the flow was bound to the device (google.py: loopback / app / browser / legacy)
        token = jwt.encode(claims, self._key, algorithm=ALGORITHM, headers={"kid": self._kid, "typ": "JWT"})
        return {"assertion": token, "assertion_expires_at": claims["exp"]}
