import type { JsonStateFile } from '../state/JsonStateFile';
import type { ConversationFolderAnswer } from '../../shared/machineConversation';

/**
 * The person's answer for each folder (CON-203, CON-234): may a conversation there load the
 * folder's own settings, hooks and MCP servers, where its harness's CLI does not already trust
 * it? Kept in Consola's own `folder-answers.json`, never in a CLI's trust file, by the folder's
 * real path (links followed, as the machine host's question names it), and sent with every open
 * in that folder.
 */
export interface FolderAnswersStateFile {
  version: 1;
  folders: Record<string, ConversationFolderAnswer>;
}

const isAnswer = (value: unknown): value is ConversationFolderAnswer =>
  value === 'yes' || value === 'no';

export class FolderAnswerStore {
  private readonly folders = new Map<string, ConversationFolderAnswer>();

  constructor(private readonly file: JsonStateFile<FolderAnswersStateFile>) {}

  /**
   * Reads the file, skipping anything malformed. Never fatal: a lost file costs a question per
   * folder again, which is what a folder never answered asks anyway.
   */
  public load(): void {
    let stored: { folders?: unknown } | null;
    try {
      stored = this.file.read();
    } catch {
      return;
    }
    const folders = stored?.folders;
    if (typeof folders !== 'object' || folders === null || Array.isArray(folders)) return;
    for (const [folder, answer] of Object.entries(folders)) {
      if (folder.startsWith('/') && isAnswer(answer)) this.folders.set(folder, answer);
    }
  }

  /** The answer for a folder's real path, if the person gave one. */
  public get(realPath: string): ConversationFolderAnswer | undefined {
    return this.folders.get(realPath);
  }

  /** Records the answer for a folder's real path, and writes it now. */
  public set(realPath: string, answer: ConversationFolderAnswer): void {
    this.folders.set(realPath, answer);
    this.file.write({ version: 1, folders: Object.fromEntries(this.folders) });
  }
}
