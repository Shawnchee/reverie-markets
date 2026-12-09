import Link from "next/link";
import { BookIcon, ChainIcon, IconButton, Logo, PROGRAM_ID, explorerAddr } from "@/components/brand";
import { VaultCard } from "@/components/vault-card";

export default function Home() {
  return (
    <main className="flex min-h-dvh flex-col overflow-x-hidden bg-canvas text-ink">
      <header className="flex h-12 items-center justify-between px-4 pt-9 sm:pt-10">
        <Logo />
        <nav className="flex gap-2.5">
          <IconButton href="/docs" label="Docs"><BookIcon /></IconButton>
          <IconButton href={explorerAddr(PROGRAM_ID)} label="Program on Solana Explorer (devnet)" external><ChainIcon /></IconButton>
        </nav>
      </header>

      <section className="flex flex-1 flex-col items-center px-4 pt-8 sm:pt-6">
        <h1 className="text-center font-serif text-[40px] leading-[1.1] sm:text-[64px] lg:text-[72px]">
          Any Token Can Have<br />An Options Market.
        </h1>
        <p className="mt-4 max-w-md text-center text-[15px] leading-relaxed text-black/60 sm:text-base">
          Paste a mint, get a permissionless option-selling vault. Depositors can earn premium where a limit order
          earns nothing, and can lose when the price falls through the strike. Priced and settled with CoinGecko data.
        </p>

        <div className="relative mt-8 flex justify-center sm:mt-10">
          <div className="glow animate-glow-in pointer-events-none absolute top-1/2 left-1/2 size-[720px] -translate-x-1/2 -translate-y-1/2 rounded-full">
            <div className="glow animate-breathe size-full rounded-full" />
          </div>
          <div className="animate-blur-in relative">
            <VaultCard />
          </div>
        </div>

        <div className="relative mt-10 flex gap-1.5 rounded-full bg-white p-1.5 shadow-[0_8px_30px_-12px_rgba(0,0,0,0.18)]">
          <Link href="/create" className="rounded-full bg-black/5 px-5 py-3 text-[15px] transition-transform hover:scale-105 sm:px-7 sm:text-base">
            Create<span className="hidden sm:inline"> a</span> vault
          </Link>
          <Link href="/vaults" className="rounded-full bg-black/5 px-5 py-3 text-[15px] transition-transform hover:scale-105 sm:px-7 sm:text-base">
            <span className="hidden sm:inline">See live vaults</span><span className="sm:hidden">Vaults</span>
          </Link>
        </div>
      </section>

      <footer className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 px-4 pt-14 pb-8 text-sm text-black/50">
        <span>Devnet only · not audited</span>
        <span aria-hidden>·</span>
        <span>Data by CoinGecko API</span>
        <Link href="/docs" className="opacity-80 transition-opacity hover:opacity-100">Docs</Link>
        <Link href="/docs#trust" className="opacity-80 transition-opacity hover:opacity-100">Trust assumptions</Link>
      </footer>
    </main>
  );
}
