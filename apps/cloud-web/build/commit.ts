/**
 * The commit a build is of, which the page's source link names (AGPL §13, `src/domain/source.ts`).
 *
 * `CONSOLA_COMMIT`, when the build is handed one, is that commit, and it must be a whole commit
 * id: a Docker build has no `.git` to ask, so `apps/cloud-web/Dockerfile` hands the commit in, and
 * refuses to build without one. Otherwise git is asked for its HEAD (`head`), and with no git
 * either the commit is empty, and the link names the repository itself.
 */
export const COMMIT_ID = /^[0-9a-f]{40}$/;

export function commitOf(env: Readonly<Record<string, string | undefined>>, head: () => string) {
  const given = env.CONSOLA_COMMIT?.trim() ?? '';
  if (given === '') return head();
  if (!COMMIT_ID.test(given)) {
    throw new Error(
      'CONSOLA_COMMIT must be the whole id of the commit the build is of: 40 lowercase hexadecimal characters, as `git rev-parse HEAD` prints it.',
    );
  }
  return given;
}
