// SPDX-License-Identifier: UNLICENSED
pragma solidity ^0.8.34;

import {IMultiUserWallet} from "../interfaces/IMultiUserWallet.sol";
import {IdAutoGenerator} from "./IdAutoGenerator.sol";

library PaymentRequests {
    using IdAutoGenerator for IdAutoGenerator.Seq;

    struct Registry {
        /// @notice Issues sequential request IDs starting at 1.
        IdAutoGenerator.Seq idSeq;
        /// @notice A zero requester marks an unused ID.
        mapping(uint256 => IMultiUserWallet.PaymentRequest) byId;
    }

    function create(Registry storage self, address requester, address payer, uint256 amount)
        internal
        returns (uint256 requestId)
    {
        require(payer != requester, IMultiUserWallet.InvalidAddress());
        requestId = self.idSeq.next();
        self.byId[requestId] = IMultiUserWallet.PaymentRequest({
            requester: requester,
            payer: payer,
            amount: amount,
            status: IMultiUserWallet.RequestStatus.Open
        });
    }

    function markPaid(Registry storage self, uint256 requestId)
        internal
        returns (IMultiUserWallet.PaymentRequest storage request)
    {
        request = requireRequest(self, requestId, IMultiUserWallet.RequestStatus.Open);
        request.status = IMultiUserWallet.RequestStatus.Paid;
    }

    function cancel(Registry storage self, uint256 requestId, address caller)
        internal
        returns (IMultiUserWallet.PaymentRequest storage request)
    {
        request = requireRequest(self, requestId, IMultiUserWallet.RequestStatus.Open);
        require(caller == request.requester, IMultiUserWallet.IllegalPaymentRequestAccess());
        request.status = IMultiUserWallet.RequestStatus.Cancelled;
    }

    function requireRequest(Registry storage self, uint256 requestId, IMultiUserWallet.RequestStatus expectedStatus)
        private
        view
        returns (IMultiUserWallet.PaymentRequest storage request)
    {
        request = getRequest(self, requestId);
        require(request.status == expectedStatus, IMultiUserWallet.UnexpectedRequestStatus(expectedStatus, request.status));
    }

    function getRequest(Registry storage self, uint256 requestId)
        internal
        view
        returns (IMultiUserWallet.PaymentRequest storage request)
    {
        request = self.byId[requestId];
        require(request.requester != address(0), IMultiUserWallet.UnknownPaymentRequest());
    }
}
