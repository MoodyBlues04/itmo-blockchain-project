# Multi-User ETH Wallet

## 0. Run the project locally

Use Node.js 24. Open two terminals at the project root.

1. **Start the local blockchain.** In terminal 1, run the commands below. Leave the node running. It prints funded test accounts and their private keys.

   ```bash
   cd blockchain
   npm ci
   npx hardhat node
   ```

2. **Deploy the smart contract.** In terminal 2, build and deploy the wallet to the running node. Copy the contract address printed after `MultiUserWallet`.

   ```bash
   cd blockchain
   npx hardhat build
   npx hardhat run scripts/deploy-wallet.ts --network localhost
   ```

3. **Start the frontend.** In terminal 2, run the following commands and open the local URL printed by Vite, usually `http://localhost:5173`.

   ```bash
   cd ../frontend
   npm ci
   npm run dev
   ```

4. **Set up MetaMask.** Unlock the browser extension. Add a network named `Local Hardhat` with RPC URL `http://127.0.0.1:8545`, chain ID `31337`, and currency symbol `ETH`. Select this network. Import a test account using one of the private keys printed in terminal 1, then select that account.

5. **Connect the frontend.** Paste the contract address from step 2 into **Contract address**, click **Connect wallet**, and approve the connection in MetaMask. Confirm that the page shows **Chain ID 31337** and that **Signer** matches the imported account.

6. **Test with two users.** Open a second browser profile with its own MetaMask extension and repeat steps 4–5. Use a **different test account’s private key**, the **same local network**, and the **same contract address**. Both users can now interact with the same wallet from separate windows.

## 1. Why we built this wallet

We built the wallet to make it easier to share access to ETH, control spending, and pay multiple people. The smart contract enforces the rules for each account.

| Problem | How the wallet addresses it |
|---|---|
| Sharing funds requires a way to control who can spend them. | Owners grant revocable permissions to another address. Each delegate signs with their own account and can perform only the operations the owner allows. |
| Shared spending can exceed the intended budget. | A daily limit covers spending by the owner and their delegates. Each delegated key also has an expiration date, a per-payment limit, and a total budget. The owner can freeze outgoing payments. |
| Paying many people individually requires repeated confirmations. | A batch distributes funds to up to 20 internal recipients in one transaction. If any transfer fails, the entire batch rolls back. |
| Coordinating a payment requires agreement on the payer, recipient, and amount. | A recipient can request a fixed amount from a specific payer. The payer can settle the request in one transaction, and the contract prevents duplicate payment. |

## 2. How the wallet is organized

The contract holds the ETH and tracks a separate balance for each owner. An Ethereum address can also act as a delegate or receive a payment request before it has an internal wallet account.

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

- **Account settings.** The daily limit covers outgoing payments by the owner and all delegates combined. Spending is counted per UTC day. Freezing the account blocks outgoing payments while still allowing incoming funds.
- **Delegated keys.** A key grants permission to transfer internally, withdraw ETH, or change the freeze flag. Each owner can assign one key at a time to a given delegate. Several delegates can share a key and draw from the same budget.
- **Payment requests.** Each request names one payer and one requester. It starts as `Open`. Payment moves the fixed amount from the payer’s internal balance to the requester’s and marks the request `Paid`. The requester can instead cancel an open request, making it `Cancelled`.

## 3. Using the wallet

### 3.1 Account overview and search

**Account overview** shows the selected account’s internal ETH balance, daily limit, spending today (UTC), remaining allowance, and freeze status.

![Internal balance, daily limit, and spending in Account overview](./img/01_account_overview.png)

Under **Active account**, **Signer** is the address connected through MetaMask. **Account owner** is the address whose balance and settings you are viewing. Enter an address and click **View account** to inspect it. Click **My account** to return to the signer’s account.

![Signer, account owner, and address search in Active account](./img/02_account_search.png)

### 3.2 Account settings

Enter a **New daily limit (ETH)** and click **Save limit**. The change takes effect immediately and preserves the amount already spent that day. Only the owner can change the limit. The owner or a delegate with freeze permission can freeze and unfreeze outgoing payments. A frozen account can still receive funds.

![Controls for the daily limit and spending freeze](./img/03_account_settings.png)

### 3.3 Account keys

Under **Temporary keys**, choose a key name, expiration, permissions, per-transaction limit, and total budget, then click **Create key**. To assign it, select the key under **Delegate access**, enter the delegate’s Ethereum address, choose **Grant key**, and click **Apply**. The delegate signs with their own MetaMask account. Choose **Revoke key** to remove that assignment. Delegates assigned the same key share its budget.

![Temporary key creation and assignment to a delegate](./img/04_account_keys.png)

### 3.4 Transfers and batch transfers

Under **Move ETH**, choose the action, enter the recipient and amount, and click **Review in wallet**. A deposit credits ETH to the recipient’s internal account. An internal transfer moves funds between two registered accounts. A withdrawal sends ETH from the selected account to an external address.

![Move ETH form with action, recipient, and amount](./img/05_move_eth.png)

For a **Batch transfer**, enter one recipient address and ETH amount per line. Check the displayed total, then click **Review batch in wallet**. One transaction covers up to 20 internal transfers. If any entry fails, the entire batch reverts.

![Batch transfer entries and total amount](./img/06_batch_transfer.png)

**To transfer as a delegate**, connect MetaMask with the address that received the key. In **Active account**, enter the owner’s address and click **View account**. Check that **Signer** shows the delegate and **Account owner** shows the owner. Submit the transfer and confirm in the delegate’s MetaMask. The contract looks up the assigned key automatically. Single and batch internal transfers require **Internal transfers** permission. Withdrawals require **ETH withdrawals** permission.

### 3.5 Payment requests

Enter the **Payer address** and **Amount (ETH)**, then click **Create request**. The request appears under **Issued** for the requester and **Incoming** for the payer. To settle it, the payer selects **Pay request** and confirms in MetaMask. The contract transfers the requested amount from the payer’s internal balance to the requester and marks the request **Paid** in the same transaction. A delegate with internal-transfer permission can also pay on the payer’s behalf. The requester can select **Cancel request** while the request is open.

![Payment request form and the Incoming and Issued lists](./img/07_payment_requests.png)

### 3.6 Account history

**Account history** shows events involving the selected account, newest first. After a payment, click **Refresh** under **Active account** to see the transfer and settlement events. **Load older blocks** retrieves earlier activity, including earlier requests for the **Incoming** and **Issued** lists.

![Account history showing events and the block range](./img/08_history.png)
