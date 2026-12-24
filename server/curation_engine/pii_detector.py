"""Heuristic & regex PII detection and masking shared across Prism Python modules."""

from __future__ import annotations

import re
from typing import Any

EMAIL_RE = re.compile(r"^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$")
SSN_RE = re.compile(r"^\d{3}-\d{2}-\d{4}$")
IBAN_RE = re.compile(r"^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$")
IPV4_RE = re.compile(r"^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$")
PHONE_FORMATTED_RE = re.compile(
    r"^(?:\+\d{1,3}[\s.-]?)?(?:\(\d{2,4}\)[\s.-]?|\d{2,4}[\s.-])\d{3,4}[\s.-]\d{3,4}$"
)
ISO_DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}")

COL_NAME_PATTERNS: list[tuple[str, re.Pattern[str]]] = [
    ("email", re.compile(r"(^|[_\s.-])(e[-_]?mail|email_addr|contact_email)($|[_\s.-])", re.I)),
    ("ssn", re.compile(r"(^|[_\s.-])(ssn|social_security|national_id|tax_id)($|[_\s.-])", re.I)),
    ("credit_card", re.compile(r"(^|[_\s.-])(credit_card|card_num|card_number|cc_num|pan)($|[_\s.-])", re.I)),
    ("iban", re.compile(r"(^|[_\s.-])(iban|bank_account|routing_num)($|[_\s.-])", re.I)),
    ("phone", re.compile(r"(^|[_\s.-])(phone|mobile|cell|telephone|tel|fax|contact_number)($|[_\s.-])", re.I)),
    ("ip_address", re.compile(r"(^|[_\s.-])(ip_addr|ip_address|client_ip|remote_ip)($|[_\s.-])", re.I)),
]


def _luhn_valid(digits: str) -> bool:
    if not digits.isdigit() or not (13 <= len(digits) <= 19):
        return False
    total = 0
    reverse_digits = digits[::-1]
    for i, ch in enumerate(reverse_digits):
        n = int(ch)
        if i % 2 == 1:
            n *= 2
            if n > 9:
                n -= 9
        total += n
    return total % 10 == 0


def _is_valid_ipv4(val: str) -> bool:
    m = IPV4_RE.match(val)
    if not m:
        return False
    return all(0 <= int(g) <= 255 for g in m.groups())


def detect_pii_type(col_name: str, sample_values: list[Any]) -> str | None:
    """Returns a PiiType string if column name or sample values indicate PII, else None."""
    name = (col_name or "").strip()
    for pii_type, pat in COL_NAME_PATTERNS:
        if pat.search(name):
            return pii_type

    str_vals = [str(v).strip() for v in sample_values if v is not None and str(v).strip()]
    if not str_vals:
        return None

    threshold = max(1, (len(str_vals) + 1) // 2)  # >= 50% of non-null samples match

    email_hits = sum(1 for s in str_vals if EMAIL_RE.match(s))
    if email_hits >= threshold:
        return "email"

    ssn_hits = sum(1 for s in str_vals if SSN_RE.match(s))
    if ssn_hits >= threshold:
        return "ssn"

    cc_hits = 0
    for s in str_vals:
        if re.match(r"^[\d\s-]+$", s):
            digits = re.sub(r"[\s-]+", "", s)
            if _luhn_valid(digits):
                cc_hits += 1
    if cc_hits >= threshold:
        return "credit_card"

    iban_hits = sum(1 for s in str_vals if IBAN_RE.match(s.replace(" ", "").upper()))
    if iban_hits >= threshold:
        return "iban"

    ip_hits = sum(1 for s in str_vals if _is_valid_ipv4(s))
    if ip_hits >= threshold:
        return "ip_address"

    phone_hits = sum(
        1 for s in str_vals if not ISO_DATE_RE.match(s) and PHONE_FORMATTED_RE.match(s)
    )
    if phone_hits >= threshold:
        return "phone"

    return None


def mask_pii_value(value: Any, pii_type: str | None) -> Any:
    if value is None:
        return None
    s = str(value).strip()
    if not s:
        return s

    if pii_type == "email" and "@" in s:
        local, domain = s.split("@", 1)
        prefix = local[:1] if local else "*"
        return f"{prefix}***@{domain}"

    if pii_type == "ssn":
        digits = re.sub(r"\D", "", s)
        return f"***-**-{digits[-4:]}" if len(digits) >= 4 else "***-**-****"

    if pii_type == "credit_card":
        digits = re.sub(r"\D", "", s)
        return f"****-****-****-{digits[-4:]}" if len(digits) >= 4 else "****-****-****-****"

    if pii_type == "phone":
        digits = re.sub(r"\D", "", s)
        return f"***-***-{digits[-4:]}" if len(digits) >= 4 else "***-***-****"

    if pii_type == "iban":
        clean = s.replace(" ", "")
        return f"{clean[:2]}**...{clean[-4:]}" if len(clean) >= 6 else "****"

    if pii_type == "ip_address":
        parts = s.split(".")
        return f"{parts[0]}.{parts[1]}.***.***" if len(parts) == 4 else "***.***.***.***"

    return "[REDACTED_PII]"
