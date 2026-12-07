# Multi-User ETH Wallet — Project Report

## Problem Statement

Sharing the private key of an Ethereum account gives another person the ability to sign transactions as the account holder. The private key alone cannot restrict that person to a particular operation, spending amount, or time period.

Our team decided to explore a way to address this limitation by building a wallet that lets owners grant specific permissions and set spending limits for each delegate. The project also addresses two payment workflows: distributing ETH to multiple recipients in one transaction and tracking a payment request from creation to settlement or cancellation.

## Objectives and Scope

The objective was to implement a multi-user wallet for native ETH. One smart contract holds the funds and maintains a separate balance for each owner. Owners can spend their funds directly or authorize another Ethereum address to act on their behalf.

The project includes the Solidity contract, a Hardhat deployment script and test suite, and a browser application built with Vite and ethers.js. MetaMask signs transactions. The frontend reads contract state and events through Ethereum RPC. The demonstration uses a local Hardhat network.

## Requirements

### Functional requirements

| Area | Required behavior |
|---|---|
| Funds | Deposit ETH for a beneficiary, transfer funds between registered accounts, and withdraw ETH to an external address. The first deposit opens the beneficiary’s account. |
| Account controls | Apply one daily spending limit to owner and delegate payments. Freezing an account must block outgoing payments while permitting incoming funds. |
| Delegation | Let owners create, grant, and revoke temporary spending permissions. Enforce each key’s allowed operations, expiration, per-transaction limit, and total budget. |
| Batch transfers | Process 1–20 internal transfer items in one transaction. Check the owner’s daily allowance and the delegate’s limits against the batch total. |
| Payment requests | Record a requester, payer, and fixed amount. Allow the payer or an authorized delegate to settle an open request, and the requester to cancel it. |
| Inspection | Display balances, spending allowances, keys, requests, and account history. Viewing another account grants no spending authority. |

### Non-functional requirements

- **Authorization.** Check each debit against the owner of the funds and the requested operation.
- **Accounting integrity.** ETH held by the contract must cover the sum of internal balances. Internal transfers must preserve that sum.
- **Atomicity.** A failed transaction must roll back balance changes, spending counters, and request status. A batch must succeed or revert as a whole.
- **Bounded processing.** Updating one account must not require scanning all accounts or assigned keys. Batch processing is bounded by the maximum of 20 items.

## Approach and Design

The signer submits the transaction, the owner supplies the internal balance, and the recipient receives the funds. For a delegated payment, the contract looks up the signer’s assignment in the owner’s key registry. The delegate signs with their own Ethereum account.

| Component | Responsibility |
|---|---|
| `IMultiUserWallet` | Defines the public functions, shared types, events, and wallet-level errors. |
| `MultiUserWallet` | Holds ETH, maintains internal balances, enforces account spending rules, and emits events. |
| `AccountKeys` | Manages key definitions and delegate assignments. Checks permissions, expiration, and spending budgets. |
| `PaymentRequests` and `IdAutoGenerator` | Allocate request IDs and enforce the request lifecycle. |
| Browser frontend | Prepares transactions, requests signatures, reads account state, and retrieves event history. |

### Entity model

```mermaid
classDiagram
    direction LR

    class EthereumAddress {
        address value
    }

    class WalletAccount {
        ETH balance
        ETH spentTodayUTC
    }

    class AccountSettings {
        ETH dailyLimit
        bool isFrozen
    }

    class AccountKey {
        ID keyId
        OperationSet permissions
        Timestamp expiresAt
        ETH perTransactionLimit
        ETH totalBudget
        ETH spentBudget
    }

    class PaymentRequest {
        ID requestId
        ETH amount
        RequestStatus status
    }

    EthereumAddress "1" -- "0..1" WalletAccount : owns
    WalletAccount "1" *-- "1" AccountSettings : has
    WalletAccount "1" *-- "0..*" AccountKey : defines
    AccountKey "0..*" -- "0..*" EthereumAddress : granted to
    EthereumAddress "1" -- "0..*" PaymentRequest : requester
    EthereumAddress "1" -- "0..*" PaymentRequest : payer
```

An Ethereum address can own one internal account and act as a delegate for other accounts. Each wallet account has its own balance and spending settings. The owner defines temporary keys and assigns them to delegate addresses. Each owner–delegate pair has at most one assigned key. Delegates assigned the same key share its budget. A payment request connects two addresses: settlement debits the payer’s internal account and credits the requester’s.

## Implementation

**ETH accounting.** `deposit(to)` credits `msg.value` to the beneficiary and increases `totalBalances`, the aggregate amount credited to users. Internal transfers debit one ledger entry and credit another while the ETH stays in the contract. A withdrawal reduces the sender’s balance and `totalBalances` before making the external ETH call. If the recipient rejects the payment, the transaction reverts.

**Spending controls.** All outgoing payments use a common debit routine. It checks authorization, available funds, freeze status, and the remaining daily allowance. Delegated payments also consume the assigned key’s budget. Daily spending is tracked by UTC calendar day. A new account starts with a zero limit. Changing the limit takes effect immediately and preserves the amount already spent that day. A delegate with `SetFrozen` permission can change the freeze flag without consuming a spending allowance.

**Batch payments and requests.** `batchTransferInternal` validates every item, debits the total once, and credits each recipient. Creating a request records its terms without reserving funds. Settlement changes the status from `Open` to `Paid` and performs an internal transfer in the same transaction. If the transfer fails, the request remains `Open`. Cancellation by the requester changes it to `Cancelled`. Both terminal states prevent a second settlement.

### Frontend implementation

The frontend is a single-page application written in vanilla JavaScript and built with Vite. It uses ethers.js to connect the deployed contract to the provider exposed by MetaMask. The application tracks the connected signer separately from the account selected for viewing. This lets a delegate inspect an owner’s balance and act on that account while signing with their own address.

| Module | Responsibility |
|---|---|
| `main.js` | Coordinates the wallet session, selected account, and form submissions. Handles account and network changes, waits for transaction confirmation, and refreshes the displayed state. |
| `wallet.js` | Creates the ethers.js provider and contract instance from the ABI. Reads account data and keys at a common block, retrieves event logs in pages of up to 500 blocks, and decodes contract errors for display. |
| `transactions.js` | Converts form inputs into contract methods and arguments. For a batch, it parses each recipient and converts the ETH amount to wei. It provides the signer and network check used before submission. |
| `view.js` | Updates the HTML interface from the retrieved data. Renders balances, key permissions, incoming and issued requests, and history. Displays the batch total before submission. |

For a delegated transfer, the form supplies the selected owner as `from`. Before asking MetaMask to sign, the application checks that the active signer and network still match the session. The contract checks the signer’s permissions and spending limits. After confirmation, the frontend reads the updated account state and event history from the node.

### Automated tests

The Hardhat suite covers deposits, withdrawals, UTC spending limits, key expiration and revocation, shared budgets, request settlement, and batch rollback. Frontend tests use Vitest to check ETH-to-wei conversion, batch arguments, error decoding, and reconstruction of account history from event logs.

## Conclusion

The project demonstrates how an account owner can share access to ETH while retaining control over who can spend it and how much they can spend. Each delegate signs with their own Ethereum address. The contract checks the assigned permissions, expiration time, and remaining budget on every delegated payment. The owner can revoke one delegate’s access without moving funds or affecting other delegates.

A single debit routine applies the account’s daily limit and freeze setting across withdrawals, internal transfers, batches, and payment requests. A batch of up to 20 transfers counts against the spending limits as one combined amount. Settling a payment request moves the funds and records the payment in the same transaction. If the transfer fails, the request stays open and can be retried.

The frontend makes this separation of roles visible by displaying both the connected signer and the selected account owner. It reads balances and permissions directly from the contract and reconstructs account history from events. This allows the application to operate without a separate backend, with one practical trade-off: retrieving older activity requires additional RPC queries.
