// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Script, console} from "forge-std/Script.sol";
import {PeridotAccount} from "../src/smart-account/PeridotAccount.sol";
import {PeridotAccountBatch} from "../src/smart-account/PeridotAccountBatch.sol";
import {PeridotFactory} from "../src/smart-account/PeridotFactory.sol";
import {PeridotPermissionExecutor} from "../src/smart-account/PeridotPermissionExecutor.sol";

/// @notice Deploy implementation + factory. Env: IMPLEMENTATION (optional reuse),
/// USE_BATCH_IMPL (optional "1": deploy the V4-only batch implementation
/// `PeridotAccountBatch` instead of the frozen legacy `PeridotAccount` —
/// the Phase-1b path; old accounts stay on the legacy factory/implementation),
/// ADMINS (required — comma-separated revenue-admin addresses, same on every chain;
/// the factory itself is the canonical revenue vault, so no treasury address),
/// DEPLOYER_EVM_PRIVATE_KEY (see contracts/.env.example). Same-address flow: first deploy the implementation via
/// the keyless CREATE2 deployer on every chain, then set IMPLEMENTATION and run
/// this script the same way so the factory lands at one address everywhere.
/// Creation is permissionless (ANT-610): no relayer allowlist — any submitter
/// may call `deployAndInit(_V4)` with a valid user authorization.
/// See README.md.
contract Deploy is Script {
    function run() external {
        address implementation = vm.envOr("IMPLEMENTATION", address(0));
        bool useBatch = vm.envOr("USE_BATCH_IMPL", false);
        address[] memory admins = vm.envAddress("ADMINS", ",");
        uint256 key = vm.envUint("DEPLOYER_EVM_PRIVATE_KEY");
        vm.startBroadcast(key);
        if (implementation == address(0)) {
            implementation = useBatch ? address(new PeridotAccountBatch()) : address(new PeridotAccount());
        }
        PeridotFactory factory = new PeridotFactory(implementation, admins);
        PeridotPermissionExecutor executor = new PeridotPermissionExecutor();
        vm.stopBroadcast();
        console.log("IMPLEMENTATION=%s", implementation);
        console.log("BATCH_IMPL=%s", useBatch ? "yes" : "no");
        console.log("FACTORY=%s", address(factory));
        console.log("EXECUTOR=%s", address(executor));
        console.log("INIT_CODE_HASH=%s", vm.toString(factoryCreationCodeHash(implementation)));
    }

    /// @dev keccak256 of the EIP-1167 proxy creation code — the value
    /// `deriveEvmSmartAccountAddress` needs alongside the factory address.
    function factoryCreationCodeHash(address implementation) internal pure returns (bytes32) {
        return keccak256(
            bytes.concat(
                hex"3d602d80600a3d3981f3363d3d373d3d3d363d73",
                bytes20(implementation),
                hex"5af43d82803e903d91602b57fd5bf3"
            )
        );
    }
}
