#!/usr/bin/env bash
# Build reverie_vault as SBPFv3 and deploy it to devnet.
# Since epoch 1224 (3 Dec 2026) devnet only accepts SBPFv3 deployments (SIMD-0500,
# feature B8JJXCy5amZyWG9r7EnUYLwzXSXTxG7GZ1qZ1qggo83g). v3 needs platform-tools v1.54+ and an
# Agave 4.x CLI; solana-cli 3.1.x rejects v3 ELFs. `pnpm build:program` (v0) is still used for the
# IDL and the LiteSVM tests.
set -euo pipefail
cd "$(dirname "$0")/.."
AGAVE_BIN="${AGAVE_BIN:-$HOME/.cache/reverie/agave-4.4.2/bin}"
[ -x "$AGAVE_BIN/solana" ] || { echo "Agave 4.x CLI not found at $AGAVE_BIN (set AGAVE_BIN)"; exit 1; }
(cd programs/reverie_vault && cargo build-sbf --tools-version v1.54 --arch v3 --sbf-out-dir ../../target/deploy-v3)
"$AGAVE_BIN/solana" program deploy target/deploy-v3/reverie_vault.so \
  --program-id 4qM52KdJ7AamDSfwAcYsjJqF6fguizDFJvxENdxGAUU4 -k keys/deployer.json -u devnet --with-compute-unit-price 1000
# The SDK ships the IDL from idls/ (target/ is gitignored). Refresh it after `pnpm build:program`.
[ -f target/idl/reverie_vault.json ] && cp target/idl/reverie_vault.json idls/reverie_vault.json
