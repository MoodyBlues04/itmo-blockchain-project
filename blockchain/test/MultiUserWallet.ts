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
      await (await wallet.connect(alice).setFrozen(true)).wait();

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
        await expect(wallet.connect(alice).setFrozen(frozen))
          .to.emit(wallet, "SettingsUpdated")
          .withArgs(alice.address, [100n, frozen]);

        const { settings } = await wallet.getAccount(alice.address);
        expect(settings.isFrozen).to.equal(frozen);
        expect(settings.dailyLimit).to.equal(100n);
      }
    });

    it("returns default settings for an unregistered address", async function () {
      const { wallet, bob } = await networkHelpers.loadFixture(walletWithRegisteredAlice);

      const account = await wallet.getAccount(bob.address);

      expect(account.exists).to.equal(false);
      expect(account.settings.dailyLimit).to.equal(0n);
      expect(account.settings.isFrozen).to.equal(false);
    });

    it("rejects settings changes from an unregistered account", async function () {
      const { wallet, bob } = await networkHelpers.loadFixture(walletWithRegisteredAlice);
      const asBob = wallet.connect(bob);

      await expect(asBob.setDailyLimit(100n)).to.be.revertedWithCustomError(wallet, "UnknownAddress");
      await expect(asBob.setFrozen(true)).to.be.revertedWithCustomError(wallet, "UnknownAddress");
    });
  });
});
