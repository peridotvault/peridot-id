// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Test} from "forge-std/Test.sol";
import {PeridotEscrow} from "../../src/escrow/PeridotEscrow.sol";

contract MockEscrowERC20 {
    string public constant name = "MockEscrowERC20";
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
    }

    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        return true;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        _move(msg.sender, to, amount);
        return true;
    }

    function transferFrom(address from, address to, uint256 amount) external virtual returns (bool) {
        uint256 allowed = allowance[from][msg.sender];
        if (allowed != type(uint256).max) allowance[from][msg.sender] = allowed - amount;
        _move(from, to, amount);
        return true;
    }

    function _move(address from, address to, uint256 amount) internal {
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
    }
}

contract FeeOnTransferToken is MockEscrowERC20 {
    function transferFrom(address from, address to, uint256 amount) external override returns (bool) {
        uint256 allowed = allowance[from][msg.sender];
        if (allowed != type(uint256).max) allowance[from][msg.sender] = allowed - amount;
        uint256 moved = amount - 1;
        balanceOf[from] -= amount;
        balanceOf[to] += moved;
        return true;
    }
}

contract FalseReturnToken is MockEscrowERC20 {
    function transferFrom(address, address, uint256) external pure override returns (bool) {
        return false;
    }
}

contract RevertingReceiver {
    receive() external payable {
        revert("no eth");
    }
}

contract ReentrantBeneficiary {
    PeridotEscrow public immutable escrow;
    uint256 public id;
    bool public reentered;

    constructor(PeridotEscrow escrow_) {
        escrow = escrow_;
    }

    function accept(uint256 id_) external {
        id = id_;
        escrow.accept(id_);
    }

    receive() external payable {
        if (!reentered) {
            reentered = true;
            // Must fail (escrow already settled / guard) and must not move funds twice.
            (bool ok,) = address(escrow).call(abi.encodeCall(PeridotEscrow.claim, (id)));
            require(!ok, "reentrant claim should fail");
        }
    }
}

contract PeridotEscrowTest is Test {
    PeridotEscrow escrow;
    MockEscrowERC20 token;
    FeeOnTransferToken feeToken;
    FalseReturnToken falseToken;

    address depositor = address(0xA11CE);
    address beneficiary = address(0xB0B);
    address stranger = address(0xC0FFEE);
    address feeRecipient = address(0xFEE);
    uint64 deadline = 1_000_100;

    function setUp() public {
        vm.warp(1_000_000);
        escrow = new PeridotEscrow(feeRecipient);
        token = new MockEscrowERC20();
        feeToken = new FeeOnTransferToken();
        falseToken = new FalseReturnToken();
        vm.deal(depositor, 100 ether);
    }

    function _rules(bool claimBefore, bool refundBefore, PeridotEscrow.ExpiryOutcome outcome)
        internal
        pure
        returns (PeridotEscrow.Rules memory)
    {
        return PeridotEscrow.Rules({
            claimBeforeExpiry: claimBefore,
            refundBeforeExpiry: refundBefore,
            expiryOutcome: outcome
        });
    }

    function _createNative(uint256 amount, PeridotEscrow.Rules memory rules) internal returns (uint256 id) {
        vm.prank(depositor);
        id = escrow.createEscrow{value: amount}(beneficiary, address(0), amount, deadline, rules);
    }

    function _createAndAccept(uint256 amount, PeridotEscrow.Rules memory rules) internal returns (uint256 id) {
        id = _createNative(amount, rules);
        vm.prank(beneficiary);
        escrow.accept(id);
    }

    function test_CreateNativeFieldsAndRelease() public {
        uint256 id = _createNative(1 ether, _rules(false, false, PeridotEscrow.ExpiryOutcome.RefundDepositor));
        assertEq(id, 1);
        assertEq(escrow.nextEscrowId(), 2);

        PeridotEscrow.Escrow memory e = escrow.escrowOf(id);
        assertEq(e.depositor, depositor);
        assertEq(e.beneficiary, beneficiary);
        assertEq(e.token, address(0));
        assertEq(e.amount, 1 ether);
        assertEq(e.deadline, deadline);
        assertEq(uint8(e.state), uint8(PeridotEscrow.State.Open));

        vm.prank(stranger);
        vm.expectRevert(PeridotEscrow.Unauthorized.selector);
        escrow.release(id);

        vm.prank(depositor);
        escrow.release(id);
        assertEq(beneficiary.balance, 0.99 ether);
        assertEq(feeRecipient.balance, 0.01 ether);
        assertEq(address(escrow).balance, 0);
        assertEq(uint8(escrow.escrowOf(id).state), uint8(PeridotEscrow.State.Settled));

        vm.prank(depositor);
        vm.expectRevert(PeridotEscrow.AlreadySettled.selector);
        escrow.release(id);
    }

    function test_RefundWhileOpenAlwaysAllowed() public {
        uint256 id = _createNative(2 ether, _rules(false, false, PeridotEscrow.ExpiryOutcome.PayBeneficiary));
        vm.warp(deadline + 50);
        vm.prank(depositor);
        escrow.refund(id);
        assertEq(depositor.balance, 100 ether - 2 ether + 2 ether);
        assertEq(uint8(escrow.escrowOf(id).state), uint8(PeridotEscrow.State.Settled));

        vm.prank(beneficiary);
        vm.expectRevert(PeridotEscrow.InvalidState.selector);
        escrow.accept(id);
    }

    function test_AcceptAndClaimBeforeExpiry() public {
        uint256 id = _createNative(1 ether, _rules(true, false, PeridotEscrow.ExpiryOutcome.RefundDepositor));
        vm.prank(stranger);
        vm.expectRevert(PeridotEscrow.Unauthorized.selector);
        escrow.accept(id);

        vm.prank(beneficiary);
        escrow.accept(id);
        assertEq(uint8(escrow.escrowOf(id).state), uint8(PeridotEscrow.State.Active));

        vm.prank(beneficiary);
        vm.expectRevert(PeridotEscrow.InvalidState.selector);
        escrow.accept(id);

        vm.prank(stranger);
        vm.expectRevert(PeridotEscrow.Unauthorized.selector);
        escrow.claim(id);

        vm.prank(beneficiary);
        escrow.claim(id);
        assertEq(beneficiary.balance, 0.99 ether);
        assertEq(feeRecipient.balance, 0.01 ether);
    }

    function test_AcceptAfterDeadlineReverts() public {
        uint256 id = _createNative(1 ether, _rules(true, false, PeridotEscrow.ExpiryOutcome.RefundDepositor));
        vm.warp(deadline);
        vm.prank(beneficiary);
        vm.expectRevert(PeridotEscrow.InvalidDeadline.selector);
        escrow.accept(id);
    }

    function test_WagerLoserDepositorCannotRefund() public {
        // Non-refundable bet: beneficiary is the winner and claims after the deadline.
        uint256 id = _createAndAccept(1 ether, _rules(false, false, PeridotEscrow.ExpiryOutcome.PayBeneficiary));

        vm.prank(depositor);
        vm.expectRevert(PeridotEscrow.RefundNotAllowed.selector);
        escrow.refund(id);

        vm.prank(beneficiary);
        vm.expectRevert(PeridotEscrow.ClaimNotAllowed.selector);
        escrow.claim(id);

        vm.warp(deadline);
        vm.prank(depositor);
        vm.expectRevert(PeridotEscrow.RefundNotAllowed.selector);
        escrow.refund(id);

        vm.prank(beneficiary);
        escrow.claim(id);
        assertEq(beneficiary.balance, 0.99 ether);
        assertEq(feeRecipient.balance, 0.01 ether);
        assertEq(address(escrow).balance, 0);
    }

    function test_RefundOnlyAfterExpiry() public {
        uint256 id = _createAndAccept(1 ether, _rules(false, false, PeridotEscrow.ExpiryOutcome.RefundDepositor));

        vm.prank(depositor);
        vm.expectRevert(PeridotEscrow.RefundNotAllowed.selector);
        escrow.refund(id);

        vm.warp(deadline);
        vm.prank(beneficiary);
        vm.expectRevert(PeridotEscrow.ClaimNotAllowed.selector);
        escrow.claim(id);

        vm.prank(depositor);
        escrow.refund(id);
        assertEq(depositor.balance, 100 ether);
    }

    function test_RefundableBeforeExpiry() public {
        uint256 id = _createAndAccept(1 ether, _rules(false, true, PeridotEscrow.ExpiryOutcome.RefundDepositor));
        vm.prank(beneficiary);
        vm.expectRevert(PeridotEscrow.ClaimNotAllowed.selector);
        escrow.claim(id);

        vm.prank(depositor);
        escrow.refund(id);
        assertEq(depositor.balance, 100 ether);
    }

    function test_ClaimBeforeExpiryThenRefundAfterExpiry() public {
        uint256 id = _createAndAccept(1 ether, _rules(true, false, PeridotEscrow.ExpiryOutcome.RefundDepositor));
        vm.warp(deadline);
        vm.prank(beneficiary);
        vm.expectRevert(PeridotEscrow.ClaimNotAllowed.selector);
        escrow.claim(id);

        vm.prank(depositor);
        escrow.refund(id);
        assertEq(depositor.balance, 100 ether);
    }

    function test_ReleaseAllowedInOpenAndSettles() public {
        uint256 id = _createNative(1 ether, _rules(false, false, PeridotEscrow.ExpiryOutcome.RefundDepositor));
        vm.prank(depositor);
        escrow.release(id);
        assertEq(beneficiary.balance, 0.99 ether);
        assertEq(feeRecipient.balance, 0.01 ether);
        assertEq(uint8(escrow.escrowOf(id).state), uint8(PeridotEscrow.State.Settled));
    }

    function test_CreateValidation() public {
        PeridotEscrow.Rules memory rules = _rules(false, false, PeridotEscrow.ExpiryOutcome.RefundDepositor);

        vm.startPrank(depositor);
        vm.expectRevert(PeridotEscrow.InvalidBeneficiary.selector);
        escrow.createEscrow{value: 1 ether}(address(0), address(0), 1 ether, deadline, rules);

        vm.expectRevert(PeridotEscrow.InvalidBeneficiary.selector);
        escrow.createEscrow{value: 1 ether}(depositor, address(0), 1 ether, deadline, rules);

        vm.expectRevert(PeridotEscrow.InvalidAmount.selector);
        escrow.createEscrow{value: 0}(beneficiary, address(0), 0, deadline, rules);

        vm.expectRevert(PeridotEscrow.InvalidDeadline.selector);
        escrow.createEscrow{value: 1 ether}(beneficiary, address(0), 1 ether, uint64(block.timestamp), rules);

        vm.expectRevert(PeridotEscrow.InvalidValue.selector);
        escrow.createEscrow{value: 1 ether}(beneficiary, address(0), 2 ether, deadline, rules);

        PeridotEscrow.Rules memory conflict = _rules(true, true, PeridotEscrow.ExpiryOutcome.RefundDepositor);
        vm.expectRevert(PeridotEscrow.ConflictingRules.selector);
        escrow.createEscrow{value: 1 ether}(beneficiary, address(0), 1 ether, deadline, conflict);

        vm.expectRevert(PeridotEscrow.InvalidToken.selector);
        escrow.createEscrow(beneficiary, stranger, 1 ether, deadline, rules);

        vm.expectRevert(PeridotEscrow.InvalidValue.selector);
        escrow.createEscrow{value: 1 ether}(beneficiary, address(token), 1 ether, deadline, rules);
        vm.stopPrank();
    }

    function test_ERC20ClaimFlow() public {
        token.mint(depositor, 1_000);
        vm.prank(depositor);
        token.approve(address(escrow), 1_000);

        PeridotEscrow.Rules memory rules = _rules(false, false, PeridotEscrow.ExpiryOutcome.PayBeneficiary);
        vm.prank(depositor);
        uint256 id = escrow.createEscrow(beneficiary, address(token), 500, deadline, rules);
        assertEq(token.balanceOf(address(escrow)), 500);
        assertEq(token.balanceOf(depositor), 500);

        vm.prank(beneficiary);
        escrow.accept(id);
        vm.warp(deadline);
        vm.prank(beneficiary);
        escrow.claim(id);
        assertEq(token.balanceOf(beneficiary), 495);
        assertEq(token.balanceOf(feeRecipient), 5);
        assertEq(token.balanceOf(address(escrow)), 0);
    }

    function test_ERC20RefundFlow() public {
        token.mint(depositor, 1_000);
        vm.prank(depositor);
        token.approve(address(escrow), 1_000);

        PeridotEscrow.Rules memory rules = _rules(false, true, PeridotEscrow.ExpiryOutcome.RefundDepositor);
        vm.prank(depositor);
        uint256 id = escrow.createEscrow(beneficiary, address(token), 500, deadline, rules);
        vm.prank(beneficiary);
        escrow.accept(id);
        vm.prank(depositor);
        escrow.refund(id);
        assertEq(token.balanceOf(depositor), 1_000);
        assertEq(token.balanceOf(feeRecipient), 0);
        assertEq(token.balanceOf(address(escrow)), 0);
    }

    function test_ERC20FeeOnTransferRejected() public {
        feeToken.mint(depositor, 1_000);
        vm.prank(depositor);
        feeToken.approve(address(escrow), 1_000);

        vm.prank(depositor);
        vm.expectRevert(PeridotEscrow.InvalidToken.selector);
        escrow.createEscrow(
            beneficiary,
            address(feeToken),
            500,
            deadline,
            _rules(false, false, PeridotEscrow.ExpiryOutcome.RefundDepositor)
        );
        assertEq(escrow.nextEscrowId(), 1);
    }

    function test_ERC20FalseReturnRejected() public {
        falseToken.mint(depositor, 1_000);
        vm.prank(depositor);
        falseToken.approve(address(escrow), 1_000);

        vm.prank(depositor);
        vm.expectRevert(PeridotEscrow.TokenCallFailed.selector);
        escrow.createEscrow(
            beneficiary,
            address(falseToken),
            500,
            deadline,
            _rules(false, false, PeridotEscrow.ExpiryOutcome.RefundDepositor)
        );
    }

    function test_NativePayoutFailureRollsBack() public {
        RevertingReceiver receiver = new RevertingReceiver();
        vm.prank(depositor);
        uint256 id = escrow.createEscrow{value: 1 ether}(
            address(receiver),
            address(0),
            1 ether,
            deadline,
            _rules(false, false, PeridotEscrow.ExpiryOutcome.RefundDepositor)
        );

        vm.prank(depositor);
        vm.expectRevert(PeridotEscrow.TransferFailed.selector);
        escrow.release(id);
        assertEq(uint8(escrow.escrowOf(id).state), uint8(PeridotEscrow.State.Open));
        assertEq(address(escrow).balance, 1 ether);
    }

    function test_ReentrantBeneficiaryCannotDoubleClaim() public {
        ReentrantBeneficiary receiver = new ReentrantBeneficiary(escrow);
        vm.prank(depositor);
        uint256 id = escrow.createEscrow{value: 1 ether}(
            address(receiver),
            address(0),
            1 ether,
            deadline,
            _rules(false, false, PeridotEscrow.ExpiryOutcome.RefundDepositor)
        );
        receiver.accept(id);

        vm.prank(depositor);
        escrow.release(id);
        assertEq(address(receiver).balance, 0.99 ether);
        assertEq(feeRecipient.balance, 0.01 ether);
        assertTrue(receiver.reentered());
        assertEq(address(escrow).balance, 0);
    }

    function test_ZeroFeeRecipientRejected() public {
        vm.expectRevert(PeridotEscrow.InvalidFeeRecipient.selector);
        new PeridotEscrow(address(0));
    }

    function test_FeeIsOnePercentFloorNoMinimum() public {
        assertEq(escrow.FEE_BPS(), 100);
        assertEq(escrow.BPS_DENOMINATOR(), 10_000);
        assertEq(escrow.feeRecipient(), feeRecipient);

        // 12_345 wei → fee floor(12_345×100/10_000) = 123 wei, beneficiary net 12_222.
        uint256 id = _createNative(12_345, _rules(false, false, PeridotEscrow.ExpiryOutcome.RefundDepositor));
        vm.prank(depositor);
        escrow.release(id);
        assertEq(beneficiary.balance, 12_222);
        assertEq(feeRecipient.balance, 123);
    }

    function test_FeeDustRoundsToZero() public {
        // Below 100 wei the 1% fee floors to zero; no minimum fee is charged.
        uint256 id = _createNative(99, _rules(false, false, PeridotEscrow.ExpiryOutcome.RefundDepositor));
        vm.prank(depositor);
        escrow.release(id);
        assertEq(beneficiary.balance, 99);
        assertEq(feeRecipient.balance, 0);
    }

    function test_FeeOnClaimAndOpenRefundFree() public {
        // Claim charges fee; refund never does, including with ERC-20.
        token.mint(depositor, 2_000);
        vm.prank(depositor);
        token.approve(address(escrow), 2_000);

        PeridotEscrow.Rules memory claimRules = _rules(false, false, PeridotEscrow.ExpiryOutcome.PayBeneficiary);
        vm.prank(depositor);
        uint256 id1 = escrow.createEscrow(beneficiary, address(token), 1_000, deadline, claimRules);
        vm.prank(beneficiary);
        escrow.accept(id1);
        vm.warp(deadline);
        vm.prank(beneficiary);
        escrow.claim(id1);
        assertEq(token.balanceOf(beneficiary), 990);
        assertEq(token.balanceOf(feeRecipient), 10);

        PeridotEscrow.Rules memory refundRules = _rules(false, false, PeridotEscrow.ExpiryOutcome.RefundDepositor);
        vm.prank(depositor);
        uint256 id2 =
            escrow.createEscrow(beneficiary, address(token), 1_000, uint64(block.timestamp + 100), refundRules);
        vm.prank(depositor);
        escrow.refund(id2);
        assertEq(token.balanceOf(depositor), 1_000);
        assertEq(token.balanceOf(feeRecipient), 10);
    }

    function test_ReleaseEventIncludesFee() public {
        uint256 id = _createNative(1 ether, _rules(false, false, PeridotEscrow.ExpiryOutcome.RefundDepositor));
        vm.expectEmit(true, true, false, true, address(escrow));
        emit PeridotEscrow.EscrowReleased(id, beneficiary, 1 ether, 0.01 ether);
        vm.prank(depositor);
        escrow.release(id);
    }
}
