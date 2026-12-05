// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Test} from "forge-std/Test.sol";
import {PeridotAgentRegistry} from "../src/PeridotAgentRegistry.sol";

contract MockAgentId {
    mapping(address => uint256) public balanceOf;

    function setHolder(address holder, uint256 amount) external {
        balanceOf[holder] = amount;
    }
}

contract PeridotAgentRegistryTest is Test {
    PeridotAgentRegistry internal registry;
    MockAgentId internal agentId;

    address internal holder = address(0xB0B);
    address internal other = address(0xA11CE);
    bytes32 internal constant COMMITMENT = keccak256("pid-bound-commitment");

    event AgentLinked(address indexed holder, bytes32 indexed commitment);
    event AgentRevoked(address indexed holder, bytes32 previousCommitment);

    function setUp() public {
        agentId = new MockAgentId();
        registry = new PeridotAgentRegistry(address(agentId));
        agentId.setHolder(holder, 1);
        agentId.setHolder(other, 1);
    }

    function test_ConstructorRejectsZeroAgentId() public {
        vm.expectRevert(bytes("agent id required"));
        new PeridotAgentRegistry(address(0));
    }

    function test_HolderLinksAndEmits() public {
        vm.expectEmit(true, true, false, false, address(registry));
        emit AgentLinked(holder, COMMITMENT);
        vm.prank(holder);
        registry.link(COMMITMENT);
        assertEq(registry.commitmentOf(holder), COMMITMENT);
    }

    function test_NonHolderCannotLink() public {
        vm.prank(address(0xDEAD));
        vm.expectRevert(PeridotAgentRegistry.NotAgentIdHolder.selector);
        registry.link(COMMITMENT);
    }

    function test_EmptyCommitmentRejected() public {
        vm.prank(holder);
        vm.expectRevert(PeridotAgentRegistry.EmptyCommitment.selector);
        registry.link(bytes32(0));
    }

    /// @dev A fresh link replaces the old commitment: one live binding per holder.
    function test_RelinkReplacesCommitment() public {
        bytes32 next = keccak256("second-commitment");
        vm.prank(holder);
        registry.link(COMMITMENT);
        vm.prank(holder);
        registry.link(next);
        assertEq(registry.commitmentOf(holder), next);
    }

    function test_RevokeClearsOwnCommitmentAndEmits() public {
        vm.prank(holder);
        registry.link(COMMITMENT);

        vm.expectEmit(true, false, false, true, address(registry));
        emit AgentRevoked(holder, COMMITMENT);
        vm.prank(holder);
        registry.revoke();
        assertEq(registry.commitmentOf(holder), bytes32(0));
    }

    function test_RevokeWithoutCommitmentReverts() public {
        vm.prank(holder);
        vm.expectRevert(PeridotAgentRegistry.NotLinked.selector);
        registry.revoke();
    }

    /// @dev Revoking is self-only: one holder can never clear another's binding.
    function test_RevokeDoesNotTouchAnotherHolder() public {
        vm.prank(holder);
        registry.link(COMMITMENT);
        vm.prank(other);
        registry.link(keccak256("other-commitment"));

        vm.prank(holder);
        registry.revoke();

        assertEq(registry.commitmentOf(holder), bytes32(0));
        assertEq(registry.commitmentOf(other), keccak256("other-commitment"));
    }

    /// @dev The registry degrades closed: once the holder balance is zero, no new
    /// link is accepted, while an existing commitment is deliberately left for
    /// PeridotID to re-check (the API revalidates before every gated action).
    function test_HolderStatusIsCheckedLive() public {
        agentId.setHolder(holder, 0);
        vm.prank(holder);
        vm.expectRevert(PeridotAgentRegistry.NotAgentIdHolder.selector);
        registry.link(COMMITMENT);
    }

    function testFuzz_LinkRoundTrip(bytes32 commitment) public {
        vm.assume(commitment != bytes32(0));
        vm.prank(holder);
        registry.link(commitment);
        assertEq(registry.commitmentOf(holder), commitment);
    }
}
