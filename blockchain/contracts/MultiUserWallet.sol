// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.34;

contract MultiUserWallet {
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
        uint256 expiresAt; // expiration timestamp
        Operation[] operations;

        bool exists;
    }

    // properties

    uint256 private totalBalances;

    mapping(address => Account) private accounts;

    /// @notice accountKeys[user][keyId] = key
    mapping(address => mapping(bytes32 => AccountKey)) accountKeys;
    /// @notice accountKeyIds[user] = keyId[]
    mapping(address => bytes32[]) accountKeyIds;
    /// @notice grantedKeys[user][delegate] = keyId
    mapping(address => mapping(address => bytes32)) grantedKeys;

    // events

    event Registered(address indexed addr);

    event Deposited(address indexed sender, address indexed to, uint256 amount);

    event InternalTransfer(address indexed from, address indexed to, uint256 amount);

    event Withdrawn(address indexed from, address indexed to, uint256 amount);

    event SettingsUpdated(address indexed addr, AccountSettings newSettings);

    event KeyCreated(address indexed owner, bytes32 indexed keyId, AccountKey key);

    event KeyGranted(address indexed owner, address indexed delegate, bytes32 keyId);

    event KeyRevoked(address indexed owner, address indexed delegate, bytes32 keyId);

    // errors

    /// @notice The address is invalid (e g zero-address)
    error InvalidAddress();

    /// @notice The account doesnt exist
    error UnknownAddress();

    /// @notice The amount is illegal (e g non-positive)
    error InvalidAmount();

    /// @notice User is unauthorized to perform an action
    error Unauthorized(string description);

    /// @notice Not enough funds for transfer
    error InsufficientBalance();

    /// @notice Account frozen and any transfer is restricted
    error AccountFrozen();

    /// @notice Account transfer limits exceed
    error TransferLimitExceed();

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

    /// @notice Passed timestamp is illegal
    error IllegalTimestamp();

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
        external
        validAddress(from)
        existingAccount(from)
        validAddress(to)
        existingAccount(to)
        positiveAmount(amount)
    {
        require(from != to, InvalidAddress());

        debitAccount(msg.sender, from, amount);
        accounts[to].balance += amount;

        emit InternalTransfer(from, to, amount);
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
        debitAccount(msg.sender, from, amount);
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

    function setFrozen(bool isFrozen)
        external
        existingAccount(msg.sender)
    {
        AccountSettings storage settings = accounts[msg.sender].settings;
        settings.isFrozen = isFrozen;
        emit SettingsUpdated(msg.sender, settings);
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
        AccountKey memory key = AccountKey(
            perTxLimit,
            totalBudget,
            expiresAt,
            operations,
            true
        );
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

    function grantKey(address to, bytes32 keyId)
        external
        validAddress(to)
        existingAccount(msg.sender)
        validKeyId(keyId)
        existingKey(msg.sender, keyId)
        nonExpiredKey(msg.sender, keyId)
    {
        grantedKeys[msg.sender][to] = keyId;

        emit KeyGranted(msg.sender, to, keyId);
    }

    function revokeKey(address to, bytes32 keyId)
        external
        validAddress(to)
        existingAccount(msg.sender)
        validKeyId(keyId)
        existingKey(msg.sender, keyId)
    {
        if (grantedKeys[msg.sender][to] != keyId) return;

        grantedKeys[msg.sender][to] = bytes32(0);

        emit KeyRevoked(msg.sender, to, keyId);
    }

    // helper methods

    function debitAccount(
        address sender,
        address from,
        uint256 amount
    )
        private
    {
        require(from == sender, Unauthorized("Only address owner can transfer money"));

        Account storage account = accounts[from];
        require(account.balance >= amount, InsufficientBalance());
        require(!account.settings.isFrozen, AccountFrozen());

        DailyUsage memory usage = getDailyUsage(account);
        uint256 limit = account.settings.dailyLimit;
        require(usage.spent <= limit && amount <= limit - usage.spent, TransferLimitExceed());

        usage.spent += amount;
        account.dailyUsage = usage;
        account.balance -= amount;
    }

    function getDailyUsage(Account storage account) private view returns (DailyUsage memory) {
        uint256 today = block.timestamp / 1 days;
        if (account.dailyUsage.day == today) return account.dailyUsage;
        return DailyUsage({day: today, spent: 0});
    }
}
