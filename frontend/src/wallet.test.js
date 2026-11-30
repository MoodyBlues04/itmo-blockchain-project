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
