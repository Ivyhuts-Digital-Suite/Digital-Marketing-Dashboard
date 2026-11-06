import { FREE_EMAIL_DOMAINS } from './constants';

/**
 * Company identifiers. A domain is the strongest company identifier (unique per
 * organization); names are only used to flag possible duplicates, never to merge.
 */

/** "https://www.Example.co.uk/about?x" → "example.co.uk". Returns null when not a hostname. */
export function normalizeDomain(input: string | null | undefined): string | null {
  if (!input) return null;
  let value = input.trim().toLowerCase();
  if (!value) return null;
  value = value.replace(/^[a-z][a-z0-9+.-]*:\/\//, '').replace(/^[^@/]*@/, '');
  value = value.split(/[/?#]/)[0]!.replace(/:\d+$/, '').replace(/\.$/, '').replace(/^www\./, '');
  if (value.length > 253 || !/^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(value)) return null;
  return value;
}

/** The company domain implied by an email address, or null for free mailbox providers. */
export function companyDomainFromEmail(email: string | null | undefined): string | null {
  const at = email?.lastIndexOf('@') ?? -1;
  if (!email || at < 0) return null;
  const domain = normalizeDomain(email.slice(at + 1));
  return domain && !FREE_EMAIL_DOMAINS.has(domain) ? domain : null;
}

const LEGAL_SUFFIXES = /\b(incorporated|inc|corporation|corp|company|co|limited|ltd|llc|llp|plc|gmbh|ag|sa|sas|srl|bv|nv|pty|pvt|private|oy|ab|as|kk)\b/g;

/** "Acme, Inc." and "ACME Inc" → "acme". Used for possible-duplicate hints only. */
export function normalizeCompanyName(name: string | null | undefined): string | null {
  if (!name) return null;
  const value = name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(LEGAL_SUFFIXES, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return value || null;
}

/** Display name for a person from parts (never empty when any part exists). */
export function personDisplayName(parts: { firstName?: string | null; lastName?: string | null; email?: string | null }): string {
  const name = [parts.firstName, parts.lastName].filter(Boolean).join(' ').trim();
  return name || parts.email || 'Unnamed contact';
}
