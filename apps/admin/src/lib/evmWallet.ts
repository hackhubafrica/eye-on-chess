import { parseEther } from "viem";

export interface Eip1193Provider {
  request: (args: { method: string; params?: unknown[] }) => Promise<unknown>;
  isMetaMask?: boolean;
}

declare global {
  interface Window {
    ethereum?: Eip1193Provider;
  }
}

export function hasInjectedEvmWallet(): boolean {
  return typeof window !== "undefined" && typeof window.ethereum?.request === "function";
}

export async function connectInjectedEvmWallet(): Promise<{ address: string; chainId: number }> {
  if (!hasInjectedEvmWallet() || !window.ethereum) {
    throw new Error("No browser Web3 wallet detected. Install MetaMask or enter address manually.");
  }

  const accounts = (await window.ethereum.request({
    method: "eth_requestAccounts",
  })) as string[];

  if (!Array.isArray(accounts) || accounts.length === 0) {
    throw new Error("No wallet account authorized.");
  }

  const chainHex = (await window.ethereum.request({
    method: "eth_chainId",
  })) as string;

  return {
    address: accounts[0],
    chainId: Number.parseInt(chainHex, 16) || 1,
  };
}

export async function sendNativeEvmTransfer(
  from: string,
  to: string,
  amountEth: string
): Promise<string> {
  if (!hasInjectedEvmWallet() || !window.ethereum) {
    throw new Error("Browser Web3 wallet is unavailable.");
  }

  const weiValue = parseEther(amountEth);
  const txHash = (await window.ethereum.request({
    method: "eth_sendTransaction",
    params: [
      {
        from,
        to,
        value: `0x${weiValue.toString(16)}`,
      },
    ],
  })) as string;

  if (!txHash || typeof txHash !== "string") {
    throw new Error("Transaction broadcast was cancelled.");
  }

  return txHash;
}
