/**
 * The usage windows a Cursor plan reports, in the order a view shows them: their ids (the fields
 * of the plan usage Cursor's account API answers), labels and descriptions. The server reads
 * them to build the usage limits (`server/usageLimits.ts`); a view reads them, through `./client`,
 * to name and order the windows it shows.
 */
export const CURSOR_USAGE_WINDOWS = [
  {
    id: 'totalPercentUsed',
    label: 'Overall',
    description: 'All usage on your plan this billing cycle.',
  },
  {
    id: 'autoPercentUsed',
    label: 'Cursor Models',
    description: 'Grok, Composer, and Auto use this allowance.',
  },
  {
    id: 'apiPercentUsed',
    label: 'Other Models',
    description: 'Usage allowance for third-party models such as Claude, GPT, and Gemini.',
  },
] as const;
