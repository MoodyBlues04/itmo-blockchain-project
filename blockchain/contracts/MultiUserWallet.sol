// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.34;

import {IMultiUserWallet} from "./interfaces/IMultiUserWallet.sol";
import {AccountKeys} from "./lib/AccountKeys.sol";
import {PaymentRequests} from "./lib/PaymentRequests.sol";

contract MultiUserWallet is IMultiUserWallet {
    using AccountKeys for AccountKeys.Registry;
    using AccountKeys for AccountKey;
    using PaymentRequests for PaymentRequests.Registry;

    // properties

    uint256 private constant MAX_TRANSFER_BATCH_SIZE = 20;

    uint256 private totalBalances;
    PaymentRequests.Registry private paymentRequests;

    mapping(address => Account) private accounts;

    mapping(address => AccountKeys.Registry) private accountKeys;

    // modifiers

    modifier validAddress(address addr) {
        require(addr != address(0) && addr != address(this), InvalidAddress());
        _;
    }

    modifier existingAccount(address addr) {
        require(accounts[addr].exists, UnknownAddress());
        _;
    }

    modifier validBatchSize(uint256 size) {
        require(size > 0 && size <= MAX_TRANSFER_BATCH_SIZE, IllegalTransferBatchSize());
        _;
    }

    modifier positiveAmount(uint256 amount) {
        require(amount > 0, InvalidAmount());
        _;
    }

    // methods

    function deposit(address to)
        external
        payable
        validAddress(to)
        positiveAmount(msg.value)
    {
        Account storage account = accounts[to];
        bool isNewAccount = !account.exists;

        account.exists = true;
        account.balance += msg.value;
        totalBalances += msg.value;

        emit Deposited(msg.sender, to, msg.value);
        if (isNewAccount) emit Registered(to);
    }

    function transferInternal(
        address from,
        address to,
        uint256 amount
    )
        public
        validAddress(from)
        existingAccount(from)
    {
        validateTransfer(from, to, amount);
        debitAccount(from, amount, Operation.InternalTransfer);
        creditTransfer(from, to, amount);
    }

    function batchTransferInternal(address from, TransferItem[] calldata transfers)
        external
        validAddress(from)
        existingAccount(from)
        validBatchSize(transfers.length)
    {
        uint256 total;
        for (uint256 i = 0; i < transfers.length; ++i) {
            TransferItem calldata item = transfers[i];
            validateTransfer(from, item.to, item.amount);
            total += item.amount;
        }
        debitAccount(from, total, Operation.InternalTransfer);
        for (uint256 i = 0; i < transfers.length; ++i) {
            creditTransfer(from, transfers[i].to, transfers[i].amount);
        }
    }

    function createPaymentRequest(address payer, uint256 amount)
        external
        validAddress(payer)
        positiveAmount(amount)
        returns (uint256 requestId)
    {
        requestId = paymentRequests.create(msg.sender, payer, amount);
        emit PaymentRequestCreated(msg.sender, payer, requestId, amount);
    }

    function getPaymentRequest(uint256 requestId) external view returns (PaymentRequest memory) {
        return paymentRequests.getRequest(requestId);
    }

    function payPaymentRequest(uint256 requestId) external {
        PaymentRequest storage request = paymentRequests.markPaid(requestId);
        transferInternal(request.payer, request.requester, request.amount);
        emit PaymentRequestPaid(request.requester, request.payer, requestId);
    }

    function cancelPaymentRequest(uint256 requestId) external {
        PaymentRequest storage request = paymentRequests.cancel(requestId, msg.sender);
        emit PaymentRequestCancelled(request.requester, request.payer, requestId);
    }

    function withdraw(
        address from,
        address payable to,
        uint256 amount
    )
        external
        validAddress(from)
        existingAccount(from)
        validAddress(to)
        positiveAmount(amount)
    {
        debitAccount(from, amount, Operation.Withdraw);
        totalBalances -= amount;
        
        (bool success, ) = to.call{value: amount}("");
        if (!success) revert TransferFailed();
        
        emit Withdrawn(from, to, amount);
    }

    function setDailyLimit(uint256 amount)
        external
        existingAccount(msg.sender)
    {
        AccountSettings storage settings = accounts[msg.sender].settings;
        settings.dailyLimit = amount;
        emit SettingsUpdated(msg.sender, settings);
    }

    function setFrozen(address owner, bool isFrozen)
        external
        validAddress(owner)
        existingAccount(owner)
    {
        if (msg.sender != owner) {
            accountKeys[owner].requireAuthorizedKey(msg.sender, Operation.SetFrozen);
        }

        AccountSettings storage settings = accounts[owner].settings;
        settings.isFrozen = isFrozen;
        emit SettingsUpdated(owner, settings);
    }

    function getAccount(address addr)
        external
        view
        validAddress(addr)
        returns (Account memory)
    {
        return accounts[addr];
    }

    function createKey(
        bytes32 keyId,
        uint256 expiresAt,
        uint256 perTxLimit,
        uint256 totalBudget,
        Operation[] calldata operations
    )
        external
        existingAccount(msg.sender)
    {
        AccountKey memory key = accountKeys[msg.sender].create(keyId, expiresAt, perTxLimit, totalBudget, operations);

        emit KeyCreated(msg.sender, keyId, key);
    }

    function getKey(address account, bytes32 keyId)
        external
        view
        validAddress(account)
        existingAccount(account)
        returns (AccountKey memory)
    {
        return accountKeys[account].get(keyId);
    }

    function getKeys(address account)
        external
        view
        validAddress(account)
        existingAccount(account)
        returns (bytes32[] memory)
    {
        return accountKeys[account].list();
    }

    function grantKey(address delegate, bytes32 keyId)
        external
        validAddress(delegate)
        existingAccount(msg.sender)
    {
        accountKeys[msg.sender].grant(delegate, keyId);

        emit KeyGranted(msg.sender, delegate, keyId);
    }

    function revokeKey(address delegate, bytes32 keyId)
        external
        validAddress(delegate)
        existingAccount(msg.sender)
    {
        if (!accountKeys[msg.sender].revoke(delegate, keyId)) return;

        emit KeyRevoked(msg.sender, delegate, keyId);
    }

    // helper methods

    function validateTransfer(address from, address to, uint256 amount)
        private
        view
        validAddress(to)
        existingAccount(to)
        positiveAmount(amount)
    {
        require(from != to, InvalidAddress());
    }

    function creditTransfer(address from, address to, uint256 amount) private {
        accounts[to].balance += amount;
        emit InternalTransfer(from, to, amount);
    }

    function debitAccount(
        address from,
        uint256 amount,
        Operation operation
    )
        private
    {
        if (msg.sender != from) {
            AccountKey storage key = accountKeys[from].requireAuthorizedKey(msg.sender, operation);
            key.chargeBudget(amount);
        }

        Account storage account = accounts[from];
        require(account.balance >= amount, InsufficientBalance());
        require(!account.settings.isFrozen, AccountFrozen());

        DailyUsage memory usage = currentDailyUsage(account);
        uint256 limit = account.settings.dailyLimit;
        require(usage.spent <= limit && amount <= limit - usage.spent, DailyLimitExceeded());

        usage.spent += amount;
        account.dailyUsage = usage;
        account.balance -= amount;
    }

    function currentDailyUsage(Account storage account) private view returns (DailyUsage memory) {
        uint256 today = block.timestamp / 1 days;
        if (account.dailyUsage.day == today) return account.dailyUsage;
        return DailyUsage({day: today, spent: 0});
    }
}
