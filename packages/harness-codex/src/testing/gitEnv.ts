import * as HostProcess from "@consola/harness-core/server/HostProcess";
import { unsetInheritedGitRepositoryEnv } from "@consola/harness-testing/gitRepositoryEnv";

// A test run started from `git bisect run`, `git rebase --exec` or a hook inherits GIT_DIR. Every git
// command a test or the code under test starts would then write into that repository.
for (const name of Object.keys(
  unsetInheritedGitRepositoryEnv(process.env, HostProcess.Platform.defaultValue()),
)) {
  delete process.env[name];
}
