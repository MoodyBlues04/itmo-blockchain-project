// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.34;

library IdAutoGenerator {
    struct Seq {
        uint256 lastId;
    }

    function next(Seq storage self) internal returns (uint256) {
        return ++self.lastId;
    }
}
