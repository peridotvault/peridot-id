// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @dev The only Agent ID surface this registry relies on. Holder status is a
/// balance check on the official contract; it proves nothing about which name
/// belongs to which address, and it is not a transfer of the Agent ID.
interface IAgentIdHolder {
    function balanceOf(address owner) external view returns (uint256);
}

/// @title PeridotAgentRegistry
/// @notice Holder-gated commitment ledger: a real Agent ID holder publishes an
/// opaque, PID-bound commitment that PeridotID later matches against its own
/// verified link challenge. Deliberately not a wallet, not a registry of names,
/// and not a payment contract.
///
/// Guarantees (disclose these to users):
/// - no admin, no owner, no proxy, no upgrade path, no pause;
/// - holds no funds and can move no assets;
/// - a write affects only `msg.sender`'s own commitment;
/// - `tx.origin` is never used: a call routed through a Peridot smart account has
///   a different caller from the Agent ID holder and must not link.
///
/// The registry cannot prove control of the holder address by itself. The
/// EIP-712 signature over the same commitment is what binds the address to a
/// PID, off chain; this contract only makes that binding public and timestamped.
contract PeridotAgentRegistry {
    error NotAgentIdHolder();
    error EmptyCommitment();
    error NotLinked();

    IAgentIdHolder public immutable agentId;
    mapping(address holder => bytes32 commitment) public commitmentOf;

    event AgentLinked(address indexed holder, bytes32 indexed commitment);
    event AgentRevoked(address indexed holder, bytes32 previousCommitment);

    constructor(address agentIdContract) {
        require(agentIdContract != address(0), "agent id required");
        agentId = IAgentIdHolder(agentIdContract);
    }

    /// @notice Publish the commitment for the calling holder. Re-linking replaces
    /// the previous commitment so a stale PIDs binding cannot linger on chain.
    function link(bytes32 commitment) external {
        if (commitment == bytes32(0)) revert EmptyCommitment();
        if (agentId.balanceOf(msg.sender) == 0) revert NotAgentIdHolder();
        commitmentOf[msg.sender] = commitment;
        emit AgentLinked(msg.sender, commitment);
    }

    /// @notice Clear the caller's own commitment. History stays on chain.
    function revoke() external {
        bytes32 previous = commitmentOf[msg.sender];
        if (previous == bytes32(0)) revert NotLinked();
        delete commitmentOf[msg.sender];
        emit AgentRevoked(msg.sender, previous);
    }
}
