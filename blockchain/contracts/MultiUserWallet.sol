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
        bool exists;
        AccountSettings settings;
        /// @notice Usage on the UTC day of the last successful debit. If that day is in the past, today's spending is zero.
        DailyUsage dailyUsage;
    }

    // properties

    uint256 private totalBalances;

    mapping(address => Account) private accounts;

    // events

    event Registered(address indexed addr);

    event Deposited(address indexed sender, address indexed to, uint256 amount);

    event InternalTransfer(address indexed from, address indexed to, uint256 amount);

    event Withdrawn(address indexed from, address indexed to, uint256 amount);

    event SettingsUpdated(address indexed addr, AccountSettings newSettings);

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

    // modifiers

    modifier validAddress(address addr) {
        require(addr != address(0) && addr != address(this), InvalidAddress());
        _;
    }

    modifier existingAccount(address addr) {
        require(accounts[addr].exists, UnknownAddress());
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
