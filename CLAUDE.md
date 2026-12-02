# Reverie Markets

Read `HANDOFF.md` first, then `PRD.md` (scope source of truth). Hackathon deadline 15 Dec 2026 23:59 UTC.

- Devnet only; the user spends no money.
- Clean rebuild: never copy code from the author's earlier project (local path in private notes). Read it for reference only.
- Secrets: `.env` and `keys/` are gitignored. CoinGecko key is server-side only. Check `git diff --cached` before every commit.
- Commits: only when asked; small and subsystem-scoped; no Claude co-author trailer.
- Planning/design decisions: consult Fable 5.2 (`model: "fable"` subagent, advise only).
- No fabricated numbers: fee bands, devnet and simulated labels, show losing cases, "Data by CoinGecko API".
- Replies to the user: short, plain, honest first; tables for comparisons.
