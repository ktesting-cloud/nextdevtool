const MASK = '[masked]';

/** Formats that belong to one kind of credential. The first group stays, so the reader sees what it is. */
const KNOWN = [
  /\b((?:sk|rk|pk)[-_](?:live|test|proj|ant|or)[-_])[\w-]{12,}/g,
  /\b(sk-)[\w-]{20,}/g,
  /\b(whsec_|re_|npm_|glpat-|gh[pousr]_|github_pat_|xox[abeoprs]-|SG\.)[\w.-]{16,}/g,
  /\b(AKIA|ASIA)[0-9A-Z]{16}\b/g,
  /\b(AIza)[\w-]{35}/g,
  /\b(eyJ)[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,}/g,
  /(\b[a-z][a-z\d+.-]*:\/\/[^\s:/@'"`]*:)[^\s:/@'"`${}]{3,}(?=@)/gi,
];
/** A long string next to a name such as `apiSecret` or `DB_PASSWORD`. */
const NAMED = /((?:secret|password|passwd|private_?key|api_?key|access_?key|token|credential)\w*['"`]?\]?!?\)?\s*(?:\?\?|\|\||[:=])\s*(['"`]))([^\s'"`]{12,})(?=\2)/gi;
/** The fallback of an env variable with such a name is a credential even when it is made of words. */
const FALLBACK = /(\benv\s*(?:\.\s*|\[\s*['"`])\w*(?:secret|password|passwd|private_?key|api_?key|access_?key|token|credential)\w*(?:['"`]\s*\])?\s*(?:\?\?|\|\|)\s*(['"`]))(?!\/|\w+:\/\/)([^\s'"`$]{6,})(?=\2)/gi;
const PRIVATE_KEY = /(-----BEGIN [A-Z ]*PRIVATE KEY-----)([^]*?)(?=-----END|$)/g;

/** Hide the value of credentials written into the source. Line breaks stay, so line numbers still fit. */
export function maskSecrets(text: string): string {
  let result = text.replace(PRIVATE_KEY, (_, start: string, body: string) => `${start}${body.replace(/[^\n\\]{16,}/g, MASK)}`);
  for (const pattern of KNOWN) result = result.replace(pattern, `$1${MASK}`);
  result = result.replace(FALLBACK, `$1${MASK}`);
  return result.replace(NAMED, (whole, start: string, _quote: string, value: string) => looksRandom(value) ? `${start}${MASK}` : whole);
}

/** Letters mixed with digits, and not a path, a URL, a template or words joined by separators. */
function looksRandom(value: string): boolean {
  if (/\$\{|^[/.#]|:\/\/|\[masked\]/.test(value)) return false;
  return /\d/.test(value) && /[a-z]/i.test(value) && value.split(/[-_.:/]/).some((part) => part.length >= 8 && /\d/.test(part));
}
