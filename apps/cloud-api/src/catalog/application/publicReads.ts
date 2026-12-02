import type { FoldersAnswer, PublicRepositoryReader, ReadAsAnyone } from './ports.js';

/*
 * The one way an answer of GitHub becomes one the catalog keeps. The catalog's reader takes no
 * credential, and each answer of its reads of folders is copied here and recorded, so the store
 * can ask whether what it is handed is one: a value any other code made, an answer read with a
 * workspace's token above all, never is, whatever its type says.
 */

const answeredForAnyone = new WeakSet<object>();

/** Whether a value is an answer `readsAsAnyone` made: a read with no credential. */
export function isReadAsAnyone(value: unknown): boolean {
  return typeof value === 'object' && value !== null && answeredForAnyone.has(value);
}

/** The reader, with each answer of its reads of folders recorded as read with no credential. */
export type AnyoneReader = {
  resolve: PublicRepositoryReader['resolve'];
  readFolders(
    ...asked: Parameters<PublicRepositoryReader['readFolders']>
  ): Promise<ReadAsAnyone<FoldersAnswer>>;
};

export function readsAsAnyone(reader: PublicRepositoryReader): AnyoneReader {
  return {
    resolve: (repository, ref) => reader.resolve(repository, ref),
    async readFolders(repository, sha, folders) {
      // A copy of this module's own: no object anything else holds is ever recorded.
      const answer: FoldersAnswer = { ...(await reader.readFolders(repository, sha, folders)) };
      answeredForAnyone.add(answer);
      return answer as ReadAsAnyone<FoldersAnswer>;
    },
  };
}
