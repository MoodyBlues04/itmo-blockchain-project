import { expect } from "chai";
import { network } from "hardhat";

const { ethers, networkHelpers } = await network.create();

async function walletWithRegisteredAlice() {
  const [alice, bob] = await ethers.getSigners();
  const wallet = await ethers.deployContract("MultiUserWallet");
  await wallet.waitForDeployment();
  await (await wallet.deposit(alice.address, { value: 1n })).wait();
  return { wallet, alice, bob };
}

describe("MultiUserWallet", function () {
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
      const setFrozenOperation = 2; // Operation.SetFrozen in the contract ABI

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

      await expect(asBob.setDailyLimit(100n)).to.be.revertedWithCustomError(wallet, "UnknownAddress");
      await expect(asBob.setFrozen(bob.address, true)).to.be.revertedWithCustomError(wallet, "UnknownAddress");
    });
  });
});
