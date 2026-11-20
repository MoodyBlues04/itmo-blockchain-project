// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.34;

contract MultiUserWallet {
    // data-types

    struct AccountSettings {
        uint dailyLimit;
        bool isFrozen;
    }

    struct Account {
        uint balance;
        bool exists;
        AccountSettings settings;
    }

    // properties

    uint private totalBalances;

    mapping(address => Account) private accounts;

    // events

    event Registered(address indexed addr);

    event Deposited(address indexed sender, address indexed to, uint amount);

    event InternalTransfer(address indexed from, address indexed to, uint amount);

    event ExternalTransfer(address indexed from, address indexed to, uint amount);

    event SettingsUpdate(address indexed addr, AccountSettings newSettings);

    // errors

    /// @notice The address is invalid (e g zero-address)
    error InvalidAddress();

    /// @notice The account doesnt exist
    error UnknownAddress();

    /// @notice The amount is illegal (e g non-positive)
    error InvalidAmount();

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

    modifier positiveAmount(uint amount) {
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
        uint amount
    )
        external
        validAddress(from)
        existingAccount(from)
        validAddress(to)
        existingAccount(to)
        positiveAmount(amount)
    {
        // todo надо проверять суточный лимит
        // todo надо проверять frozen ли

        // todo add proper errors
        require(from == msg.sender, "temporary check while keys are not supported");
        require(accounts[from].balance >= amount, "not enough funds");

        accounts[from].balance -= amount;
        accounts[to].balance += amount;

        emit InternalTransfer(from, to, amount);
    }

    function withdraw(
        address from,
        address payable to,
        uint amount
    )
        external
        validAddress(from)
        existingAccount(from)
        validAddress(to)
        positiveAmount(amount)
    {
        // todo надо проверять суточный лимит
        // todo надо проверять frozen ли
        require(from == msg.sender, "temporary check while keys are not supported");
        require(accounts[from].balance >= amount, "not enough funds");

        accounts[from].balance -= amount;
        totalBalances -= amount;
        
        (bool success, ) = to.call{value: amount}("");
        if (!success) revert TransferFailed();
        
        emit ExternalTransfer(from, to, amount);
    }

    function setDailyLimit(uint amount)
        external
        existingAccount(msg.sender)
    {
        AccountSettings storage settings = accounts[msg.sender].settings;
        settings.dailyLimit = amount;
        emit SettingsUpdate(msg.sender, settings);
    }

    function setFrozen(bool isFrozen)
        external
        existingAccount(msg.sender)
    {
        AccountSettings storage settings = accounts[msg.sender].settings;
        settings.isFrozen = isFrozen;
        emit SettingsUpdate(msg.sender, settings);
    }

    function getAccount(address addr)
        external
        view
        validAddress(addr)
        returns(Account memory)
    {
        return accounts[addr];
    }
}
