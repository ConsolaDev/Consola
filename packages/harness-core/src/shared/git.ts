import { foldLatinDiacritics } from './path.ts';
import type { BranchNamingOptions } from '../settings.ts';
import { trimEndMatching, trimMatching } from './textScan.ts';

export function sanitizeBranchFragment(raw: string): string {
  const normalized = trimMatching(
    foldLatinDiacritics(raw).trim().toLowerCase().replaceAll(/['"`]/g, ''),
    /[./\s_-]/,
  );

  const branchFragment = trimEndMatching(
    trimMatching(
      normalized
        .replaceAll(/[^a-z0-9/_-]+/g, '-')
        .replaceAll(/\/+/g, '/')
        .replaceAll(/-+/g, '-'),
      /[./_-]/,
    ).slice(0, 64),
    /[./_-]/,
  );

  return branchFragment.length > 0 ? branchFragment : 'update';
}

export function formatGeneratedBranchName(raw: string, naming?: BranchNamingOptions): string {
  if (naming?.mode === 'custom') return raw.trim();
  const branch = sanitizeBranchFragment(raw);
  if (naming?.mode !== 'static') return branch;
  const prefix = naming.prefix
    .split('/')
    .map((part) =>
      trimMatching(part.replaceAll(/[^a-zA-Z0-9_-]+/g, '-').replaceAll(/-+/g, '-'), /-/),
    )
    .filter(Boolean)
    .join('/');
  return prefix ? `${prefix}/${branch}` : branch;
}

export function sanitizeFeatureBranchName(raw: string): string {
  const sanitized = sanitizeBranchFragment(raw);
  return sanitized.includes('/') ? sanitized : `feature/${sanitized}`;
}
