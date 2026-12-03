#!/usr/bin/env bash
# Local solana-test-validator with cloned Jupiter Lend devnet USDC market + our vault program.
# Reads SOLANA_RPC_URL (devnet) from .env silently; only reads from devnet, sends nothing.
set -euo pipefail
cd "$(dirname "$0")/.."
set -a; source .env; set +a
A=tests/fixtures/lend/accounts
clones=()
for f in $A/*.json; do clones+=(--clone "$(python3 -c "import json;print(json.load(open('$f'))['pubkey'])")"); done
DEPLOYER_USDC=$(python3 - <<'P'
import subprocess
print(subprocess.check_output(["spl-token","address","--verbose","--token","4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU","--owner","CGyVRs7vatMvDHYC5CQB1Z3sZHPgt1beK12KbyvuXu9v"],text=True).split("Associated token address:")[1].split()[0])
P
)
exec solana-test-validator --reset ${WARP_SLOT:+--warp-slot $WARP_SLOT} --ledger /tmp/reverie-ledger --url "$SOLANA_RPC_URL" \
  --clone-upgradeable-program 7tjE28izRUjzmxC1QNXnNwcc4N82CNYCexf3k8mw67s3 \
  --clone-upgradeable-program 5uDkCoM96pwGYhAUucvCzLfm5UcjVRuxz6gH81RnRBmL \
  "${clones[@]}" --clone "$DEPLOYER_USDC" \
  --upgradeable-program 4qM52KdJ7AamDSfwAcYsjJqF6fguizDFJvxENdxGAUU4 target/deploy/reverie_vault.so keys/deployer.json
