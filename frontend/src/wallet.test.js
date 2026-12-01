import { parseBatch, transactionForms } from './transactions.js';
import { describe, expect, it, vi } from 'vitest';
import { Interface, ZeroHash, parseEther } from 'ethers';
import abi from './abi/MultiUserWallet.json' with { type: 'json' };
import { amount, errorText, keyId, keyName, readHistory, usageToday } from './wallet.js';

describe('ETH and account limits', () => {
  it('parses exact wei from localized input and allows zero only for limits', () => {
    expect(amount('0,000000000000000001')).toBe(1n);
    expect(amount('0', true)).toBe(0n);
    for (const value of ['0', '-1', '0.0000000000000000001', '1e5']) {
      expect(() => amount(value)).toThrow();
    }
  });

  it('handles midnight UTC and a lowered limit', () => {
    const account = { dailyUsage: { day: 1n, spent: 5n }, settings: { dailyLimit: 3n } };
    expect(usageToday(account, 172799)).toEqual({ spent: 5n, remaining: 0n });
    expect(usageToday(account, 172800)).toEqual({ spent: 0n, remaining: 3n });
  });
});

it('preserves external bytes32 IDs and measures readable IDs in UTF-8 bytes', () => {
  expect(keyName(keyId('Ключ'))).toBe('Ключ');
  const raw = '0x' + 'ff'.repeat(32);
  expect(keyId(raw)).toBe(raw);
  expect(keyName(raw)).toBe(raw);
  expect(() => keyId(ZeroHash)).toThrow();
  expect(() => keyId('я'.repeat(16))).toThrow();
});

it('translates a custom revert from an Ethereum provider', () => {
  const iface = new Interface(abi);
  const data = iface.encodeErrorResult('DailyLimitExceeded');
  expect(errorText({ info: { error: { data } } })).toMatch(/daily limit/);
});

it('includes self-deposits once when both indexed address filters match', async () => {
  const owner = '0x' + '12'.repeat(20);
  const iface = new Interface(abi);
  const log = {
    ...iface.encodeEventLog('Deposited', [owner, owner, parseEther('1')]),
    blockHash: ZeroHash, blockNumber: 42, index: 3,
  };
  const getLogs = vi.fn().mockResolvedValue([log]);
  const page = await readHistory({ provider: { getLogs }, contract: { target: owner } }, owner, 521);
  expect(page.start).toBe(22);
  expect(page.rows).toHaveLength(1);
  expect(page.rows[0].event.name).toBe('Deposited');
  expect(getLogs).toHaveBeenCalledTimes(2);
});

it('builds one batch call and preserves duplicate recipients and exact wei amounts', () => {
  const owner = '0x' + '11'.repeat(20);
  const recipient = '0x' + '22'.repeat(20);
  const input = new FormData();
  input.set('transfers', recipient + ' 0,1\n' + recipient + ' 0.000000000000000001');
  const call = transactionForms.batch(input, owner);
  expect(call.method).toBe('batchTransferInternal');
  expect(call.args).toEqual([owner, [
    { to: recipient, amount: parseEther('0.1') }, { to: recipient, amount: 1n },
  ]]);
  for (const invalid of ['', recipient, recipient + ' 0', 'bad 1', Array(21).fill(recipient + ' 1').join('\n')]) {
    expect(() => parseBatch(invalid)).toThrow();
  }
});

it('loads a historical request with its status at the current account snapshot', async () => {
  const iface = new Interface(abi);
  const payer = '0x' + '11'.repeat(20);
  const requester = '0x' + '22'.repeat(20);
  const log = {
    ...iface.encodeEventLog('PaymentRequestCreated', [requester, payer, 7n, 25n]),
    blockHash: ZeroHash, blockNumber: 5, index: 0,
  };
  const getLogs = vi.fn().mockResolvedValueOnce([]).mockResolvedValueOnce([log]);
  const request = { requester, payer, amount: 25n, status: 1n };
  const getPaymentRequest = vi.fn().mockResolvedValue(request);
  const session = { provider: { getLogs }, contract: { target: requester, getPaymentRequest } };
  const page = await readHistory(session, payer, 499, 1200);
  expect(getLogs.mock.calls[1][0].topics[0]).toContain(iface.getEvent('PaymentRequestCreated').topicHash);
  expect(getPaymentRequest).toHaveBeenCalledWith(7n, { blockTag: 1200 });
  expect(page.requests).toEqual([{ id: 7n, request }]);
});

it.each([[1, 'Paid'], [2, 'Cancelled']])('decodes request status %i', (actual, status) => {
  const data = new Interface(abi).encodeErrorResult('UnexpectedRequestStatus', [0, actual]);
  expect(errorText({ data })).toBe(`Expected request status Open, got ${status}.`);
});

it.each([1, 20])('accepts a batch of %i transfers', size => {
  const line = '0x' + '11'.repeat(20) + ' 1';
  expect(parseBatch(Array(size).fill(line).join('\n'))).toHaveLength(size);
});

it('explains the batch size error returned by the contract', () => {
  const data = new Interface(abi).encodeErrorResult('IllegalTransferBatchSize');
  expect(errorText({ data })).toBe('A batch must contain 1 to 20 transfers.');
});
