import { useRef, useEffect, useLayoutEffect, useCallback, useMemo } from 'react';
import { CheckCircle2 } from 'lucide-react';
import { useGitStatusStore } from '../../stores/gitStatusStore';
import { useGitReviewStore } from '../../stores/gitReviewStore';
import { GitReviewFileSection } from './GitReviewFileSection';
import type { GitFileStatus } from '../../types/electron';

interface GitReviewDiffListProps {
  rootPath: string;
}

/** What the person does in the list to move it themselves: the list then stays where they put it. */
const PERSON_MOVES = ['wheel', 'touchmove', 'pointerdown', 'keydown', 'focusin'] as const;

/**
 * Every changed file's diff, one under another.
 *
 * A file asked for (the sidebar, the palette, an edit's Open in Changes) is expanded by the asker
 * and brought here to the top of the view (`scrollToFile`). Diffs load after that, so the list
 * grows above and under it: the file's header is held at the top through every change of height,
 * until the person moves the list, or presses or types in it. It holds while the tab is hidden
 * too, so a file asked for from elsewhere is there when the tab is shown.
 */
export function GitReviewDiffList({ rootPath }: GitReviewDiffListProps) {
  const fileRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const listRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  /** The file whose header is held at the top of the view, if any. */
  const heldFile = useRef<string | null>(null);
  const hasAutoExpandedRef = useRef(false);

  const fileStatuses = useGitStatusStore((state) => state.fileStatuses);
  const scrollToFile = useGitReviewStore((state) => state.scrollToFile);
  const setScrollToFile = useGitReviewStore((state) => state.setScrollToFile);
  const expandFiles = useGitReviewStore((state) => state.expandFiles);

  // Memoize sorted files array to prevent recalculation on every render
  const files = useMemo(() => {
    const result: Array<{ path: string; status: GitFileStatus }> = [];
    fileStatuses.forEach((status, path) => {
      result.push({ path, status });
    });
    // Sort: staged first, then alphabetically by path
    return result.sort((a, b) => {
      if (a.status === 'staged' && b.status !== 'staged') return -1;
      if (a.status !== 'staged' && b.status === 'staged') return 1;
      return a.path.localeCompare(b.path);
    });
  }, [fileStatuses]);

  // Auto-expand first 3 files only once when files are loaded
  useEffect(() => {
    if (hasAutoExpandedRef.current || files.length === 0) return;
    hasAutoExpandedRef.current = true;
    const first3 = files.slice(0, 3).map((f) => f.path);
    expandFiles(first3);
  }, [files, expandFiles]);

  const hold = useCallback(() => {
    const list = listRef.current;
    const element = heldFile.current === null ? undefined : fileRefs.current.get(heldFile.current);
    if (!list || !element) return;
    list.scrollTop += element.getBoundingClientRect().top - list.getBoundingClientRect().top;
  }, []);

  // The height of what is listed, or of the view, changed: a diff loaded, the panel was resized,
  // the tab was shown. And what is listed changed: a file was approved, so it moved.
  const listed = files.length > 0;
  useEffect(() => {
    const list = listRef.current;
    const content = contentRef.current;
    if (!listed || !list || !content) return;
    const observer = new ResizeObserver(hold);
    observer.observe(list);
    observer.observe(content);
    const letGo = () => {
      heldFile.current = null;
    };
    for (const move of PERSON_MOVES) list.addEventListener(move, letGo, { passive: true });
    return () => {
      observer.disconnect();
      for (const move of PERSON_MOVES) list.removeEventListener(move, letGo);
    };
  }, [listed, hold]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the files are what it runs after, not what it reads
  useLayoutEffect(hold, [files, hold]);

  useEffect(() => {
    if (!scrollToFile || !listRef.current) return;
    const element = fileRefs.current.get(scrollToFile);
    if (element) {
      heldFile.current = scrollToFile;
      hold();
      element.classList.add('highlight');
      setTimeout(() => element.classList.remove('highlight'), 1000);
    }
    setScrollToFile(null);
  }, [scrollToFile, setScrollToFile, hold]);

  const setSectionRef = useCallback((filePath: string) => {
    return (el: HTMLDivElement | null) => {
      if (el) {
        fileRefs.current.set(filePath, el);
      } else {
        fileRefs.current.delete(filePath);
      }
    };
  }, []);

  if (files.length === 0) {
    return (
      <div className="git-review-diff-list-empty">
        <CheckCircle2
          size={48}
          strokeWidth={1.5}
          style={{ opacity: 0.3, marginBottom: 'var(--space-4)' }}
        />
        <p>No changes to review</p>
        <p>Your working directory is clean</p>
      </div>
    );
  }

  // Focusable, though never by Tab: a click on the diff's text focuses the
  // list, so the keys scroll it, and Escape still reaches the review.
  return (
    <div className="git-review-diff-list" ref={listRef} tabIndex={-1}>
      <div ref={contentRef}>
        {files.map(({ path, status }) => (
          <GitReviewFileSection
            key={path}
            rootPath={rootPath}
            filePath={path}
            status={status}
            sectionRef={setSectionRef(path)}
          />
        ))}
      </div>
    </div>
  );
}
