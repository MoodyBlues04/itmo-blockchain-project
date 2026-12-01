import { expect } from "chai";
import { network } from "hardhat";

const { ethers, networkHelpers } = await network.create();

async function invalidAddresses(wallet: { getAddress(): Promise<string> }) {
  return [ethers.ZeroAddress, await wallet.getAddress()];
}

async function walletWithRegisteredAlice() {
  const [alice, bob] = await ethers.getSigners();
  const wallet = await ethers.deployContract("MultiUserWallet");
  await wallet.waitForDeployment();
  await (await wallet.deposit(alice.address, { value: 1n })).wait();
  return { wallet, alice, bob };
}

describe("MultiUserWallet", function () {
  // Operation enum values in the MultiUserWallet ABI.
  const internalTransferOperation = 0;
  const withdrawOperation = 1;
  const setFrozenOperation = 2;

  describe("account settings", function () {
    it("lets another user read a new account's default settings", async function () {
      const { wallet, alice, bob } = await networkHelpers.loadFixture(walletWithRegisteredAlice);

      const account = await wallet.connect(bob).getAccount(alice.address);

      expect(account.exists).to.equal(true);
      expect(account.settings.dailyLimit).to.equal(0n);
      expect(account.settings.isFrozen).to.equal(false);
    });

    it("updates the daily limit while preserving the freeze flag", async function () {
      const { wallet, alice } = await networkHelpers.loadFixture(walletWithRegisteredAlice);

      await (await wallet.connect(alice).setFrozen(alice.address, true)).wait();

      await expect(wallet.connect(alice).setDailyLimit(100n))
        .to.emit(wallet, "SettingsUpdated")
        .withArgs(alice.address, [100n, true]);

      const { settings } = await wallet.getAccount(alice.address);
      expect(settings.dailyLimit).to.equal(100n);
      expect(settings.isFrozen).to.equal(true);
    });

    it("freezes and unfreezes an account while preserving its daily limit", async function () {
      const { wallet, alice } = await networkHelpers.loadFixture(walletWithRegisteredAlice);

      await (await wallet.connect(alice).setDailyLimit(100n)).wait();

      for (const frozen of [true, false]) {
        await expect(wallet.connect(alice).setFrozen(alice.address, frozen))
          .to.emit(wallet, "SettingsUpdated")
          .withArgs(alice.address, [100n, frozen]);

        const { settings } = await wallet.getAccount(alice.address);
        expect(settings.isFrozen).to.equal(frozen);
        expect(settings.dailyLimit).to.equal(100n);
      }
    });

    it("lets a delegate freeze and unfreeze the owner's account with a zero-budget key", async function () {
      const { wallet, alice, bob } = await networkHelpers.loadFixture(walletWithRegisteredAlice);
      const asBob = wallet.connect(bob);

      await expect(asBob.setFrozen(alice.address, true))
        .to.be.revertedWithCustomError(wallet, "Unauthorized")
        .withArgs(setFrozenOperation);

      const keyId = ethers.id("freeze-only");
      const expiresAt = (await networkHelpers.time.latest()) + 3600;
      await (await wallet.connect(alice).createKey(keyId, expiresAt, 0n, 0n, [setFrozenOperation])).wait();
      await (await wallet.connect(alice).grantKey(bob.address, keyId)).wait();

      for (const frozen of [true, false]) {
        await expect(asBob.setFrozen(alice.address, frozen))
          .to.emit(wallet, "SettingsUpdated")
          .withArgs(alice.address, [0n, frozen]);

        expect((await wallet.getAccount(alice.address)).settings.isFrozen).to.equal(frozen);
      }
    });

    it("returns default settings for an unregistered address", async function () {
      const { wallet, bob } = await networkHelpers.loadFixture(walletWithRegisteredAlice);

      const account = await wallet.getAccount(bob.address);

      expect(account.exists).to.equal(false);
      expect(account.settings.dailyLimit).to.equal(0n);
      expect(account.settings.isFrozen).to.equal(false);
    });

    it("rejects settings changes targeting an unregistered account", async function () {
      const { wallet, bob } = await networkHelpers.loadFixture(walletWithRegisteredAlice);
      const asBob = wallet.connect(bob);

      await expect(asBob.setDailyLimit(100n))
        .to.be.revertedWithCustomError(wallet, "UnknownAddress");
      await expect(asBob.setFrozen(bob.address, true))
        .to.be.revertedWithCustomError(wallet, "UnknownAddress");
    });
  });

  async function fundedWallet() {
    const { wallet, alice, bob } = await walletWithRegisteredAlice();
    const [, , delegate, other] = await ethers.getSigners();
    const secondsPerDay = 86_400;
    const midnight = (Math.floor(await networkHelpers.time.latest() / secondsPerDay) + 1) * secondsPerDay;
    await networkHelpers.time.increaseTo(midnight);

    await wallet.deposit(alice.address, { value: 99n });
    await wallet.deposit(bob.address, { value: 10n });
    await wallet.setDailyLimit(100n);

    return { wallet, alice, bob, delegate, other, midnight };
  }

  async function walletWithKey() {
    const fixture = await fundedWallet();
    const { wallet, delegate, midnight } = fixture;
    const keyId = ethers.id("payments");
    const expiresAt = midnight + 3600;

    await wallet.createKey(keyId, expiresAt, 5n, 8n, [internalTransferOperation, withdrawOperation, setFrozenOperation]);
    await wallet.grantKey(delegate.address, keyId);

    return { ...fixture, keyId, expiresAt, walletAsDelegate: wallet.connect(delegate) };
  }

  describe("deposits", function () {
    it("credits the beneficiary and registers them exactly once", async function () {
      const { wallet, alice, bob } = await networkHelpers.loadFixture(walletWithRegisteredAlice);
      const first = await wallet.deposit(bob.address, { value: 3n });
      await expect(first).to.emit(wallet, "Deposited").withArgs(alice.address, bob.address, 3n);
      await expect(first).to.emit(wallet, "Registered").withArgs(bob.address);
      await expect(wallet.connect(bob).deposit(bob.address, { value: 2n })).not.to.emit(wallet, "Registered");

      expect((await wallet.getAccount(bob.address)).balance).to.equal(5n);
      expect((await wallet.getAccount(alice.address)).balance).to.equal(1n);
      expect(await ethers.provider.getBalance(wallet)).to.equal(6n);
    });

    it("rejects zero deposits and invalid beneficiaries", async function () {
      const { wallet, bob } = await networkHelpers.loadFixture(walletWithRegisteredAlice);

      await expect(wallet.deposit(bob.address))
        .to.be.revertedWithCustomError(wallet, "InvalidAmount");
      for (const to of await invalidAddresses(wallet)) {
        await expect(wallet.deposit(to, { value: 1n }))
          .to.be.revertedWithCustomError(wallet, "InvalidAddress");
      }
    });
  });

  describe("internal transfers", function () {
    it("moves credit between accounts while the contract keeps the ETH", async function () {
      const { wallet, alice, bob } = await networkHelpers.loadFixture(fundedWallet);

      await expect(wallet.transferInternal(alice.address, bob.address, 7n))
        .to.emit(wallet, "InternalTransfer").withArgs(alice.address, bob.address, 7n);

      expect((await wallet.getAccount(alice.address)).balance).to.equal(93n);
      expect((await wallet.getAccount(bob.address)).balance).to.equal(17n);
      expect(await ethers.provider.getBalance(wallet)).to.equal(110n);
    });

    it("rejects self-transfers and requires both accounts to exist", async function () {
      const { wallet, alice, bob, other } = await networkHelpers.loadFixture(fundedWallet);

      await expect(wallet.transferInternal(alice.address, alice.address, 1n))
        .to.be.revertedWithCustomError(wallet, "InvalidAddress");
      await expect(wallet.transferInternal(other.address, bob.address, 1n))
        .to.be.revertedWithCustomError(wallet, "UnknownAddress");
      await expect(wallet.transferInternal(alice.address, other.address, 1n))
        .to.be.revertedWithCustomError(wallet, "UnknownAddress");

      expect((await wallet.getAccount(other.address)).exists).to.equal(false);
    });
  });

  for (const method of ["transferInternal", "withdraw"] as const) {
    describe(method + " validation", function () {
      it("rejects invalid addresses and zero amounts", async function () {
        const { wallet, alice, bob } = await networkHelpers.loadFixture(fundedWallet);

        for (const invalid of await invalidAddresses(wallet)) {
          await expect(wallet[method](invalid, bob.address, 1n))
            .to.be.revertedWithCustomError(wallet, "InvalidAddress");
          await expect(wallet[method](alice.address, invalid, 1n))
            .to.be.revertedWithCustomError(wallet, "InvalidAddress");
        }
        await expect(wallet[method](alice.address, bob.address, 0n))
          .to.be.revertedWithCustomError(wallet, "InvalidAmount");
      });

      it("cannot spend another depositor's funds", async function () {
        const { wallet, alice, bob } = await networkHelpers.loadFixture(fundedWallet);

        await wallet.setDailyLimit(110n);
        await expect(wallet[method](alice.address, bob.address, 101n))
          .to.be.revertedWithCustomError(wallet, "InsufficientBalance");
      });
    });
  }

  describe("payment requests", function () {
    it("assigns unique IDs without reserving funds and exposes only existing requests", async function () {
      const { wallet, alice, bob } = await networkHelpers.loadFixture(fundedWallet);
      const issuer = wallet.connect(bob);
      const before = await wallet.getAccount(alice.address);
      expect(await issuer.createPaymentRequest.staticCall(alice.address, 200n)).to.equal(1n);
      await expect(issuer.createPaymentRequest(alice.address, 200n))
        .to.emit(wallet, "PaymentRequestCreated").withArgs(bob.address, alice.address, 1n, 200n);
      await issuer.createPaymentRequest(alice.address, 1n);
      expect(await wallet.getPaymentRequest(1n)).to.deep.equal([bob.address, alice.address, 200n, 0n]);
      expect((await wallet.getPaymentRequest(2n)).amount).to.equal(1n);
      expect(await wallet.getAccount(alice.address)).to.deep.equal(before);
      for (const method of ["getPaymentRequest", "payPaymentRequest", "cancelPaymentRequest"] as const) {
        await expect(wallet[method](0n)).to.be.revertedWithCustomError(wallet, "UnknownPaymentRequest");
      }
      await expect(issuer.createPaymentRequest(alice.address, 0n)).to.be.revertedWithCustomError(wallet, "InvalidAmount");
      for (const payer of [bob.address, ...await invalidAddresses(wallet)]) {
        await expect(issuer.createPaymentRequest(payer, 2n)).to.be.revertedWithCustomError(wallet, "InvalidAddress");
      }
    });

    it("pays exactly once and preserves balances and status on failed attempts", async function () {
      const { wallet, alice, bob, other } = await networkHelpers.loadFixture(fundedWallet);
      const issuer = wallet.connect(bob);
      await issuer.createPaymentRequest(alice.address, 15n);
      await expect(wallet.connect(other).payPaymentRequest(1n)).to.be.revertedWithCustomError(wallet, "Unauthorized");
      await wallet.setDailyLimit(10n);
      await expect(wallet.payPaymentRequest(1n)).to.be.revertedWithCustomError(wallet, "DailyLimitExceeded");
      expect((await wallet.getPaymentRequest(1n)).status).to.equal(0n);
      expect((await wallet.getAccount(alice.address)).dailyUsage.spent).to.equal(0n);
      await wallet.setDailyLimit(15n);
      const payment = await wallet.payPaymentRequest(1n);
      await expect(payment).to.emit(wallet, "InternalTransfer").withArgs(alice.address, bob.address, 15n);
      await expect(payment).to.emit(wallet, "PaymentRequestPaid").withArgs(bob.address, alice.address, 1n);
      expect((await wallet.getPaymentRequest(1n)).status).to.equal(1n);
      await expect(issuer.cancelPaymentRequest(1n))
        .to.be.revertedWithCustomError(wallet, "UnexpectedRequestStatus").withArgs(0n, 1n);
      await expect(wallet.payPaymentRequest(1n))
        .to.be.revertedWithCustomError(wallet, "UnexpectedRequestStatus").withArgs(0n, 1n);
      expect((await wallet.getAccount(alice.address)).balance).to.equal(85n);
      expect((await wallet.getAccount(bob.address)).balance).to.equal(25n);
      expect(await ethers.provider.getBalance(wallet)).to.equal(110n);
    });

    it("allows only the requester to cancel and keeps cancelled requests closed", async function () {
      const { wallet, alice, bob } = await networkHelpers.loadFixture(fundedWallet);
      const issuer = wallet.connect(bob);
      await issuer.createPaymentRequest(alice.address, 25n);
      await expect(wallet.cancelPaymentRequest(1n)).to.be.revertedWithCustomError(wallet, "IllegalPaymentRequestAccess");
      await expect(issuer.cancelPaymentRequest(1n)).to.emit(wallet, "PaymentRequestCancelled")
        .withArgs(bob.address, alice.address, 1n);
      expect((await wallet.getPaymentRequest(1n)).status).to.equal(2n);
      await expect(wallet.payPaymentRequest(1n))
        .to.be.revertedWithCustomError(wallet, "UnexpectedRequestStatus").withArgs(0n, 2n);
      await expect(issuer.cancelPaymentRequest(1n))
        .to.be.revertedWithCustomError(wallet, "UnexpectedRequestStatus").withArgs(0n, 2n);
    });

    it("charges a delegate only for successful payments and observes the payer's freeze", async function () {
      const { wallet, walletAsDelegate, keyId, alice, bob } = await networkHelpers.loadFixture(walletWithKey);
      await wallet.connect(bob).createPaymentRequest(alice.address, 4n);
      await wallet.setFrozen(alice.address, true);
      await expect(walletAsDelegate.payPaymentRequest(1n)).to.be.revertedWithCustomError(wallet, "AccountFrozen");
      expect((await wallet.getKey(alice.address, keyId)).spentBudget).to.equal(0n);
      await wallet.setFrozen(alice.address, false);
      await walletAsDelegate.payPaymentRequest(1n);
      expect((await wallet.getKey(alice.address, keyId)).spentBudget).to.equal(4n);
      expect((await wallet.getAccount(alice.address)).dailyUsage.spent).to.equal(4n);
    });
  });

  describe("batch transfers", function () {
    it("supports one to twenty entries and emits a transfer for each entry", async function () {
      const { wallet, alice, bob, other } = await networkHelpers.loadFixture(fundedWallet);
      await wallet.deposit(other.address, { value: 1n });
      const item = { to: bob.address, amount: 1n };
      await wallet.batchTransferInternal(alice.address, [item]);
      const transfers = [...Array(19).fill(item), { to: other.address, amount: 2n }];
      const tx = await wallet.batchTransferInternal(alice.address, transfers);
      const receipt = await tx.wait();
      const events = await wallet.queryFilter(wallet.filters.InternalTransfer(), receipt!.blockNumber, receipt!.blockNumber);
      expect(events.map(e => [e.args.to, e.args.amount])).to.deep.equal(transfers.map(t => [t.to, t.amount]));
      expect((await wallet.getAccount(alice.address)).balance).to.equal(78n);
      expect((await wallet.getAccount(bob.address)).balance).to.equal(30n);
      expect((await wallet.getAccount(other.address)).balance).to.equal(3n);
      expect(await ethers.provider.getBalance(wallet)).to.equal(111n);
      for (const items of [[], Array(21).fill(item)]) {
        await expect(wallet.batchTransferInternal(alice.address, items)).to.be.revertedWithCustomError(wallet, "IllegalTransferBatchSize");
      }
    });

    it("applies the transaction cap, daily limit and key budget to the sum", async function () {
      const { wallet, walletAsDelegate, alice, bob, keyId } = await networkHelpers.loadFixture(walletWithKey);
      const batch = (amount: bigint) => [{ to: bob.address, amount: 2n }, { to: bob.address, amount }];
      const send = (amount: bigint) => walletAsDelegate.batchTransferInternal(alice.address, batch(amount));
      await expect(send(4n)).to.be.revertedWithCustomError(wallet, "KeyLimitExceeded");
      await wallet.setDailyLimit(4n);
      await expect(send(3n)).to.be.revertedWithCustomError(wallet, "DailyLimitExceeded");
      await wallet.setDailyLimit(10n);
      await send(3n);
      await expect(send(2n)).to.be.revertedWithCustomError(wallet, "KeyLimitExceeded");
      expect((await wallet.getKey(alice.address, keyId)).spentBudget).to.equal(5n);
      expect((await wallet.getAccount(alice.address)).dailyUsage.spent).to.equal(5n);
      expect((await wallet.getAccount(bob.address)).balance).to.equal(15n);
    });

    it("rolls back the whole batch if a later entry is invalid", async function () {
      const { wallet, walletAsDelegate, alice, bob, other, keyId } = await networkHelpers.loadFixture(walletWithKey);
      const before = await wallet.getAccount(alice.address);
      const first = { to: bob.address, amount: 2n };
      for (const [to, amount, error] of [
        [alice.address, 1n, "InvalidAddress"], [other.address, 1n, "UnknownAddress"],
        [ethers.ZeroAddress, 1n, "InvalidAddress"], [bob.address, 0n, "InvalidAmount"],
      ] as const) {
        await expect(walletAsDelegate.batchTransferInternal(alice.address, [first, { to, amount }]))
          .to.be.revertedWithCustomError(wallet, error);
      }
      expect(await wallet.getAccount(alice.address)).to.deep.equal(before);
      expect((await wallet.getAccount(bob.address)).balance).to.equal(10n);
      expect((await wallet.getKey(alice.address, keyId)).spentBudget).to.equal(0n);
    });
  });

  describe("withdrawals", function () {
    for (const destination of ["owner", "external recipient"]) {
      it("pays ETH to the " + destination, async function () {
        const { wallet, alice, other } = await networkHelpers.loadFixture(fundedWallet);
        const recipient = destination === "owner" ? alice : other;
        const tx = await wallet.withdraw(alice.address, recipient.address, 7n);
        await expect(tx).to.changeEtherBalances(ethers, [wallet, recipient], [-7n, 7n]);
        await expect(tx).to.emit(wallet, "Withdrawn").withArgs(alice.address, recipient.address, 7n);

        expect((await wallet.getAccount(alice.address)).balance).to.equal(93n);
      });
    }

    it("rolls back all spending when the recipient rejects ETH", async function () {
      const { wallet, walletAsDelegate, alice, keyId } = await networkHelpers.loadFixture(walletWithKey);
      const receiver = await ethers.deployContract("MultiUserWallet");
      await receiver.waitForDeployment();
      const before = await wallet.getAccount(alice.address);
      await expect(walletAsDelegate.withdraw(alice.address, receiver, 5n))
        .to.be.revertedWithCustomError(wallet, "TransferFailed");

      expect(await wallet.getAccount(alice.address)).to.deep.equal(before);
      expect((await wallet.getKey(alice.address, keyId)).spentBudget).to.equal(0n);
      expect(await ethers.provider.getBalance(wallet)).to.equal(110n);
    });
  });

  describe("daily spending", function () {
    it("shares the limit across owner and delegate payments and applies changes immediately", async function () {
      const { wallet, walletAsDelegate, alice, bob, keyId } = await networkHelpers.loadFixture(walletWithKey);

      await wallet.setDailyLimit(8n);
      await wallet.transferInternal(alice.address, bob.address, 6n);

      await wallet.setDailyLimit(4n);
      await expect(walletAsDelegate.withdraw(alice.address, bob.address, 1n))
        .to.be.revertedWithCustomError(wallet, "DailyLimitExceeded");

      await wallet.setDailyLimit(9n);
      await expect(walletAsDelegate.withdraw(alice.address, bob.address, 4n))
        .to.be.revertedWithCustomError(wallet, "DailyLimitExceeded");
      await walletAsDelegate.withdraw(alice.address, bob.address, 3n);

      expect((await wallet.getAccount(alice.address)).dailyUsage.spent).to.equal(9n);
      expect((await wallet.getKey(alice.address, keyId)).spentBudget).to.equal(3n);
    });

    it("starts at zero and renews the allowance at midnight UTC", async function () {
      const { wallet, alice, bob, midnight } = await networkHelpers.loadFixture(fundedWallet);
      const asBob = wallet.connect(bob);
      await expect(asBob.withdraw(bob.address, alice.address, 1n))
        .to.be.revertedWithCustomError(wallet, "DailyLimitExceeded");

      const nextMidnight = midnight + 86_400;
      await asBob.setDailyLimit(3n);
      await networkHelpers.time.setNextBlockTimestamp(nextMidnight - 1);
      await asBob.withdraw(bob.address, alice.address, 3n);

      await networkHelpers.time.increaseTo(nextMidnight);

      expect((await wallet.getAccount(bob.address)).dailyUsage).to.deep.equal([BigInt(midnight / 86400), 3n]);

      await asBob.withdraw(bob.address, alice.address, 2n);

      expect((await wallet.getAccount(bob.address)).dailyUsage).to.deep.equal([BigInt(midnight / 86400 + 1), 2n]);
    });

    it("freezes only outgoing payments from the selected account", async function () {
      const { wallet, walletAsDelegate, alice, bob, keyId } = await networkHelpers.loadFixture(walletWithKey);

      await wallet.setFrozen(alice.address, true);
      for (const caller of [wallet, walletAsDelegate]) {
        for (const method of ["transferInternal", "withdraw"] as const) {
          await expect(caller[method](alice.address, bob.address, 1n))
            .to.be.revertedWithCustomError(wallet, "AccountFrozen");
        }
      }

      await wallet.deposit(alice.address, { value: 2n });
      await wallet.connect(bob).setDailyLimit(1n);
      await wallet.connect(bob).transferInternal(bob.address, alice.address, 1n);

      expect((await wallet.getAccount(alice.address)).balance).to.equal(103n);
      expect((await wallet.getKey(alice.address, keyId)).spentBudget).to.equal(0n);
    });
  });

  describe("key creation and lookup", function () {
    it("stores the terms and lists keys separately for each owner", async function () {
      const { wallet, alice, bob, midnight } = await networkHelpers.loadFixture(fundedWallet);
      const expiresAt = midnight + 3600;
      const first = ethers.id("first");
      const second = ethers.id("second");
      const terms = [5n, 10n, 0n, BigInt(expiresAt), 5n, true];
      const operations = [setFrozenOperation, internalTransferOperation, internalTransferOperation];

      await expect(wallet.createKey(first, expiresAt, 5n, 10n, operations))
        .to.emit(wallet, "KeyCreated").withArgs(alice.address, first, terms);

      expect(await wallet.getKey(alice.address, first)).to.deep.equal(terms);

      await wallet.createKey(second, expiresAt, 0n, 0n, []);

      expect(await wallet.getKeys(bob.address)).to.deep.equal([]);

      await wallet.connect(bob).createKey(first, expiresAt, 0n, 0n, []);

      expect((await wallet.getKey(bob.address, first)).permissions).to.equal(0n);
      expect(await wallet.getKeys(alice.address)).to.deep.equal([first, second]);
      expect(await wallet.getKeys(bob.address)).to.deep.equal([first]);
    });

    it("requires a registered owner, a fresh ID and a future expiration", async function () {
      const { wallet, keyId, expiresAt, other } = await networkHelpers.loadFixture(walletWithKey);
      const fresh = ethers.id("new");
      await expect(wallet.createKey(keyId, expiresAt, 0n, 0n, []))
        .to.be.revertedWithCustomError(wallet, "KeyIdDuplicate");
      await expect(wallet.createKey(ethers.ZeroHash, expiresAt, 0n, 0n, []))
        .to.be.revertedWithCustomError(wallet, "InvalidAccountKey");
      await expect(wallet.connect(other).createKey(fresh, expiresAt, 0n, 0n, []))
        .to.be.revertedWithCustomError(wallet, "UnknownAddress");

      await networkHelpers.time.setNextBlockTimestamp(expiresAt);
      await expect(wallet.createKey(fresh, expiresAt, 0n, 0n, []))
        .to.be.revertedWithCustomError(wallet, "IllegalTimestamp");
    });

    it("rejects unknown keys and accounts on lookup", async function () {
      const { wallet, alice, other } = await networkHelpers.loadFixture(fundedWallet);
      const keyId = ethers.id("unknown");
      await expect(wallet.getKey(alice.address, keyId))
        .to.be.revertedWithCustomError(wallet, "UnknownAccountKey");
      await expect(wallet.getKeys(other.address))
        .to.be.revertedWithCustomError(wallet, "UnknownAddress");
    });
  });

  describe("key assignments", function () {
    it("replaces the active grant and ignores stale and repeated revocations", async function () {
      const { wallet, walletAsDelegate, alice, bob, delegate, keyId, expiresAt } = await networkHelpers.loadFixture(walletWithKey);
      const replacement = ethers.id("freeze");
      await wallet.createKey(replacement, expiresAt, 0n, 0n, [setFrozenOperation]);
      await expect(wallet.grantKey(delegate.address, replacement))
        .to.emit(wallet, "KeyGranted").withArgs(alice.address, delegate.address, replacement);

      await expect(wallet.revokeKey(delegate.address, keyId)).not.to.emit(wallet, "KeyRevoked");
      await walletAsDelegate.setFrozen(alice.address, true);
      await expect(walletAsDelegate.withdraw(alice.address, bob.address, 1n))
        .to.be.revertedWithCustomError(wallet, "Unauthorized").withArgs(withdrawOperation);

      await expect(wallet.revokeKey(delegate.address, replacement))
        .to.emit(wallet, "KeyRevoked").withArgs(alice.address, delegate.address, replacement);
      await expect(walletAsDelegate.setFrozen(alice.address, false))
        .to.be.revertedWithCustomError(wallet, "Unauthorized").withArgs(setFrozenOperation);
      await expect(wallet.revokeKey(delegate.address, replacement)).not.to.emit(wallet, "KeyRevoked");
    });

    it("rejects unknown keys and invalid delegate addresses", async function () {
      const { wallet, keyId, delegate } = await networkHelpers.loadFixture(walletWithKey);

      await expect(wallet.grantKey(delegate.address, ethers.id("unknown")))
        .to.be.revertedWithCustomError(wallet, "UnknownAccountKey");
      for (const invalid of await invalidAddresses(wallet)) {
        await expect(wallet.grantKey(invalid, keyId))
          .to.be.revertedWithCustomError(wallet, "InvalidAddress");
      }
    });

    it("ends authority at the expiration timestamp and still allows revocation", async function () {
      const { wallet, walletAsDelegate, alice, bob, delegate, other, keyId, expiresAt } = await networkHelpers.loadFixture(walletWithKey);

      await networkHelpers.time.setNextBlockTimestamp(expiresAt - 1);
      await walletAsDelegate.withdraw(alice.address, bob.address, 1n);

      await networkHelpers.time.setNextBlockTimestamp(expiresAt);
      await expect(walletAsDelegate.withdraw(alice.address, bob.address, 1n))
        .to.be.revertedWithCustomError(wallet, "Unauthorized").withArgs(withdrawOperation);
      await expect(wallet.grantKey(other.address, keyId))
        .to.be.revertedWithCustomError(wallet, "ExpiredAccountKey");
      await expect(wallet.revokeKey(delegate.address, keyId))
        .to.emit(wallet, "KeyRevoked").withArgs(alice.address, delegate.address, keyId);
    });
  });

  describe("delegated permissions", function () {
    for (const [name, permission] of [
      ["InternalTransfer", internalTransferOperation],
      ["Withdraw", withdrawOperation],
      ["SetFrozen", setFrozenOperation],
    ] as const) {
      it("grants only " + name + " on the issuing account", async function () {
        const { wallet, alice, bob, delegate, midnight } = await networkHelpers.loadFixture(fundedWallet);
        const caller = wallet.connect(delegate);
        const keyId = ethers.id(name);
        const actions = [
          () => caller.transferInternal(alice.address, bob.address, 1n),
          () => caller.withdraw(alice.address, bob.address, 1n),
          () => caller.setFrozen(alice.address, true),
        ];
        await wallet.createKey(keyId, midnight + 3600, 5n, 8n, [permission]);
        await expect(actions[permission]())
          .to.be.revertedWithCustomError(wallet, "Unauthorized").withArgs(permission);

        await wallet.grantKey(delegate.address, keyId);
        for (const [operation, invoke] of actions.entries()) {
          if (operation === permission) {
            await invoke();
          } else {
            await expect(invoke())
              .to.be.revertedWithCustomError(wallet, "Unauthorized").withArgs(operation);
          }
        }

        await expect(caller.withdraw(bob.address, alice.address, 1n))
          .to.be.revertedWithCustomError(wallet, "Unauthorized").withArgs(withdrawOperation);
      });
    }

    it("enforces the per-transaction key limit", async function () {
      const { wallet, walletAsDelegate, alice, bob } = await networkHelpers.loadFixture(walletWithKey);

      await expect(walletAsDelegate.withdraw(alice.address, bob.address, 6n))
        .to.be.revertedWithCustomError(wallet, "KeyLimitExceeded");

      await expect(walletAsDelegate.withdraw(alice.address, bob.address, 5n))
        .to.emit(wallet, "Withdrawn").withArgs(alice.address, bob.address, 5n);
    });

    it("shares the remaining key budget across delegates", async function () {
      const { wallet, walletAsDelegate, alice, bob, other: secondDelegate, keyId } =
        await networkHelpers.loadFixture(walletWithKey);
      const walletAsSecondDelegate = wallet.connect(secondDelegate);
      await wallet.grantKey(secondDelegate.address, keyId);

      await walletAsDelegate.withdraw(alice.address, bob.address, 5n);

      await expect(walletAsSecondDelegate.transferInternal(alice.address, bob.address, 4n))
        .to.be.revertedWithCustomError(wallet, "KeyLimitExceeded");
      await walletAsSecondDelegate.transferInternal(alice.address, bob.address, 3n);

      await expect(walletAsDelegate.withdraw(alice.address, bob.address, 1n))
        .to.be.revertedWithCustomError(wallet, "KeyLimitExceeded");

      expect((await wallet.getKey(alice.address, keyId)).spentBudget).to.equal(8n);
    });

    it("counts owner withdrawals only toward daily spending", async function () {
      const { wallet, alice, bob, keyId } = await networkHelpers.loadFixture(walletWithKey);

      await wallet.withdraw(alice.address, bob.address, 2n);

      expect((await wallet.getAccount(alice.address)).dailyUsage.spent).to.equal(2n);
      expect((await wallet.getKey(alice.address, keyId)).spentBudget).to.equal(0n);
    });

    it("allows freezing and unfreezing after the key budget is exhausted", async function () {
      const { wallet, walletAsDelegate, alice, bob, keyId } = await networkHelpers.loadFixture(walletWithKey);

      await walletAsDelegate.withdraw(alice.address, bob.address, 5n);
      await walletAsDelegate.withdraw(alice.address, bob.address, 3n);

      for (const frozen of [true, false]) {
        await walletAsDelegate.setFrozen(alice.address, frozen);

        const account = await wallet.getAccount(alice.address);
        expect(account.settings.isFrozen).to.equal(frozen);
        expect(account.dailyUsage.spent).to.equal(8n);
        expect((await wallet.getKey(alice.address, keyId)).spentBudget).to.equal(8n);
      }
    });
  });
});
