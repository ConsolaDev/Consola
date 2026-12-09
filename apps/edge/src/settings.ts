/**
 * The Worker's settings: the variables and the secret the deploy uploads with each version
 * (`scripts/deploy.mjs`), read once per isolate. A missing or malformed one is named, with what
 * is wrong with it, and never with its value.
 */

/** Every setting, by the name the deploy gives it. */
export const SETTING_NAMES = [
  'PUBLIC_URL',
  'RELAY_URL',
  'SESSION_GATEWAY_URL',
  'SANDBOX_LINKS_URL',
  'API_ORIGIN',
  'RELAY_ORIGIN',
  'GATEWAY_ORIGIN',
  'EDGE_ISSUER',
  'EDGE_SUBJECT',
  'EDGE_KEY_ID',
  'EDGE_JWT_AUDIENCE',
  'EDGE_STS_AUDIENCE',
  'EDGE_SERVICE_ACCOUNT',
  'EDGE_ID_TOKEN_AUDIENCE',
  'EDGE_PRIVATE_KEY',
] as const;

export type SettingName = (typeof SETTING_NAMES)[number];

/** The settings as the runtime hands them: text, or nothing where the deploy set none. */
export type RawSettings = Readonly<Partial<Record<SettingName, string>>>;

export type Settings = {
  /** The web app's and the API's host (`PUBLIC_URL`). */
  publicHost: string;
  /** The relay's public host (`RELAY_URL`). */
  relayHost: string;
  /** What follows a session's label in its host (`SESSION_GATEWAY_URL`), such as `.consola.dev`. */
  sessionSuffix: string;
  /** What follows a sandbox link's label in its host (`SANDBOX_LINKS_URL`). */
  linkSuffix: string;
  /** The Cloud Run services' origins, which no caller sees. */
  apiOrigin: string;
  relayOrigin: string;
  gatewayOrigin: string;
  /** What Google is shown to mint an ID token, each as written (Google compares them exactly). */
  google: {
    issuer: string;
    subject: string;
    keyId: string;
    jwtAudience: string;
    stsAudience: string;
    serviceAccount: string;
    idTokenAudience: string;
  };
  /** The PEM of the edge's own P-256 key, which Google holds the public half of. */
  privateKeyPem: string;
};

export type SettingProblem = { setting: SettingName | 'ASSETS'; problem: string };

export type SettingsResult =
  | { ok: true; settings: Settings }
  | { ok: false; problems: SettingProblem[] };

/** A header's value, a claim or an id: printable ASCII with no space. */
const TOKEN_LIKE = /^[\x21-\x7e]+$/;

/** One DNS label, as a host name writes it. */
const LABEL = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';

/** A host name of two labels or more, in lowercase, with no port. */
const HOST_NAME = new RegExp(`^(?:${LABEL}\\.)+${LABEL}$`);

/** Where Google's security token service is told the token is for: a workload identity provider. */
const STS_AUDIENCE =
  /^\/\/iam\.googleapis\.com\/projects\/\d+\/locations\/global\/workloadIdentityPools\/[a-z0-9-]+\/providers\/[a-z0-9-]+$/;

/** A Google service account's address. It goes into a path as it is, so it holds nothing else. */
const SERVICE_ACCOUNT = /^[a-z0-9][a-z0-9-]*@[a-z0-9][a-z0-9.-]*\.gserviceaccount\.com$/;

const PEM_BEGIN = '-----BEGIN PRIVATE KEY-----';
const PEM_END = '-----END PRIVATE KEY-----';

/** Whether `value` is a PKCS#8 PEM: its markers around base64, read with no backtracking. */
function isPkcs8Pem(value: string): boolean {
  if (!value.startsWith(PEM_BEGIN) || !value.endsWith(PEM_END)) return false;
  const body = value.slice(PEM_BEGIN.length, -PEM_END.length).replaceAll(/\s/g, '');
  return /^[A-Za-z0-9+/]+={0,2}$/.test(body);
}

/** An https URL with no credentials, query or fragment, or null. */
function httpsUrl(value: string): URL | null {
  if (/[?#\s]/.test(value)) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username !== '' || url.password !== '') return null;
  return url;
}

/** The origin `value` names, when it names one and nothing more (a slash at its end is fine). */
function httpsOrigin(value: string): URL | null {
  const url = httpsUrl(value);
  return url !== null && url.pathname === '/' && HOST_NAME.test(url.hostname) ? url : null;
}

/**
 * What follows `{placeholder}` in a template such as `https://{session}.consola.dev`: the whole
 * first label is the placeholder, and the rest a host name with no port or path.
 */
function suffixOf(value: string, placeholder: string): string | null {
  const prefix = `https://${placeholder}.`;
  if (!value.startsWith(prefix)) return null;
  const rest = value.slice(prefix.length).replace(/\/$/, '');
  return HOST_NAME.test(rest) ? `.${rest}` : null;
}

/** Reads every setting from the Worker's environment, naming each one that is wrong. */
export function readSettings(env: RawSettings): SettingsResult {
  const problems: SettingProblem[] = [];
  const raw = (setting: SettingName): string | null => {
    const value = env[setting];
    if (typeof value !== 'string' || value.trim() === '') {
      problems.push({ setting, problem: 'missing' });
      return null;
    }
    return value.trim();
  };
  const read = <T>(setting: SettingName, parse: (value: string) => T | null, problem: string) => {
    const value = raw(setting);
    if (value === null) return null;
    const parsed = parse(value);
    if (parsed === null) problems.push({ setting, problem });
    return parsed;
  };
  const host = (setting: SettingName) =>
    read(
      setting,
      (v) => httpsOrigin(v)?.host ?? null,
      'must be an https origin, such as https://app.consola.dev',
    );
  const origin = (setting: SettingName) =>
    read(setting, (v) => httpsOrigin(v)?.origin ?? null, 'must be an https origin, with no path');
  const suffix = (setting: SettingName, placeholder: string) =>
    read(
      setting,
      (v) => suffixOf(v, placeholder),
      `must be https://${placeholder}. and a host name`,
    );
  const tokenLike = (setting: SettingName) =>
    read(setting, (v) => (TOKEN_LIKE.test(v) ? v : null), 'must be printable, with no spaces');
  const matching = (setting: SettingName, pattern: RegExp, problem: string) =>
    read(setting, (v) => (pattern.test(v) ? v : null), problem);

  const publicHost = host('PUBLIC_URL');
  const relayHost = host('RELAY_URL');
  const sessionSuffix = suffix('SESSION_GATEWAY_URL', '{session}');
  const linkSuffix = suffix('SANDBOX_LINKS_URL', '{link}');
  const apiOrigin = origin('API_ORIGIN');
  const relayOrigin = origin('RELAY_ORIGIN');
  const gatewayOrigin = origin('GATEWAY_ORIGIN');
  const issuer = read('EDGE_ISSUER', (v) => (httpsUrl(v) ? v : null), 'must be an https URL');
  const subject = tokenLike('EDGE_SUBJECT');
  const keyId = tokenLike('EDGE_KEY_ID');
  const jwtAudience = read(
    'EDGE_JWT_AUDIENCE',
    (v) => (httpsUrl(v) ? v : null),
    'must be an https URL',
  );
  const stsAudience = matching(
    'EDGE_STS_AUDIENCE',
    STS_AUDIENCE,
    'must be a workload identity provider, //iam.googleapis.com/projects/…/providers/…',
  );
  const serviceAccount = matching(
    'EDGE_SERVICE_ACCOUNT',
    SERVICE_ACCOUNT,
    "must be a service account's address",
  );
  const idTokenAudience = tokenLike('EDGE_ID_TOKEN_AUDIENCE');
  const privateKeyPem = read(
    'EDGE_PRIVATE_KEY',
    (v) => (isPkcs8Pem(v) ? v : null),
    'must be a PKCS#8 PEM (-----BEGIN PRIVATE KEY-----)',
  );

  if (publicHost !== null && publicHost === relayHost) {
    problems.push({ setting: 'RELAY_URL', problem: 'must name another host than PUBLIC_URL' });
  }
  if (
    problems.length > 0 ||
    publicHost === null ||
    relayHost === null ||
    sessionSuffix === null ||
    linkSuffix === null ||
    apiOrigin === null ||
    relayOrigin === null ||
    gatewayOrigin === null ||
    issuer === null ||
    subject === null ||
    keyId === null ||
    jwtAudience === null ||
    stsAudience === null ||
    serviceAccount === null ||
    idTokenAudience === null ||
    privateKeyPem === null
  ) {
    return { ok: false, problems };
  }
  return {
    ok: true,
    settings: {
      publicHost,
      relayHost,
      sessionSuffix,
      linkSuffix,
      apiOrigin,
      relayOrigin,
      gatewayOrigin,
      google: {
        issuer,
        subject,
        keyId,
        jwtAudience,
        stsAudience,
        serviceAccount,
        idTokenAudience,
      },
      privateKeyPem,
    },
  };
}
