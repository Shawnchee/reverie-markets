import Link from "next/link";

/** Our own mark: a crescent over a strike line (a "reverie" over a level). */
export function Mark({ className = "size-7" }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" fill="none" className={className} aria-hidden>
      <path d="M20.5 5.5a11 11 0 1 0 6 14.2A8.5 8.5 0 0 1 20.5 5.5Z" stroke="currentColor" strokeWidth="2.2" strokeLinejoin="round" />
      <path d="M3 23.5h26" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeDasharray="2.5 3" />
    </svg>
  );
}

export function Logo({ dark = false }: { dark?: boolean }) {
  return (
    <Link href="/" className={`flex items-center gap-2 ${dark ? "text-white" : "text-ink"}`}>
      <Mark />
      <span className="hidden text-2xl font-medium tracking-tight sm:inline">Reverie</span>
    </Link>
  );
}

export function IconButton({ href, label, children, dark = false, external = false }: { href: string; label: string; children: React.ReactNode; dark?: boolean; external?: boolean }) {
  const cls = `grid size-10 place-items-center rounded-full transition-colors sm:size-12 ${dark ? "bg-white/5 text-white hover:bg-white/10" : "bg-black/5 text-ink hover:bg-black/8"}`;
  return external ? (
    <a href={href} aria-label={label} title={label} className={cls} target="_blank" rel="noreferrer">{children}</a>
  ) : (
    <Link href={href} aria-label={label} title={label} className={cls}>{children}</Link>
  );
}

export const BookIcon = () => (
  <svg viewBox="0 0 24 24" className="size-5" fill="currentColor" aria-hidden>
    <path d="M6 2h11a2 2 0 0 1 2 2v14H7a1 1 0 0 0 0 2h12v2H7a3 3 0 0 1-3-3V4a2 2 0 0 1 2-2Zm2 4v2h8V6H8Zm0 4v2h6v-2H8Z" />
  </svg>
);

export const ChainIcon = () => (
  <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden>
    <path d="M4 20V10M10 20V4M16 20v-7M22 20H2" />
  </svg>
);

export const PROGRAM_ID = "4qM52KdJ7AamDSfwAcYsjJqF6fguizDFJvxENdxGAUU4";
export const explorerAddr = (a: string) => `https://explorer.solana.com/address/${a}?cluster=devnet`;
