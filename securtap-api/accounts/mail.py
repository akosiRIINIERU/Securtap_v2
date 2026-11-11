"""Sends the one-time codes for sign-up and password recovery.

EMAIL_PROVIDER picks how:
  brevo   - Brevo HTTPS API (works on Render's free plan, which blocks SMTP ports)
  smtp    - any SMTP server, e.g. Gmail with an app password (needs a paid Render plan)
  console - prints the email to the server log (local development and tests)
"""
import logging

import requests
from django.conf import settings
from django.core.mail import send_mail

logger = logging.getLogger(__name__)

BREVO_URL = "https://api.brevo.com/v3/smtp/email"


class EmailError(Exception):
    pass


def _content(code, purpose):
    app = settings.APP_NAME
    minutes = settings.EMAIL_CODE_MINUTES
    if purpose == "recovery":
        subject = f"{app} password reset code"
        intro = f"Use this code to reset your {app} password:"
        outro = "If you did not ask to reset your password, you can ignore this email."
    else:
        subject = f"Your {app} verification code"
        intro = f"Use this code to verify your {app} account:"
        outro = "If you did not create an account, you can ignore this email."

    text = f"{intro}\n\n{code}\n\nThe code expires in {minutes} minutes.\n\n{outro}"
    html = (
        f"<p>{intro}</p>"
        f'<p style="font-size:28px;font-weight:700;letter-spacing:6px">{code}</p>'
        f"<p>The code expires in {minutes} minutes.</p>"
        f'<p style="color:#666">{outro}</p>'
    )
    return subject, text, html


def send_code(email, code, purpose):
    subject, text, html = _content(code, purpose)
    provider = settings.EMAIL_PROVIDER

    if provider == "brevo":
        if not settings.BREVO_API_KEY or not settings.EMAIL_FROM_ADDRESS:
            raise EmailError("BREVO_API_KEY and EMAIL_FROM_ADDRESS must be set.")
        try:
            response = requests.post(
                BREVO_URL,
                headers={"api-key": settings.BREVO_API_KEY, "accept": "application/json"},
                json={
                    "sender": {"name": settings.EMAIL_FROM_NAME, "email": settings.EMAIL_FROM_ADDRESS},
                    "to": [{"email": email}],
                    "subject": subject,
                    "textContent": text,
                    "htmlContent": html,
                },
                timeout=settings.HTTP_TIMEOUT_EMAIL,
            )
        except requests.RequestException as error:
            raise EmailError(f"Could not reach Brevo: {error}") from error
        if response.status_code >= 300:
            raise EmailError(f"Brevo rejected the email (HTTP {response.status_code}): {response.text[:200]}")
        return

    if provider == "smtp":
        sender = f"{settings.EMAIL_FROM_NAME} <{settings.EMAIL_FROM_ADDRESS or settings.EMAIL_HOST_USER}>"
        try:
            send_mail(subject, text, sender, [email], html_message=html)
        except Exception as error:
            raise EmailError(f"SMTP send failed: {error}") from error
        return

    logger.warning("EMAIL (console) to=%s subject=%s\n%s", email, subject, text)
