import type { Metadata } from "next";
import { Logo, PROGRAM_ID, explorerAddr } from "@/components/brand";

export const metadata: Metadata = { title: "Reverie docs — permissionless options vaults" };

const TOC = [
  ["overview", "Overview"],
  ["architecture", "Architecture"],
  ["products", "Products"],
  ["lifecycle", "Epoch lifecycle"],
  ["create", "Create a vault"],
  ["sdk", "SDK"],
  ["program", "Program reference"],
  ["keeper", "Protocol keeper"],
  ["pricing", "Pricing"],
  ["coingecko", "CoinGecko endpoints"],
  ["trust", "Trust assumptions"],
  ["devnet", "Devnet addresses"],
] as const;

const H2 = ({ id, children }: { id: string; children: React.ReactNode }) => (
  <h2 id={id} className="scroll-mt-10 pt-16 text-2xl font-semibold first:pt-0">{children}</h2>
);
const P = ({ children }: { children: React.ReactNode }) => <p className="mt-4 text-white/85">{children}</p>;
const Code = ({ children }: { children: React.ReactNode }) => (
  <code className="rounded bg-white/8 px-1.5 py-0.5 font-mono text-[0.85em] text-white">{children}</code>
);
const Pre = ({ children }: { children: string }) => (
  <pre className="mt-4 overflow-x-auto rounded-2xl bg-white/[0.04] p-5 font-mono text-[13px] leading-6 text-white/85 ring-1 ring-white/8">{children}</pre>
);

function Table({ head, rows }: { head: string[]; rows: (string | React.ReactNode)[][] }) {
  return (
    <div className="mt-5 overflow-x-auto rounded-2xl ring-1 ring-white/10">
      <table className="w-full text-left text-[14px]">
        <thead className="bg-white/[0.04] text-white/60">
          <tr>{head.map((h) => <th key={h} className="px-4 py-2.5 font-medium">{h}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="border-t border-white/8 align-top">
              {r.map((c, j) => <td key={j} className="px-4 py-2.5 text-white/85">{c}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Box({ title, lines, tone = "plain" }: { title: string; lines: string[]; tone?: "plain" | "accent" | "ext" }) {
  const t = tone === "accent" ? "bg-[#1bfff0]/[0.07] ring-[#1bfff0]/30" : tone === "ext" ? "bg-white/[0.02] ring-white/10 ring-dashed" : "bg-white/[0.05] ring-white/12";
  return (
    <div className={`rounded-2xl p-4 ring-1 ${t}`}>
      <p className="font-medium">{title}</p>
      <ul className="mt-1.5 space-y-0.5 text-[13px] text-white/65">{lines.map((l) => <li key={l}>{l}</li>)}</ul>
    </div>
  );
}

const Arrow = ({ label }: { label: string }) => (
  <div className="flex items-center justify-center gap-2 py-1.5 text-[12px] text-white/50">
    <span className="h-5 w-px bg-white/25" />{label}
  </div>
);

function ArchitectureDiagram() {
  return (
    <div className="mt-6 rounded-3xl bg-white/[0.02] p-5 ring-1 ring-white/8 sm:p-7">
      <div className="grid gap-3 sm:grid-cols-3">
        <Box title="Anyone (creator)" lines={["init_vault(mint, product, preset)", "no powers after creation"]} />
        <Box title="Depositors" lines={["deposit / withdraw USDC", "between series only"]} />
        <Box title="Buyers" lines={["buy during the sale window", "claim after settle"]} />
      </div>
      <Arrow label="instructions" />
      <div className="rounded-2xl p-4 ring-1 ring-[#1bfff0]/30 bg-[#1bfff0]/[0.05]">
        <p className="font-medium">reverie_vault program <span className="font-normal text-white/50">(Anchor, devnet)</span></p>
        <div className="mt-3 grid gap-3 sm:grid-cols-4">
          <Box title="Config" lines={["[\"config\"]", "admin, keeper, usdc_mint"]} />
          <Box title="Vault ×N" lines={["[\"vault\", mint, product, nonce]", "params, epoch, shares"]} />
          <Box title="Series" lines={["[\"series\", vault, epoch]", "strikes, ask, sold, payout"]} />
          <Box title="Escrow" lines={["[\"escrow\", vault]", "payouts owed to buyers"]} />
        </div>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <Arrow label="CPI: deposit / withdraw" />
          <Box tone="ext" title="Jupiter Lend Earn (USDC)" lines={["collateral + premium earn interest", "shares counted in fTokens"]} />
        </div>
        <div>
          <Arrow label="open_series / settle (keeper only)" />
          <Box tone="accent" title="Protocol keeper (off-chain)" lines={["serves every eligible vault", "CoinGecko: mint lookup, spot, vol, settle price"]} />
        </div>
      </div>
    </div>
  );
}

export default function Docs() {
  return (
    <div className="min-h-dvh bg-night text-white">
      <header className="mx-auto flex max-w-7xl items-center justify-between px-6 pt-8 sm:px-10 lg:px-20">
        <Logo dark />
        <span className="rounded-full bg-white/5 px-3 py-1.5 text-xs text-white/60">Devnet · not audited</span>
      </header>

      <div className="mx-auto flex max-w-7xl gap-14 px-6 pt-14 pb-24 sm:px-10 lg:px-20">
        <aside className="hidden w-48 shrink-0 lg:block">
          <nav className="sticky top-10 space-y-1.5 text-sm">
            {TOC.map(([id, label]) => (
              <a key={id} href={`#${id}`} className="block text-white/50 transition-colors hover:text-white">{label}</a>
            ))}
          </nav>
        </aside>

        <article className="min-w-0 max-w-3xl flex-1 text-base leading-[26px]">
          <h1 className="font-serif text-5xl tracking-[1.2px]">Developer docs</h1>
          <p className="mt-4 text-white/60">Reverie: permissionless option-selling vaults on Solana. Data by CoinGecko API.</p>

          <H2 id="overview">Overview</H2>
          <P>
            Anyone can turn any token into an options vault. A creator picks a token by its mint, a product and a
            risk preset. Depositors put in USDC, which sits in Jupiter Lend and earns interest the whole time.
            Every epoch, one protocol keeper opens a cash-settled series on that token at the CoinGecko spot, buyers
            pay the ask, and at expiry the keeper settles at the CoinGecko hourly price. Depositors keep the premium
            when the option expires worthless and pay the buyer when it doesn&apos;t. It&apos;s an automated, premium-earning
            alternative to a limit order.
          </P>
          <P>Depositors can lose money. On devnet, every buyer is our own bot, labelled &ldquo;simulated buyer&rdquo;.</P>

          <H2 id="architecture">Architecture</H2>
          <ArchitectureDiagram />
          <P>
            Each vault is its own account and sells one product. A token can have many vaults side by side, for
            example a MET put vault and a MET call spread vault; the nonce separates vaults with the same token and
            product. The vault never holds the underlying token: the mint is only an identifier, and everything
            settles in USDC.
          </P>

          <H2 id="products">Products</H2>
          <P>The creator chooses one product per vault. Depositors choose a vault.</P>
          <Table
            head={["Product", "The vault sells", "Depositors keep the premium if", "Most a depositor can lose per contract"]}
            rows={[
              [<Code key="p">put</Code>, "a cash-secured put", "the price at expiry is above the strike", "the strike, minus the premium"],
              [<Code key="ps">putSpread</Code>, "a put credit spread", "the price at expiry is above the upper strike", "the width, minus the premium"],
              [<Code key="cs">callSpread</Code>, "a call credit spread", "the price at expiry is below the lower strike", "the width, minus the premium"],
            ]}
          />
          <P>
            Put vaults can sell up to their full value. Spread vaults put at most <Code>spread_cap_bps</Code> (25%)
            of their value at risk per epoch. One contract is <Code>10^lot_exp</Code> tokens, sized so a contract is
            worth at least $0.10.
          </P>

          <H2 id="lifecycle">Epoch lifecycle</H2>
          <Pre>{`Open ──open_series (keeper)──► Live: sale window (5–60 min) ──► Live: waiting for expiry
  ▲                                buy (anyone)                         │
  │                                                                     ▼
  └──── vault reopens, epoch += 1 ◄──── settle (keeper, CoinGecko hourly price at expiry)
        deposits and withdrawals            payout moves from Lend into escrow
        allowed only while Open             buyers claim from escrow at any time`}</Pre>
          <P>
            The devnet demo uses 1-hour epochs, so the premiums are tiny; weekly epochs are the design. CoinGecko&apos;s
            hourly point has appeared about 32 minutes after the hour, and the keeper retries settle every minute.
          </P>

          <H2 id="create">Create a vault</H2>
          <Pre>{`pnpm vault create <mint> [put|putSpread|callSpread] [demo|wide] [nonce] [--as <wallet>]

# example: a Meteora (MET) put vault
pnpm vault create METvsvVRapdj9cFLzq4Tr43xK4tAjQfwX76z3n6mWQL put demo
  Meteora (MET) -> CoinGecko "meteora", spot $0.159976
  pass  Market cap: $91,486,748 (≥ $10,000,000)
  pass  24h volume: $12,727,861 (≥ $1,000,000)
  pass  Hourly price history: 30 days (≥ 30 days)
  vault ACmB9FK598G8p7HxemCp9YJoD7ngNTdEB2SLihEwJMbX: MET put, preset demo

pnpm vault list                 # every vault, and whether the keeper runs it
pnpm vault deposit <vault> 5`}</Pre>
          <Table
            head={["Preset", "Strike from spot", "Spread width", "Ask floor", "Sale window"]}
            rows={[["demo", "1%", "2% of spot", "5 bps of collateral", "15 min"], ["wide", "3%", "3% of spot", "5 bps of collateral", "15 min"]]}
          />
          <P>
            <strong>Eligibility</strong> (off-chain; our policy, in <Code>packages/core/src/vaults.ts</Code>): market
            cap ≥ $10M, 24h volume ≥ $1M, at least 30 days of hourly CoinGecko history, and at least $250k of Solana DEX pool liquidity (USDC/USDT/SOL pools, both sides, from CoinGecko&apos;s on-chain API). Each series is also capped at 0.025% of that liquidity in notional. The CLI refuses an
            ineligible token. For example, FWOG, at a $2.7M market cap, was refused on 3 Dec. The program itself
            accepts any mint; the keeper won&apos;t run an ineligible vault.
          </P>

          <H2 id="sdk">SDK</H2>
          <P>
            <Code>@reverie/sdk</Code> (<Code>packages/sdk</Code>) builds every instruction and reads vaults and series.
            The caller signs. It holds no keys and calls no CoinGecko endpoint: you pass the CoinGecko id and spot,
            and the keeper re-checks them. The app&apos;s <a className="underline decoration-white/30 hover:decoration-white" href="/create">/create</a> page
            uses exactly these calls.
          </P>
          <Pre>{`import { Reverie } from "@reverie/sdk";

const rv = new Reverie(connection);                 // devnet
const { ix, vault } = await rv.createVaultIx({
  creator: wallet.publicKey,
  mint: new PublicKey("METvsvVRapdj9cFLzq4Tr43xK4tAjQfwX76z3n6mWQL"),
  coinId: "meteora",                                // CoinGecko id for the mint
  spotUsd: 0.16,                                    // sets the contract size
  kind: "put",                                      // or "putSpread" | "callSpread"
});
await wallet.sendTransaction(rv.tx([ix], wallet.publicKey), connection);

const dep = await rv.depositIx({ user: wallet.publicKey, vault, usdc: 5 });
await wallet.sendTransaction(rv.tx([dep], wallet.publicKey), connection);

await rv.listVaults();                              // every vault on the program
await rv.seriesHistory(await rv.vault(vault), 10);  // its last 10 series
await rv.withdrawIx({ user: wallet.publicKey, vault }); // all your shares, between series`}</Pre>

          <H2 id="program">Program reference</H2>
          <P>Program id <a className="underline decoration-white/30 hover:decoration-white" href={explorerAddr(PROGRAM_ID)} target="_blank" rel="noreferrer"><Code>{PROGRAM_ID}</Code></a></P>
          <Table
            head={["Instruction", "Signer", "What it checks"]}
            rows={[
              [<Code key="1">init_config</Code>, "hard-coded ADMIN, once", "names the keeper; pins the USDC mint"],
              [<Code key="2">set_keeper</Code>, "admin", "replaces the keeper (the liveness fallback)"],
              [<Code key="3">init_vault</Code>, "anyone", "bounds below; Lend market matches the pinned USDC"],
              [<Code key="4">set_paused</Code>, "admin", "blocks open, deposit and buy; never withdraw, settle or claim"],
              [<Code key="5">deposit / withdraw</Code>, "anyone", "vault Open; shares priced in Lend fTokens; 1,000 dead shares"],
              [<Code key="6">open_series</Code>, "protocol keeper", "expiry on the hour; strike distance from the posted spot; ask ≥ floor; qty ≤ capacity"],
              [<Code key="7">buy</Code>, "anyone", "within the sale window; qty ≤ remaining"],
              [<Code key="8">settle</Code>, "protocol keeper", "after expiry; price > 0 and within 10× of spot at open; payout to escrow"],
              [<Code key="9">claim</Code>, "position owner", "series settled; once"],
            ]}
          />
          <Table
            head={["Bound (enforced on chain)", "Value"]}
            rows={[["Strike distance from spot", "≥ 1% (min_otm_bps ≥ 100)"], ["Ask floor", "≥ 5 bps of collateral"], ["Sale window", "5–60 minutes (a stale ask can't stay on sale while the price moves)"], ["Max epoch", "≤ 8 days"], ["First deposit", "≥ 1 USDC"]]}
          />

          <H2 id="keeper">Protocol keeper</H2>
          <P>
            One keeper serves every vault (<Code>pnpm keeper</Code>). Each minute it lists the vaults and, for each one
            it agrees to run, does whatever is due: open, settle, or nothing. It refuses a vault when:
          </P>
          <ul className="mt-3 list-disc space-y-1 pl-6 text-white/85">
            <li>CoinGecko&apos;s lookup of the mint doesn&apos;t match the vault&apos;s stored coin id (stops a creator pairing a token with another coin&apos;s price)</li>
            <li>the contract size doesn&apos;t fit the token&apos;s price</li>
            <li>the token fails eligibility, or the keeper already serves 10 vaults</li>
          </ul>
          <P>A live series is always settled, even if the token later fails eligibility. Every decision is appended to <Code>data/keeper-log.jsonl</Code> with transaction links.</P>

          <H2 id="pricing">Pricing</H2>
          <P>
            The ask is the Black-Scholes model price at σ = max(RV7, RV30), where RV7 and RV30 are the realised
            volatilities over 7 and 30 days of CoinGecko hourly closes, at the real time to expiry. It&apos;s raised to the
            vault&apos;s floor if lower. This is labelled as a model, not a market price. On the MET vault&apos;s first series the
            model said $0.000039 and the floor of $0.000080 set the ask.
          </P>

          <H2 id="coingecko">CoinGecko endpoints</H2>
          <Table
            head={["Use", "Endpoint"]}
            rows={[
              ["Mint → coin (create, keeper checks)", <Code key="a">/coins/solana/contract/{"{mint}"}</Code>],
              ["Spot at open (refused if more than 5 min old)", <Code key="b">/simple/price</Code>],
              ["Volatility (31 days hourly)", <Code key="c">/coins/{"{id}"}/market_chart/range</Code>],
              ["Settlement (the expiry-hour point)", <Code key="d">/coins/{"{id}"}/market_chart/range</Code>],
              ["DEX pool liquidity (eligibility, series size cap)", <Code key="e">/onchain/networks/solana/tokens/{"{mint}"}/pools</Code>],
            ]}
          />
          <P>The key stays server-side, sent in the <Code>x-cg-pro-api-key</Code> header. Each settled series stores the coin id and the expiry hour, so anyone can re-fetch the price and check what the keeper posted.</P>

          <H2 id="trust">Trust assumptions</H2>
          <ul className="mt-4 list-disc space-y-2 pl-6 text-white/85">
            <li><strong>Keeper-posted prices.</strong> Settlement is the CoinGecko price, posted by our keeper. It is trusted, not an on-chain oracle; a verifiable oracle is a later phase.</li>
            <li><strong>The keeper picks strikes and the ask</strong>; the program only bounds them.</li>
            <li><strong>Liveness.</strong> If a settle is missed, withdrawals wait until the admin replaces the keeper.</li>
            <li><strong>Thin tokens.</strong> A thin token&apos;s CoinGecko price can be pushed at the expiry hour; the eligibility policy is the only defence.</li>
            <li><strong>Single keys.</strong> The admin, the keeper and the upgrade authority are each one key. There is no audit.</li>
            <li><strong>Demand is unproven.</strong> On devnet, every buyer is our bot.</li>
          </ul>

          <H2 id="devnet">Devnet addresses</H2>
          <Table
            head={["What", "Address"]}
            rows={[
              ["Program", PROGRAM_ID],
              ["MET put vault (created by the deployer)", "ACmB9FK598G8p7HxemCp9YJoD7ngNTdEB2SLihEwJMbX"],
              ["JUP put spread vault (created by another wallet)", "Ar1Fgjbd2Rfx55DD92J6kKG6m8d9dqhGFbQYPufk8Jdw"],
            ].map(([k, a]) => [k, <a key={a} href={explorerAddr(a)} target="_blank" rel="noreferrer" className="font-mono text-[13px] underline decoration-white/25 hover:decoration-white">{a}</a>])}
          />
        </article>
      </div>
    </div>
  );
}
