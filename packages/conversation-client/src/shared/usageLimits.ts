/**
 * The composer's `/usage-limits` command: t3's `isUsageLimitsCommand`, from `shared`'s
 * `usageLimits.ts`, copied; the rest of that file reads and words the providers' usage reports
 * (harness-core's `shared/usageLimits` holds the part the harnesses need).
 */

export function isUsageLimitsCommand(prompt: string): boolean {
  return prompt.trim().toLowerCase() === "/usage-limits";
}
