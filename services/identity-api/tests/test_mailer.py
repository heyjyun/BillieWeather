"""Postmark delivery: success needs Postmark's own confirmation; transient failures retry; permanent ones don't."""
import json
import logging

import httpx
import pytest

from identity_api.mailer import (MailError, MailRejected, Message, PostmarkMailer, existing_account_message, verification_message,
                                 format_sender)

LINK = "https://billieweather.com/users/verify-email#token=SyntheticTokenSyntheticTokenSyntheticToken1"
MESSAGE = Message(to="person@example.org", subject="Verify your email", text="https://billieweather.com/users/verify-email#token=x", html="<p>link</p>", kind="signup_link")


def mailer_with(responses: list):
    calls: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        result = responses.pop(0)
        if isinstance(result, Exception):
            raise result
        return result

    client = httpx.Client(transport=httpx.MockTransport(handler))
    return PostmarkMailer("server-token", "BillieWeather <hi@example.com>", client=client, sleep=lambda _: None), calls


def ok():
    return httpx.Response(200, json={"ErrorCode": 0, "Message": "OK", "MessageID": "b7bc2f4a-e38e-4336-af7d-e6c392c2f817"})


def test_accepted_message_is_sent_once_with_the_token_header():
    mailer, calls = mailer_with([ok()])
    mailer.send(MESSAGE)
    assert len(calls) == 1 and calls[0].headers["X-Postmark-Server-Token"] == "server-token"


def test_transient_failures_are_retried():
    mailer, calls = mailer_with([httpx.Response(503), httpx.ConnectError("down"), ok()])
    mailer.send(MESSAGE)
    assert len(calls) == 3


def test_persistent_outage_raises_mail_error():
    mailer, calls = mailer_with([httpx.Response(500)] * 3)
    with pytest.raises(MailError) as error:
        mailer.send(MESSAGE)
    assert not isinstance(error.value, MailRejected) and len(calls) == 3


@pytest.mark.parametrize("code", [300, 406])
def test_recipient_rejection_is_permanent_and_not_retried(code):
    mailer, calls = mailer_with([httpx.Response(422, json={"ErrorCode": code, "Message": "rejected"})])
    with pytest.raises(MailRejected):
        mailer.send(MESSAGE)
    assert len(calls) == 1


@pytest.mark.parametrize("response", [
    httpx.Response(401, json={"ErrorCode": 10, "Message": "bad token"}),
    httpx.Response(422, json={"ErrorCode": 400, "Message": "sender signature not confirmed"}),
    httpx.Response(200, json={"ErrorCode": 0}),  # no MessageID: not a confirmed hand-off
    httpx.Response(200, text="not json"),
])
def test_configuration_errors_and_unconfirmed_results_fail_without_retry(response):
    mailer, calls = mailer_with([response])
    with pytest.raises(MailError) as error:
        mailer.send(MESSAGE)
    assert not isinstance(error.value, MailRejected) and len(calls) == 1


def test_payload_has_text_and_html_bodies_on_the_transactional_stream_without_tracking():
    mailer, calls = mailer_with([ok()])
    mailer.send(verification_message("person@example.org", LINK, 24, "es"))
    payload = json.loads(calls[0].content)
    assert payload["From"] == "BillieWeather <hi@example.com>" and payload["To"] == "person@example.org"
    assert payload["Subject"] == "Verifica tu correo · BillieWeather"
    assert LINK in payload["TextBody"] and LINK in payload["HtmlBody"]
    assert payload["HtmlBody"].startswith("<!DOCTYPE html>") and 'lang="es"' in payload["HtmlBody"]
    assert payload["MessageStream"] == "outbound" and payload["TrackOpens"] is False and payload["TrackLinks"] == "None"
    assert payload["Tag"] == "identity-signup_link"


def test_existing_account_payload_is_tagged_and_has_both_bodies():
    mailer, calls = mailer_with([ok()])
    mailer.send(existing_account_message("person@example.org", "ko"))
    payload = json.loads(calls[0].content)
    assert payload["Tag"] == "identity-existing_account" and payload["TextBody"] and 'lang="ko"' in payload["HtmlBody"]


@pytest.mark.parametrize(("configured", "sent"), [
    ("noreply@billieweather.com", "BillieWeather <noreply@billieweather.com>"),
    ("  noreply@billieweather.com ", "BillieWeather <noreply@billieweather.com>"),
    ("<noreply@billieweather.com>", "BillieWeather <noreply@billieweather.com>"),
    ("Billie Support <help@billieweather.com>", "Billie Support <help@billieweather.com>"),
])
def test_bare_sender_gets_the_billieweather_display_name_and_a_named_one_is_kept(configured, sent):
    assert format_sender(configured) == sent
    assert PostmarkMailer("t", configured, client=httpx.Client(transport=httpx.MockTransport(lambda r: ok()))).sender == sent


def test_nothing_secret_or_personal_is_logged(caplog):
    caplog.set_level(logging.DEBUG)
    mailer, _ = mailer_with([httpx.Response(500), ok()])
    mailer.send(verification_message("person@example.org", LINK, 24, "en"))
    mailer, _ = mailer_with([httpx.Response(422, json={"ErrorCode": 406, "Message": "inactive"})])
    with pytest.raises(MailRejected):
        mailer.send(existing_account_message("person@example.org", "en"))
    for secret in (LINK, "SyntheticToken", "person@example.org", "server-token", "Verify your", "<html"):
        assert secret not in caplog.text
