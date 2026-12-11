import { getAddressEncoder, getProgramDerivedAddress } from "@solana/addresses";
import { SolanaRpc } from "./src/rpc.js";

const tokenProgram = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const associatedTokenProgram = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
const addressEncoder = getAddressEncoder();

export class PublicDemoRpc extends SolanaRpc {
  coverageNote =
    "This demo checks the wallet and its standard USDC/USDT associated addresses. " +
    "Transfers involving other token accounts, including nonstandard accounts, may be missing.";

  async getTokenAccountsByOwner(owner, mint) {
    // PublicNode's anonymous endpoint does not offer the owner index.
    const [associatedAddress] = await getProgramDerivedAddress({
      programAddress: associatedTokenProgram,
      seeds: [owner, tokenProgram, mint].map((address) => addressEncoder.encode(address)),
    });
    return [associatedAddress];
  }
}
