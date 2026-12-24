import type { PiiType } from '@prism/shared';

const EMAIL_RE = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;
const SSN_RE = /^\d{3}-\d{2}-\d{4}$/;
const IBAN_RE = /^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/;
const IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const PHONE_RE = /^(?:\+\d{1,3}[\s.-]?)?(?:\(\d{2,4}\)[\s.-]?|\d{2,4}[\s.-])\d{3,4}[\s.-]\d{3,4}$/;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}/;

const COL_NAME_PATTERNS: Array<[PiiType, RegExp]> = [
  ['email', /(^|[_\s.-])(e[-_]?mail|email_addr|contact_email)($|[_\s.-])/i],
  ['ssn', /(^|[_\s.-])(ssn|social_security|national_id|tax_id)($|[_\s.-])/i],
  ['credit_card', /(^|[_\s.-])(credit_card|card_num|card_number|cc_num|pan)($|[_\s.-])/i],
  ['iban', /(^|[_\s.-])(iban|bank_account|routing_num)($|[_\s.-])/i],
  ['phone', /(^|[_\s.-])(phone|mobile|cell|telephone|tel|fax|contact_number)($|[_\s.-])/i],
  ['ip_address', /(^|[_\s.-])(ip_addr|ip_address|client_ip|remote_ip)($|[_\s.-])/i],
];

function luhnValid(digits: string): boolean {
  if (!/^\d{13,19}$/.test(digits)) return false;
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let n = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
  }
  return sum % 10 === 0;
}

export function detectPiiTypeTs(colName: string, sampleValues: unknown[]): PiiType | null {
  for (const [piiType, re] of COL_NAME_PATTERNS) {
    if (re.test(colName.trim())) return piiType;
  }
  const strs = sampleValues
    .filter((v) => v !== null && v !== undefined && String(v).trim().length > 0)
    .map((v) => String(v).trim());
  if (strs.length === 0) return null;

  const threshold = Math.max(1, Math.ceil(strs.length / 2));
  if (strs.filter((s) => EMAIL_RE.test(s)).length >= threshold) return 'email';
  if (strs.filter((s) => SSN_RE.test(s)).length >= threshold) return 'ssn';
  if (
    strs.filter((s) => /^[\d\s-]+$/.test(s) && luhnValid(s.replace(/[\s-]+/g, ''))).length >=
    threshold
  ) {
    return 'credit_card';
  }
  if (strs.filter((s) => IBAN_RE.test(s.replace(/\s+/g, '').toUpperCase())).length >= threshold) {
    return 'iban';
  }
  if (
    strs.filter((s) => {
      const m = s.match(IPV4_RE);
      return Boolean(m && m.slice(1).every((o) => Number(o) <= 255));
    }).length >= threshold
  ) {
    return 'ip_address';
  }
  if (strs.filter((s) => !ISO_DATE_RE.test(s) && PHONE_RE.test(s)).length >= threshold) {
    return 'phone';
  }
  return null;
}

export function maskPiiValueTs(value: unknown, piiType?: PiiType | null): unknown {
  if (value === null || value === undefined) return value;
  const s = String(value).trim();
  if (!s) return s;

  if (piiType === 'email' && s.includes('@')) {
    const [local, domain] = s.split('@', 2);
    return `${local ? local[0] : '*'}***@${domain}`;
  }
  if (piiType === 'ssn') {
    const digits = s.replace(/\D/g, '');
    return digits.length >= 4 ? `***-**-${digits.slice(-4)}` : '***-**-****';
  }
  if (piiType === 'credit_card') {
    const digits = s.replace(/\D/g, '');
    return digits.length >= 4 ? `****-****-****-${digits.slice(-4)}` : '****-****-****-****';
  }
  if (piiType === 'phone') {
    const digits = s.replace(/\D/g, '');
    return digits.length >= 4 ? `***-***-${digits.slice(-4)}` : '***-***-****';
  }
  if (piiType === 'iban') {
    const clean = s.replace(/\s+/g, '');
    return clean.length >= 6 ? `${clean.slice(0, 2)}**...${clean.slice(-4)}` : '****';
  }
  if (piiType === 'ip_address') {
    const parts = s.split('.');
    return parts.length === 4 ? `${parts[0]}.${parts[1]}.***.***` : '***.***.***.***';
  }
  return '[REDACTED_PII]';
}
