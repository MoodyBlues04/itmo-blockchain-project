// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.34;

interface IMultiUserWallet {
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

    error UnknownPaymentRequest();
    error UnexpectedRequestStatus(RequestStatus expected, RequestStatus actual);
    error IllegalPaymentRequestAccess();
    error IllegalTransferBatchSize();

    function deposit(address to) external payable;

    function transferInternal(
        address from,
        address to,
        uint256 amount
    ) external;

    function batchTransferInternal(address from, TransferItem[] calldata transfers) external;

    function createPaymentRequest(address payer, uint256 amount) external returns (uint256 requestId);

    function getPaymentRequest(uint256 requestId) external view returns (PaymentRequest memory);

    function payPaymentRequest(uint256 requestId) external;

    function cancelPaymentRequest(uint256 requestId) external;

    function withdraw(
        address from,
        address payable to,
        uint256 amount
    ) external;

    function setDailyLimit(uint256 amount) external;

    function setFrozen(address owner, bool isFrozen) external;

    function getAccount(address addr) external view returns (Account memory);

    function createKey(
        bytes32 keyId,
        uint256 expiresAt,
        uint256 perTxLimit,
        uint256 totalBudget,
        Operation[] calldata operations
    ) external;

    function getKey(address account, bytes32 keyId) external view returns (AccountKey memory);

    function getKeys(address account) external view returns (bytes32[] memory);

    function grantKey(address delegate, bytes32 keyId) external;

    function revokeKey(address delegate, bytes32 keyId) external;
}
