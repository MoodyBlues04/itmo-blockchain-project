// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.34;

import {IMultiUserWallet} from "../interfaces/IMultiUserWallet.sol";

library AccountKeys {
    struct Registry {
        mapping(bytes32 => IMultiUserWallet.AccountKey) keys;
        bytes32[] keyIds;
        mapping(address => bytes32) grantedKeys;
    }

    /// @notice KeyId duplicate occured
    error KeyIdDuplicate();

    /// @notice The account doesnt have specified keyId
    error UnknownAccountKey();

    /// @notice Unsupported keyId value (e g zero)
    error InvalidAccountKey();

    /// @notice IMultiUserWallet.AccountKey expired
    error ExpiredAccountKey();

    /// @notice The amount exceeds the per-operation limit or remaining key budget.
    error KeyLimitExceeded();

    /// @notice Passed timestamp is illegal
    error IllegalTimestamp();

    function create(
        Registry storage self,
        bytes32 keyId,
        uint256 expiresAt,
        uint256 perTxLimit,
        uint256 totalBudget,
        IMultiUserWallet.Operation[] calldata operations
    ) internal returns (IMultiUserWallet.AccountKey memory key) {
        require(keyId != bytes32(0), InvalidAccountKey());
        require(!self.keys[keyId].exists, KeyIdDuplicate());
        require(block.timestamp < expiresAt, IllegalTimestamp());

        key = IMultiUserWallet.AccountKey({
            perTxLimit: perTxLimit,
            totalBudget: totalBudget,
            spentBudget: 0,
            expiresAt: expiresAt,
            permissions: permissionsFromOperations(operations),
            exists: true
        });
        self.keys[keyId] = key;
        self.keyIds.push(keyId);
    }

    function get(Registry storage self, bytes32 keyId) internal view returns (IMultiUserWallet.AccountKey storage key) {
        require(keyId != bytes32(0), InvalidAccountKey());
        key = self.keys[keyId];
        require(key.exists, UnknownAccountKey());
    }

    function list(Registry storage self) internal view returns (bytes32[] memory) {
        return self.keyIds;
    }

    function grant(Registry storage self, address delegate, bytes32 keyId) internal {
        IMultiUserWallet.AccountKey storage key = get(self, keyId);
        require(block.timestamp < key.expiresAt, ExpiredAccountKey());
        self.grantedKeys[delegate] = keyId;
    }

    function revoke(Registry storage self, address delegate, bytes32 keyId) internal returns (bool) {
        get(self, keyId);
        if (self.grantedKeys[delegate] != keyId) return false;

        delete self.grantedKeys[delegate];
        return true;
    }

    function requireAuthorizedKey(Registry storage self, address delegate, IMultiUserWallet.Operation operation)
        internal
        view
        returns (IMultiUserWallet.AccountKey storage key)
    {
        key = self.keys[self.grantedKeys[delegate]];
        require(
            key.exists && block.timestamp < key.expiresAt && hasOperation(key.permissions, operation),
            IMultiUserWallet.Unauthorized(operation)
        );
    }

    function chargeBudget(IMultiUserWallet.AccountKey storage key, uint256 amount) internal {
        require(amount <= key.perTxLimit, KeyLimitExceeded());
        require(amount <= key.totalBudget - key.spentBudget, KeyLimitExceeded());
        key.spentBudget += amount;
    }

    function hasOperation(uint8 permissions, IMultiUserWallet.Operation operation) private pure returns (bool) {
        return (permissions & operationBit(operation)) != 0;
    }

    function permissionsFromOperations(IMultiUserWallet.Operation[] calldata operations)
        private
        pure
        returns (uint8 permissions)
    {
        for (uint256 i = 0; i < operations.length; ++i) {
            permissions |= operationBit(operations[i]);
        }
    }

    function operationBit(IMultiUserWallet.Operation operation) private pure returns (uint8) {
        return uint8(1 << uint256(operation));
    }
}
