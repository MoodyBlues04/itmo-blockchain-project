import { MAX_BATCH_SIZE } from './constants.js';
import { address, amount, keyId } from './wallet.js';

export function parseBatch(text) {
  const lines = text.trim().split(/\r?\n/).filter(line => line.trim());
  if (!lines.length || lines.length > MAX_BATCH_SIZE) throw new Error(`Enter 1 to ${MAX_BATCH_SIZE} transfers.`);
  return lines.map((line, index) => {
    const parts = line.trim().split(/\s+/);
    if (parts.length !== 2) throw new Error('Enter an address and amount on line ' + (index + 1) + '.');
    return { to: address(parts[0]), amount: amount(parts[1]) };
  });
}

export const transactionForms = {
  payment(input, owner) {
    const method = input.get('action');
    const to = address(input.get('to'));
    const value = amount(input.get('amount'));
    if (method === 'deposit') return { method, args: [to], value };
    return { method, args: [owner, to, value] };
  },

  batch(input, owner) {
    return { method: 'batchTransferInternal', args: [owner, parseBatch(input.get('transfers'))] };
  },

  'create-request'(input) {
    return { method: 'createPaymentRequest', args: [address(input.get('payer')), amount(input.get('amount'))] };
  },

  limit(input) {
    return { method: 'setDailyLimit', args: [amount(input.get('amount'), true)] };
  },

  freeze(input, owner, account) {
    return { method: 'setFrozen', args: [owner, !account.settings.isFrozen] };
  },

  'create-key'(input) {
    const id = keyId(input.get('id'));
    const expiresAt = Math.floor(new Date(input.get('expires')).getTime() / 1000);
    const perTransaction = amount(input.get('perTx'), true);
    const budget = amount(input.get('budget'), true);
    const operations = input.getAll('op').map(Number);
    return { method: 'createKey', args: [id, expiresAt, perTransaction, budget, operations] };
  },

  assignment(input) {
    const delegate = address(input.get('delegate'));
    return { method: input.get('action'), args: [delegate, input.get('id')] };
  },
};

export async function matchesConnectedWallet(injected, session) {
  const [accounts, chain] = await Promise.all([
    injected.request({ method: 'eth_accounts' }),
    injected.request({ method: 'eth_chainId' }),
  ]);
  return accounts.length > 0 && address(accounts[0]) === session.sender && BigInt(chain) === session.chainId;
}

export function sendTransaction(session, { method, args, value }) {
  const options = { chainId: session.chainId };
  if (value !== undefined) options.value = value;
  return session.contract[method](...args, options);
}
