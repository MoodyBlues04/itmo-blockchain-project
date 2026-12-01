// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.34;

import {IdAutoGenerator} from "./lib/IdAutoGenerator.sol";

contract MultiUserWallet {
    using IdAutoGenerator for IdAutoGenerator.Seq;

    // data-types

    struct AccountSettings {
        uint256 dailyLimit;
        bool isFrozen;
    }

    struct DailyUsage {
        uint256 day;   // UTC day of the last successful debit, counted from the Unix epoch
        uint256 spent; // wei debited on that day
    }

    struct Account {
        uint256 balance;
        AccountSettings settings;
        /// @notice Usage on the UTC day of the last successful debit. If that day is in the past, today's spending is zero.
        DailyUsage dailyUsage;
        
        bool exists;
    }

    enum Operation {
        InternalTransfer,
        Withdraw,
        SetFrozen
    }

    struct AccountKey {
        uint256 perTxLimit;
        uint256 totalBudget;
        uint256 spentBudget;
        uint256 expiresAt; // expiration timestamp
        uint8 permissions;

        bool exists;
    }

    enum RequestStatus { Open, Paid, Cancelled }

    struct PaymentRequest {
        address requester;
        address payer;
        uint256 amount;
        RequestStatus status;
    }

    struct TransferItem {
        address to;
        uint256 amount;
    }

    // properties

    uint256 private constant MAX_BATCH_SIZE = 20;

    uint256 private totalBalances;
    /// @notice Issues sequential payment request IDs starting at 1.
    IdAutoGenerator.Seq private paymentRequestIdSeq;
    /// @notice Requests by ID. A zero requester marks an unused ID.
    mapping(uint256 => PaymentRequest) private paymentRequests;

    mapping(address => Account) private accounts;

    /// @notice accountKeys[user][keyId] = key
    mapping(address => mapping(bytes32 => AccountKey)) private accountKeys;
    /// @notice accountKeyIds[user] = keyId[]
    mapping(address => bytes32[]) private accountKeyIds;
    /// @notice grantedKeys[user][delegate] = keyId
    mapping(address => mapping(address => bytes32)) private grantedKeys;

    // events

    event Registered(address indexed addr);

    event Deposited(address indexed sender, address indexed to, uint256 amount);

    event InternalTransfer(address indexed from, address indexed to, uint256 amount);

    event Withdrawn(address indexed from, address indexed to, uint256 amount);

    event SettingsUpdated(address indexed addr, AccountSettings newSettings);

    event KeyCreated(address indexed owner, bytes32 indexed keyId, AccountKey key);

    event KeyGranted(address indexed owner, address indexed delegate, bytes32 keyId);

    event KeyRevoked(address indexed owner, address indexed delegate, bytes32 keyId);

    event PaymentRequestCreated(address indexed requester, address indexed payer, uint256 indexed requestId, uint256 amount);
    event PaymentRequestPaid(address indexed requester, address indexed payer, uint256 indexed requestId);
    event PaymentRequestCancelled(address indexed requester, address indexed payer, uint256 indexed requestId);

    // errors

    /// @notice The address is invalid (e g zero-address)
    error InvalidAddress();

    /// @notice The account doesnt exist
    error UnknownAddress();

    /// @notice The amount is illegal (e g non-positive)
    error InvalidAmount();

    /// @notice User is unauthorized to perform an action
    error Unauthorized(Operation operation);

    /// @notice Not enough funds for transfer
    error InsufficientBalance();

    /// @notice Outgoing transfers are disabled for this account.
    error AccountFrozen();

    /// @notice The amount exceeds the remaining daily limit for this account.
    error DailyLimitExceeded();

    /// @notice ETH transfer failed
    error TransferFailed();

    /// @notice KeyId duplicate occured
    error KeyIdDuplicate();

    /// @notice The account doesnt have specified keyId
    error UnknownAccountKey();

    /// @notice Unsupported keyId value (e g zero)
    error InvalidAccountKey();

    /// @notice AccountKey expired
    error ExpiredAccountKey();

    /// @notice The amount exceeds the per-operation limit or remaining key budget.
    error KeyLimitExceeded();

    /// @notice Passed timestamp is illegal
    error IllegalTimestamp();

    error UnknownPaymentRequest();
    error UnexpectedRequestStatus(RequestStatus expected, RequestStatus actual);
    error IllegalPaymentRequestAccess();
    error IllegalTransferBatchSize();

    // modifiers

    modifier validAddress(address addr) {
        require(addr != address(0) && addr != address(this), InvalidAddress());
        _;
    }

    modifier existingAccount(address addr) {
        require(accounts[addr].exists, UnknownAddress());
        _;
    }

    modifier validKeyId(bytes32 keyId) {
        require(keyId != bytes32(0), InvalidAccountKey());
        _;
    }

    modifier existingKey(address account, bytes32 keyId) {
        require(accountKeys[account][keyId].exists, UnknownAccountKey());
        _;
    }

    modifier nonExistingKey(address account, bytes32 keyId) {
        require(!accountKeys[account][keyId].exists, KeyIdDuplicate());
        _;
    }

    modifier nonExpiredKey(address account, bytes32 keyId) {
        require(block.timestamp < accountKeys[account][keyId].expiresAt, ExpiredAccountKey());
        _;
    }


    modifier validBatchSize(uint256 size) {
        require(size > 0 && size <= MAX_BATCH_SIZE, IllegalTransferBatchSize());
        _;
    }

    modifier positiveAmount(uint256 amount) {
        require(amount > 0, InvalidAmount());
        _;
    }

    modifier futureTimestamp(uint256 timestamp) {
        require(block.timestamp < timestamp, IllegalTimestamp());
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
        require(payer != msg.sender, InvalidAddress());
        requestId = paymentRequestIdSeq.next();
        paymentRequests[requestId] = PaymentRequest(msg.sender, payer, amount, RequestStatus.Open);
        emit PaymentRequestCreated(msg.sender, payer, requestId, amount);
    }

    function getPaymentRequest(uint256 requestId) external view returns (PaymentRequest memory) {
        return getRequest(requestId);
    }

    function payPaymentRequest(uint256 requestId) external {
        PaymentRequest storage request = requireRequest(requestId, RequestStatus.Open);
        transferInternal(request.payer, request.requester, request.amount);
        request.status = RequestStatus.Paid;
        emit PaymentRequestPaid(request.requester, request.payer, requestId);
    }

    function cancelPaymentRequest(uint256 requestId) external {
        PaymentRequest storage request = requireRequest(requestId, RequestStatus.Open);
        require(msg.sender == request.requester, IllegalPaymentRequestAccess());
        request.status = RequestStatus.Cancelled;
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
            requireAuthorizedKey(owner, Operation.SetFrozen);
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
        validKeyId(keyId)
        nonExistingKey(msg.sender, keyId)
        futureTimestamp(expiresAt)
    {
        AccountKey memory key = AccountKey({
            perTxLimit: perTxLimit,
            totalBudget: totalBudget,
            spentBudget: 0,
            expiresAt: expiresAt,
            permissions: permissionsFromOperations(operations),
            exists: true
        });
        accountKeys[msg.sender][keyId] = key;
        accountKeyIds[msg.sender].push(keyId);

        emit KeyCreated(msg.sender, keyId, key);
    }

    function getKey(address account, bytes32 keyId)
        external
        view
        validAddress(account)
        existingAccount(account)
        validKeyId(keyId)
        existingKey(account, keyId)
        returns (AccountKey memory)
    {
        return accountKeys[account][keyId];
    }

    function getKeys(address account)
        external
        view
        validAddress(account)
        existingAccount(account)
        returns (bytes32[] memory)
    {
        return accountKeyIds[account];
    }

    function grantKey(address delegate, bytes32 keyId)
        external
        validAddress(delegate)
        existingAccount(msg.sender)
        validKeyId(keyId)
        existingKey(msg.sender, keyId)
        nonExpiredKey(msg.sender, keyId)
    {
        grantedKeys[msg.sender][delegate] = keyId;

        emit KeyGranted(msg.sender, delegate, keyId);
    }

    function revokeKey(address delegate, bytes32 keyId)
        external
        validAddress(delegate)
        existingAccount(msg.sender)
        validKeyId(keyId)
        existingKey(msg.sender, keyId)
    {
        if (grantedKeys[msg.sender][delegate] != keyId) return;

        grantedKeys[msg.sender][delegate] = bytes32(0);

        emit KeyRevoked(msg.sender, delegate, keyId);
    }

    // helper methods

    function requireRequest(uint256 requestId, RequestStatus expectedStatus) private view returns (PaymentRequest storage request) {
        request = getRequest(requestId);
        require(request.status == expectedStatus, UnexpectedRequestStatus(expectedStatus, request.status));
    }

    function getRequest(uint256 requestId) private view returns (PaymentRequest storage request) {
        request = paymentRequests[requestId];
        require(request.requester != address(0), UnknownPaymentRequest());
    }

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
            AccountKey storage key = requireAuthorizedKey(from, operation);
            chargeKeyBudget(key, amount);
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

    function requireAuthorizedKey(address owner, Operation operation)
        private
        view
        returns (AccountKey storage key)
    {
        key = accountKeys[owner][grantedKeys[owner][msg.sender]];
        require(isActiveKey(key) && hasOperation(key.permissions, operation), Unauthorized(operation));
    }

    function chargeKeyBudget(AccountKey storage key, uint256 amount) private {
        require(amount <= key.perTxLimit, KeyLimitExceeded());
        require(amount <= key.totalBudget - key.spentBudget, KeyLimitExceeded());
        key.spentBudget += amount;
    }

    function isActiveKey(AccountKey storage key) private view returns (bool) {
        return key.exists && key.expiresAt > block.timestamp;
    }

    function currentDailyUsage(Account storage account) private view returns (DailyUsage memory) {
        uint256 today = block.timestamp / 1 days;
        if (account.dailyUsage.day == today) return account.dailyUsage;
        return DailyUsage({day: today, spent: 0});
    }

    function hasOperation(uint8 permissions, Operation operation) private pure returns (bool) {
        return (permissions & operationBit(operation)) != 0;
    }

    function permissionsFromOperations(Operation[] calldata operations)
        private
        pure
        returns (uint8 permissions)
    {
        for (uint256 i = 0; i < operations.length; ++i) {
            permissions |= operationBit(operations[i]);
        }
    }

    function operationBit(Operation operation) private pure returns (uint8) {
        return uint8(1 << uint256(operation));
    }
}
