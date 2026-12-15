export function containsPrivateMaterial(text: string): boolean {
  return /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{30,}|sb_secret_[A-Za-z0-9_-]{16,})\b/.test(text)
    || /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/.test(text)
    || /service[_-]?role[_-]?key\s*[:=]\s*["'][^"'\s]{20,}/i.test(text);
}
