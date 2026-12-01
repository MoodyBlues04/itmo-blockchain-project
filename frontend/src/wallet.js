import { MAX_BATCH_SIZE, REQUEST_STATUSES } from './constants.js';
import {
  BrowserProvider, Contract, Interface, ZeroAddress, ZeroHash, decodeBytes32String,
  encodeBytes32String, formatEther, getAddress, isHexString, parseEther, zeroPadValue,
} from 'ethers';
import abi from './abi/MultiUserWallet.json' with { type: 'json' };

const iface = new Interface(abi);
export const rights = ['Internal transfers', 'ETH withdrawals', 'Freeze and unfreeze spending'];
export const eth = value => formatEther(value) + ' ETH';

export function address(value) {
  try {
    const result = getAddress(value.trim());
    if (result !== ZeroAddress) return result;
  } catch {}
  throw new Error('Enter a valid, nonzero Ethereum address.');
}

export function amount(value, allowZero = false) {
  const decimal = value.trim().replace(',', '.');
  if (!/^\d+(\.\d{1,18})?$/.test(decimal)) throw new Error('Enter an ETH amount with up to 18 decimal places.');
  const wei = parseEther(decimal);
  if (!allowZero && wei === 0n) throw new Error('The amount must be greater than zero.');
  return wei;
}

export function keyId(value) {
  const name = value.trim();
  if (isHexString(name, 32) && name !== ZeroHash) return name;
  if (!name || name.startsWith('0x') || new TextEncoder().encode(name).length > 31) {
    throw new Error('Enter a key name of up to 31 bytes or a nonzero bytes32 ID.');
  }
  return encodeBytes32String(name);
}

export function keyName(id) {
  try { return decodeBytes32String(id) || id; } catch { return id; }
}

export function usageToday(account, timestamp) {
  const day = BigInt(timestamp) / 86400n;
  const spent = account.dailyUsage.day === day ? account.dailyUsage.spent : 0n;
  const limit = account.settings.dailyLimit;
  return { spent, remaining: limit > spent ? limit - spent : 0n };
}

export async function connectWallet(injected, contractAddress, requestAccess = true) {
  if (!injected) throw new Error('Open this page in a browser with an Ethereum wallet.');
  const target = address(contractAddress);
  const provider = new BrowserProvider(injected, undefined, { cacheTimeout: -1 });
  if (requestAccess) await provider.send('eth_requestAccounts', []);
  const signer = await provider.getSigner();
  if (await provider.getCode(target) === '0x') throw new Error('No contract was found at this address on the selected network.');
  const contract = new Contract(target, iface, signer);
  const sender = await signer.getAddress();
  const { chainId } = await provider.getNetwork();
  await contract.getAccount(sender);
  return { provider, contract, sender, chainId };
}

export async function readAccount(session, owner) {
  const block = await session.provider.getBlock('latest');
  const options = { blockTag: block.number };
  const account = await session.contract.getAccount(owner, options);
  const ids = account.exists ? await session.contract.getKeys(owner, options) : [];
  const keys = await Promise.all(ids.map(async id => ({
    id, terms: await session.contract.getKey(owner, id, options),
  })));
  return { account, keys, block };
}

export async function readHistory(session, owner, end, snapshotBlock = end) {
  const start = Math.max(end - 499, 0);
  const topic = zeroPadValue(owner, 32);
  const incoming = [
    'Deposited', 'InternalTransfer', 'Withdrawn', 'KeyGranted', 'KeyRevoked',
    'PaymentRequestCreated', 'PaymentRequestPaid', 'PaymentRequestCancelled',
  ]
    .map(name => iface.getEvent(name).topicHash);
  const filters = [[null, topic], [incoming, null, topic]];
  const pages = await Promise.all(filters.map(topics => session.provider.getLogs({
    address: session.contract.target, topics, fromBlock: start, toBlock: end,
  })));
  const unique = new Map();
  for (const log of pages.flat()) {
    const event = iface.parseLog(log);
    if (event) unique.set(log.blockHash + '/' + log.index, { log, event });
  }
  const rows = [...unique.values()].sort((a, b) =>
    b.log.blockNumber - a.log.blockNumber || b.log.index - a.log.index);
  const created = rows.filter(({ event }) => event.name === 'PaymentRequestCreated');
  const requests = await Promise.all(created.map(async ({ event }) => {
    const id = event.args.requestId;
    const request = await session.contract.getPaymentRequest(id, { blockTag: snapshotBlock });
    return { id, request };
  }));
  return { start, rows, requests };
}

export function eventText({ name, args: a }) {
  switch (name) {
    case 'Registered': return 'Account opened · ' + a.addr;
    case 'Deposited': return 'Deposit · ' + eth(a.amount) + ' · ' + a.sender + ' → ' + a.to;
    case 'InternalTransfer': return 'Internal transfer · ' + eth(a.amount) + ' · ' + a.from + ' → ' + a.to;
    case 'Withdrawn': return 'Withdrawal · ' + eth(a.amount) + ' · ' + a.from + ' → ' + a.to;
    case 'SettingsUpdated': return 'Settings updated · Daily limit ' + eth(a.newSettings.dailyLimit) +
      (a.newSettings.isFrozen ? ' · Spending frozen' : ' · Spending enabled');
    case 'KeyCreated': return 'Key created · ' + keyName(a.keyId);
    case 'KeyGranted': return 'Key granted · ' + keyName(a.keyId) + ' · ' + a.owner + ' → ' + a.delegate;
    case 'KeyRevoked': return 'Key revoked · ' + keyName(a.keyId) + ' · ' + a.owner + ' → ' + a.delegate;
    case 'PaymentRequestCreated': return 'Request #' + a.requestId + ' created · ' + eth(a.amount);
    case 'PaymentRequestPaid': return 'Request #' + a.requestId + ' paid';
    case 'PaymentRequestCancelled': return 'Request #' + a.requestId + ' cancelled';
    default: return name;
  }
}

const errors = {
  UnknownPaymentRequest: 'Payment request not found.',
  IllegalPaymentRequestAccess: 'Only the requester can cancel this request.',
  IllegalTransferBatchSize: `A batch must contain 1 to ${MAX_BATCH_SIZE} transfers.`,
  InvalidAddress: 'This address is invalid for this action.',
  UnknownAddress: 'Make a deposit to open the internal account first.',
  InvalidAmount: 'Invalid amount.',
  Unauthorized: 'The signer’s key does not permit this action.',
  InsufficientBalance: 'Insufficient funds in the internal account.',
  AccountFrozen: 'Spending is frozen on this account.',
  DailyLimitExceeded: 'This amount exceeds the account’s daily limit.',
  TransferFailed: 'The recipient did not accept the ETH.',
  KeyIdDuplicate: 'A key with this ID already exists.',
  UnknownAccountKey: 'Key not found.',
  InvalidAccountKey: 'Invalid key ID.',
  ExpiredAccountKey: 'This key has expired.',
  KeyLimitExceeded: 'This amount exceeds the per-transaction limit or the remaining key budget.',
  IllegalTimestamp: 'Choose an expiration time in the future.',
};

export function errorText(error) {
  if (error.code === 'ACTION_REJECTED' || error.code === 4001) return 'You declined the request in your wallet.';
  const data = error.data ?? error.info?.error?.data;
  const hex = typeof data === 'string' ? data : data?.data;
  if (isHexString(hex)) {
    try {
      const decoded = iface.parseError(hex);
      if (decoded?.name === 'UnexpectedRequestStatus') {
        const [expected, actual] = decoded.args;
        return `Expected request status ${REQUEST_STATUSES[expected]}, got ${REQUEST_STATUSES[actual]}.`;
      }
      const message = errors[decoded?.name];
      if (message) return message;
    } catch {}
  }
  return error.shortMessage || error.message || 'The wallet request failed.';
}
