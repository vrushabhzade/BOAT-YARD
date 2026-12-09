// Non-blocking banner for a failed save (Req 23.6). Play continues below it.

export type SaveBannerProps = { text: string | null };

export function SaveBanner({ text }: SaveBannerProps) {
  if (text === null) return null;
  return (
    <p
      role="status"
      className="rounded-lg border-2 border-[#a86b32] bg-[#fff4e0] px-3 py-2 text-base font-semibold text-[#2b2118]"
    >
      {text}
    </p>
  );
}
