import Link from "next/link";
import { BookIcon, IconButton, Logo } from "./brand";
import { ConnectButton } from "./wallet";

/** Light app chrome shared by /create and /vaults. */
export function Shell({ children }: { children: React.ReactNode }) {
  return (
    <main className="flex min-h-dvh flex-col overflow-x-hidden bg-canvas text-ink">
      <header className="flex h-12 items-center justify-between gap-3 px-4 pt-9 sm:pt-10">
        <Logo />
        <nav className="flex items-center gap-2">
          <Link href="/vaults" className="rounded-full px-3 py-2.5 text-sm text-black/70 hover:text-black">Vaults</Link>
          <Link href="/create" className="rounded-full px-3 py-2.5 text-sm text-black/70 hover:text-black">Create</Link>
          <IconButton href="/docs" label="Docs"><BookIcon /></IconButton>
          <ConnectButton />
        </nav>
      </header>
      <div className="mx-auto w-full max-w-3xl flex-1 px-4 pt-10 pb-16">{children}</div>
      <footer className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 px-4 pb-8 text-sm text-black/50">
        <span>Devnet only · not audited</span><span aria-hidden>·</span><span>Data by CoinGecko API</span>
        <Link href="/docs#trust" className="opacity-80 hover:opacity-100">Trust assumptions</Link>
      </footer>
    </main>
  );
}
