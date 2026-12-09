// Shared Tailwind class strings for screen controls. Every button is at
// least 44 × 44 CSS px (Req 22.3) with 16 px text (Req 22.4).

export const BUTTON =
  'min-h-11 min-w-11 rounded-lg border-2 px-3 text-base font-semibold transition-colors focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-[#1d5f99] disabled:cursor-not-allowed';
export const IDLE =
  'border-[#a86b32] bg-[#fffaf0] text-[#2b2118] hover:bg-[#fff4e0]';
export const ACTIVE = 'border-[#1d5f99] bg-[#1d5f99] text-[#fffaf0]';
export const PRIMARY =
  'border-[#1d5f99] bg-[#1d5f99] text-lg text-[#fffaf0] hover:bg-[#174d7c]';

/** Page container shared by every screen. */
export const SCREEN =
  'mx-auto flex w-full max-w-[640px] flex-col gap-3 pb-4 text-base text-[#2b2118]';
