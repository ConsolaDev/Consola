/**
 * A made-up git token in the shape of GitHub's stateless installation tokens, every app's since
 * 2026-11-30: `ghs_<app id>_<JWT>`, base64url parts joined by dots, 520 characters here (GitHub
 * documents no maximum). Never a real token. `label` makes each one distinct and is readable in
 * its payload, so a failing test says which token it saw.
 */
export function madeUpGitToken(label: string): string {
  const header = Buffer.from('{"alg":"RS256","typ":"JWT"}').toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({ iss: '1234567', sub: `installation-${label}`, note: 'made up for tests' }),
  ).toString('base64url');
  const head = `ghs_1234567_${header}.${payload}.`;
  const signature = 'FakeSignatureForConsolaTests-0123456789_'.repeat(13);
  return `${head}${signature.slice(0, Math.max(16, 520 - head.length))}`;
}
