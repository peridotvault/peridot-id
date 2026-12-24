// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Test, console} from "forge-std/Test.sol";
import {PeridotAccountBatch} from "../../src/smart-account/PeridotAccountBatch.sol";
import {PeridotFactory} from "../../src/smart-account/PeridotFactory.sol";
import {PeridotPermissionExecutor} from "../../src/smart-account/PeridotPermissionExecutor.sol";

/// @dev Nonfinancial mock target: storage write + event, no value movement.
/// Same-target+selector batches of `recordScore` are the v1 batch shape.
contract MockGame {
    mapping(address => uint256) public scores;
    event Scored(address indexed player, uint256 delta, uint256 total);

    function recordScore(uint256 delta) external {
        scores[msg.sender] += delta;
        emit Scored(msg.sender, delta, scores[msg.sender]);
    }

    function claimReward() external {
        scores[msg.sender] += 1;
        emit Scored(msg.sender, 1, scores[msg.sender]);
    }

    function boom() external pure {
        revert("boom");
    }
}

/// @dev Minimal nonfinancial mock for legacy record batch tests.
contract EvilTargetBatch {
    uint256 public number;

    constructor(address) {}

    function poke(uint256 x) external {
        number = x;
    }
}

/// @notice ERC-7579 MODE_BATCH tests for the V4-only `PeridotAccountBatch`.
/// Owner batch: one signature, one nonce, single fee computation + payout pair,
/// all-or-nothing loop. Session batch: one signature, one `seq`, single
/// `feeSpent` debit, every op checked against the SAME permission record.
///
/// Owner key = P-256 privkey 1 (generator G); session key = privkey 2 —
/// OWNER vs PERMISSION separation rests on domain/op-tag/mode, as in the
/// single-execution suites.
contract PeridotBatchTest is Test {
    bytes32 constant GX = 0x6B17D1F2E12C4247F8BCE6E563A440F277037D812DEB33A0F4A13945D898C296;
    bytes32 constant GY = 0x4FE342E2FE1A7F9B8EE7EB4A7C0F9E162BCE33576B315ECECBB6406837BF51F5;
    bytes32 constant SX = 0x7cf27b188d034f7e8a52380304b51ac3c08969e277f21b35a60b48fc47669978;
    bytes32 constant SY = 0x07775510db8ed040293d9ac69f7430dbba7dade63ce982299e04b79d227873d1;
    /// @dev B1 binding (ANT-866): `sha256("test-batch@pid")`, bound on-chain as
    /// `keccak256(PID_HASH ‖ GX ‖ GY)`.
    bytes32 constant PID_HASH = 0x30a308cc52faabba9ef64028eaf37bb94e5418b50a9e3e5338362e7cdb7cfca7;

    uint256 constant P256_N = 0xFFFFFFFF00000000FFFFFFFFFFFFFFFFBCE6FAADA7179E84F3B9CAC2FC632551;

    bytes constant DOMAIN_V3 = "PID|EVM|SMART_ACCOUNT|v3";
    bytes constant DOMAIN_V4 = "PID|EVM|SMART_ACCOUNT|v4";
    bytes constant DOMAIN_PERM_V2 = "PID|EVM|PERMISSION|v2";
    bytes constant DOMAIN_PERM_V3 = "PID|EVM|PERMISSION|v3";

    uint64 constant DEADLINE = 1_000_300;
    uint16 constant POLICY_V1 = 1;

    PeridotFactory factory;
    PeridotAccountBatch account;
    MockGame game;
    bytes32 authPrefix;

    receive() external payable {}

    function setUp() public {
        vm.warp(1_000_000);
        vm.txGasPrice(10 gwei);
        authPrefix = sha256("test-rp");
        address[] memory admins = new address[](1);
        admins[0] = address(this);
        factory = new PeridotFactory(address(new PeridotAccountBatch()), admins);
        game = new MockGame();
        bytes32 salt = keccak256(abi.encodePacked(PID_HASH, GX, GY));
        address predicted = factory.predict(salt);
        vm.deal(predicted, 0.01 ether);
        uint256 netFee = 0.002 ether;
        uint256 maxTotalFee = 0.003 ether;
        bytes32 payload = keccak256(
            abi.encodePacked(
                DOMAIN_V4, uint8(0x05), salt, GX, GY, POLICY_V1, maxTotalFee, DEADLINE, block.chainid, address(factory),
                address(this)
            )
        );
        (bytes memory auth, bytes memory client, bytes32 r, bytes32 s) = _sigOwner(payload);
        account = PeridotAccountBatch(
            payable(factory.deployAndInitV4(PID_HASH, GX, GY, POLICY_V1, maxTotalFee, DEADLINE, netFee, address(this), auth, client, r, s))
        );
        assertEq(address(account), predicted, "counterfactual address");
        vm.deal(address(account), 10 ether);
    }

    // ---- signing helpers (deterministic RFC-6979 via vm.signP256, low-S normalized) ----

    function _sign(uint256 privKey, bytes32 digest) internal returns (bytes32 r, bytes32 s) {
        (r, s) = vm.signP256(privKey, digest);
        if (uint256(s) > P256_N / 2) s = bytes32(P256_N - uint256(s));
    }

    function _authData() internal view returns (bytes memory) {
        return bytes.concat(authPrefix, bytes1(0x05), bytes4(uint32(1)));
    }

    function _clientData(bytes32 challenge) internal pure returns (bytes memory) {
        return bytes.concat(
            '{"type":"webauthn.get","challenge":"',
            bytes(b64url(abi.encodePacked(challenge))),
            '","origin":"test.invalid"}'
        );
    }

    function _sigOwner(bytes32 payload) internal returns (bytes memory auth, bytes memory client, bytes32 r, bytes32 s) {
        auth = _authData();
        client = _clientData(payload);
        bytes32 h = sha256(bytes.concat(auth, sha256(client)));
        (r, s) = _sign(1, h);
    }

    function _sigSession(bytes32 payload)
        internal
        returns (bytes memory auth, bytes memory client, bytes32 r, bytes32 s)
    {
        auth = _authData();
        client = _clientData(payload);
        bytes32 h = sha256(bytes.concat(auth, sha256(client)));
        (r, s) = _sign(2, h);
    }

    // ---- batch payload builders (mirror the contract field-for-field) ----

    function _ownerBatchPayload(
        bytes32 opsHash,
        uint64 nonce_,
        uint64 deadline,
        uint16 policy,
        uint256 maxTotalFee,
        address feeRecipient
    ) internal view returns (bytes32) {
        return keccak256(
            abi.encodePacked(
                DOMAIN_PERM_V2,
                uint8(0x15),
                account.MODE_BATCH(),
                block.chainid,
                address(account),
                nonce_,
                opsHash,
                deadline,
                policy,
                maxTotalFee,
                feeRecipient
            )
        );
    }

    function _sessionBatchPayload(
        bytes32 pid,
        uint64 seq,
        bytes32 opsHash,
        uint64 deadline,
        uint16 policy,
        uint256 maxTotalFee
    ) internal view returns (bytes32) {
        return _sessionBatchPayloadTo(pid, seq, opsHash, deadline, policy, maxTotalFee, address(this));
    }

    function _sessionBatchPayloadTo(
        bytes32 pid,
        uint64 seq,
        bytes32 opsHash,
        uint64 deadline,
        uint16 policy,
        uint256 maxTotalFee,
        address feeRecipient
    ) internal view returns (bytes32) {
        return keccak256(
            abi.encodePacked(
                DOMAIN_PERM_V3,
                uint8(0x12),
                account.MODE_BATCH(),
                block.chainid,
                address(account),
                pid,
                seq,
                opsHash,
                deadline,
                policy,
                maxTotalFee,
                feeRecipient
            )
        );
    }

    function _execSinglePayloadTo(
        bytes32 pid,
        uint64 seq,
        address target,
        uint256 value,
        bytes memory data,
        uint64 deadline,
        uint16 policy,
        uint256 maxTotalFee,
        address feeRecipient
    ) internal view returns (bytes32) {
        return keccak256(
            abi.encodePacked(
                DOMAIN_PERM_V3, uint8(0x12), block.chainid, address(account), pid, seq, target, value,
                keccak256(data), deadline, policy, maxTotalFee, feeRecipient
            )
        );
    }

    /// @dev Rotate the owner authority with an explicit owner privkey (Batch
    /// verifies rotation under DOMAIN_V3, matching core/adapter builders).
    function _rotate(uint256 ownerPriv, bytes32 newX, bytes32 newY) internal {
        uint64 n = account.nonce();
        bytes32 payload = keccak256(
            abi.encodePacked(DOMAIN_V3, uint8(0x03), block.chainid, address(account), n, newX, newY, DEADLINE)
        );
        (bytes memory auth, bytes memory client, bytes32 r, bytes32 s) = _sigAs(ownerPriv, payload);
        account.updateAuthority(newX, newY, DEADLINE, auth, client, r, s);
    }

    function _sigAs(uint256 privKey, bytes32 payload)
        internal
        returns (bytes memory auth, bytes memory client, bytes32 r, bytes32 s)
    {
        auth = _authData();
        client = _clientData(payload);
        bytes32 h = sha256(bytes.concat(auth, sha256(client)));
        (r, s) = _sign(privKey, h);
    }

    function _execBatchOwner(
        address[] memory targets,
        uint256[] memory values,
        bytes[] memory datas,
        uint256 netFee,
        uint256 maxTotalFee
    ) internal {
        bytes32 opsHash = keccak256(abi.encode(targets, values, datas));
        bytes32 payload = _ownerBatchPayload(opsHash, account.nonce(), DEADLINE, POLICY_V1, maxTotalFee, address(this));
        (bytes memory auth, bytes memory client, bytes32 r, bytes32 s) = _sigOwner(payload);
        bytes memory execCalldata =
            abi.encode(targets, values, datas, DEADLINE, POLICY_V1, maxTotalFee, netFee, address(this), auth, client, r, s);
        account.executeV4(account.MODE_BATCH(), execCalldata);
    }

    // ---- grant / install one-liners ----

    function _grant(address target, bytes4 selector, uint256 feeLimit) internal returns (bytes32 pid) {
        return _grantAs(1, target, selector, feeLimit);
    }

    /// @dev Grant with an explicit owner privkey (post-rotation recovery).
    function _grantAs(uint256 ownerPriv, address target, bytes4 selector, uint256 feeLimit)
        internal
        returns (bytes32 pid)
    {
        uint64 validAfter = 1_000_000;
        uint64 validUntil = 1_000_000 + 7 days;
        bytes32 salt = keccak256(abi.encode(target, selector, feeLimit, block.timestamp, account.nonce()));
        pid = keccak256(
            abi.encodePacked(
                DOMAIN_PERM_V2, block.chainid, address(account), SX, SY, uint8(1), target, selector, address(0),
                address(0), uint256(0), validUntil, salt
            )
        );
        bytes32 payload = keccak256(
            abi.encodePacked(
                DOMAIN_PERM_V2, uint8(0x10), block.chainid, address(account), pid, SX, SY, uint8(1), target, selector,
                address(0), address(0), uint256(0), uint256(0), feeLimit, uint256(0), validAfter, validUntil,
                account.nonce(), DEADLINE
            )
        );
        (bytes memory auth, bytes memory client, bytes32 r, bytes32 s) = _sigAs(ownerPriv, payload);
        account.grantPermission(
            PeridotAccountBatch.GrantArgs({
                permissionId: pid,
                sessionX: SX,
                sessionY: SY,
                kind: 1,
                target: target,
                selector: selector,
                token: address(0),
                to: address(0),
                perTxCap: 0,
                totalLimit: 0,
                feeLimit: feeLimit,
                nftId: 0,
                validAfter: validAfter,
                validUntil: validUntil,
                salt: salt,
                deadline: DEADLINE
            }),
            auth,
            client,
            r,
            s
        );
    }

    function _installModule(uint256 moduleTypeId, address module) internal {
        uint64 n = account.nonce();
        bytes32 payload = keccak256(
            abi.encodePacked(
                DOMAIN_PERM_V2, uint8(0x13), block.chainid, address(account), moduleTypeId, module, keccak256(""), n,
                DEADLINE
            )
        );
        (bytes memory auth, bytes memory client, bytes32 r, bytes32 s) = _sigOwner(payload);
        account.installModule(moduleTypeId, module, "", DEADLINE, auth, client, r, s);
    }

    function _execBatchSession(
        PeridotPermissionExecutor executor,
        bytes32 pid,
        address[] memory targets,
        uint256[] memory values,
        bytes[] memory datas,
        uint64 seq,
        uint256 netFee,
        uint256 maxTotalFee
    ) internal returns (bytes[] memory) {
        bytes32 opsHash = keccak256(abi.encode(targets, values, datas));
        bytes32 payload = _sessionBatchPayload(pid, seq, opsHash, DEADLINE, POLICY_V1, maxTotalFee);
        (bytes memory auth, bytes memory client, bytes32 r, bytes32 s) = _sigSession(payload);
        bytes memory execCalldata = abi.encode(
            pid, targets, values, datas, DEADLINE, seq, POLICY_V1, maxTotalFee, netFee, address(this), auth, client, r, s
        );
        return executor.executeViaPermissionV2(payable(address(account)), account.MODE_BATCH(), execCalldata);
    }

    // ---- owner batch ----

    function test_BatchOwnerHappy() public {
        bytes32 batchMode = account.MODE_BATCH();
        address[] memory targets = new address[](2);
        targets[0] = address(game);
        targets[1] = address(game);
        uint256[] memory values = new uint256[](2);
        bytes[] memory datas = new bytes[](2);
        datas[0] = abi.encodeCall(MockGame.recordScore, (3));
        datas[1] = abi.encodeCall(MockGame.claimReward, ());
        uint256 netFee = 0.002 ether;
        uint256 protocol = netFee / 2;
        uint256 relayerBefore = address(this).balance;
        uint256 factoryBefore = address(factory).balance;
        vm.expectEmit(true, false, false, true, address(account));
        emit PeridotAccountBatch.BatchExecuted(0, 2, netFee, protocol);
        _execBatchOwner(targets, values, datas, netFee, netFee + protocol);
        assertEq(game.scores(address(account)), 4, "3 + 1 reward");
        assertEq(account.nonce(), 1, "one nonce consumed (activation does not consume nonce)");
        assertEq(address(this).balance, relayerBefore + netFee, "single payout pair");
        assertEq(address(factory).balance, factoryBefore + protocol, "single protocol fee");
    }

    function test_BatchAtomicity() public {
        address[] memory targets = new address[](2);
        targets[0] = address(game);
        targets[1] = address(game);
        uint256[] memory values = new uint256[](2);
        bytes[] memory datas = new bytes[](2);
        datas[0] = abi.encodeCall(MockGame.recordScore, (1));
        datas[1] = abi.encodeCall(MockGame.boom, ());
        uint256 netFee = 0.002 ether;
        bytes32 opsHash = keccak256(abi.encode(targets, values, datas));
        bytes32 payload = _ownerBatchPayload(opsHash, account.nonce(), DEADLINE, POLICY_V1, netFee + netFee / 2, address(this));
        (bytes memory auth, bytes memory client, bytes32 r, bytes32 s) = _sigOwner(payload);
        bytes memory execCalldata =
            abi.encode(targets, values, datas, DEADLINE, POLICY_V1, netFee + netFee / 2, netFee, address(this), auth, client, r, s);
        bytes32 batchMode = account.MODE_BATCH();
        vm.expectRevert(PeridotAccountBatch.CallFailed.selector);
        account.executeV4(batchMode, execCalldata);
        assertEq(game.scores(address(account)), 0, "no partial state");
        assertEq(account.nonce(), 0, "nonce unchanged (activation does not consume nonce)");
    }

    function test_BatchFeeCap() public {
        address[] memory targets = new address[](1);
        targets[0] = address(game);
        uint256[] memory values = new uint256[](1);
        bytes[] memory datas = new bytes[](1);
        datas[0] = abi.encodeCall(MockGame.recordScore, (1));
        uint256 netFee = 0.002 ether;
        uint256 maxTotalFee = netFee; // protocol pushes the total over the cap
        bytes32 opsHash = keccak256(abi.encode(targets, values, datas));
        bytes32 payload = _ownerBatchPayload(opsHash, account.nonce(), DEADLINE, POLICY_V1, maxTotalFee, address(this));
        (bytes memory auth, bytes memory client, bytes32 r, bytes32 s) = _sigOwner(payload);
        bytes memory execCalldata =
            abi.encode(targets, values, datas, DEADLINE, POLICY_V1, maxTotalFee, netFee, address(this), auth, client, r, s);
        bytes32 batchMode = account.MODE_BATCH();
        vm.expectRevert(PeridotAccountBatch.FeeExceedsMax.selector);
        account.executeV4(batchMode, execCalldata);
    }

    function test_BatchSingleSigDomainSeparation() public {
        // (a) single-shaped signature is useless on the batch path.
        address[] memory targets = new address[](1);
        targets[0] = address(game);
        uint256[] memory values = new uint256[](1);
        bytes[] memory datas = new bytes[](1);
        datas[0] = abi.encodeCall(MockGame.recordScore, (1));
        uint256 netFee = 0.002 ether;
        uint256 maxTotalFee = netFee + netFee / 2;
        bytes32 singlePayload = keccak256(
            abi.encodePacked(
                DOMAIN_PERM_V2, uint8(0x15), block.chainid, address(account), account.nonce(), targets[0], uint256(0),
                keccak256(datas[0]), DEADLINE, POLICY_V1, maxTotalFee, address(this)
            )
        );
        (bytes memory auth, bytes memory client, bytes32 r, bytes32 s) = _sigOwner(singlePayload);
        bytes memory batchCalldata =
            abi.encode(targets, values, datas, DEADLINE, POLICY_V1, maxTotalFee, netFee, address(this), auth, client, r, s);
        bytes32 batchMode = account.MODE_BATCH();
        vm.expectRevert(PeridotAccountBatch.InvalidChallenge.selector);
        account.executeV4(batchMode, batchCalldata);
        // (b) batch-shaped signature is useless on the single path.
        bytes32 opsHash = keccak256(abi.encode(targets, values, datas));
        bytes32 batchPayload = _ownerBatchPayload(opsHash, account.nonce(), DEADLINE, POLICY_V1, maxTotalFee, address(this));
        (bytes memory a2, bytes memory c2, bytes32 r2, bytes32 s2) = _sigOwner(batchPayload);
        bytes memory singleCalldata = abi.encode(
            targets[0], uint256(0), datas[0], DEADLINE, POLICY_V1, maxTotalFee, netFee, address(this), a2, c2, r2, s2
        );
        bytes32 singleMode = account.MODE_SINGLE_DEFAULT();
        vm.expectRevert(PeridotAccountBatch.InvalidChallenge.selector);
        account.executeV4(singleMode, singleCalldata);
    }

    function test_BatchBounds() public {
        bytes32 batchMode = account.MODE_BATCH();
        uint256 netFee = 0.002 ether;
        // Empty batch reverts before any signature check (dummy sig is fine).
        {
            bytes memory batchCalldata = abi.encode(
                new address[](0),
                new uint256[](0),
                new bytes[](0),
                DEADLINE,
                POLICY_V1,
                netFee,
                netFee,
                address(this),
                bytes(""),
                bytes(""),
                bytes32(0),
                bytes32(0)
            );
            vm.expectRevert(PeridotAccountBatch.EmptyBatch.selector);
            account.executeV4(batchMode, batchCalldata);
        }
        // 11 ops exceeds MAX_BATCH_OPS (checked before signature verification).
        {
            address[] memory targets = new address[](11);
            uint256[] memory values = new uint256[](11);
            bytes[] memory datas = new bytes[](11);
            for (uint256 i = 0; i < 11; i++) {
                targets[i] = address(game);
                datas[i] = abi.encodeCall(MockGame.recordScore, (1));
            }
            bytes memory batchCalldata = abi.encode(
                targets, values, datas, DEADLINE, POLICY_V1, netFee, netFee, address(this), bytes(""), bytes(""), bytes32(0),
                bytes32(0)
            );
            vm.expectRevert(PeridotAccountBatch.BatchTooLarge.selector);
            account.executeV4(batchMode, batchCalldata);
        }
        // Ragged arrays revert ScopeMismatch (also pre-verify).
        {
            address[] memory targets = new address[](2);
            targets[0] = address(game);
            targets[1] = address(game);
            bytes memory batchCalldata = abi.encode(
                targets, new uint256[](1), new bytes[](2), DEADLINE, POLICY_V1, netFee, netFee, address(this), bytes(""), bytes(""),
                bytes32(0), bytes32(0)
            );
            vm.expectRevert(PeridotAccountBatch.ScopeMismatch.selector);
            account.executeV4(batchMode, batchCalldata);
        }
    }

    function test_BatchSupportsMode() public {
        assertTrue(account.supportsExecutionMode(bytes32(0)), "single");
        assertTrue(account.supportsExecutionMode(account.MODE_BATCH()), "batch");
        assertFalse(account.supportsExecutionMode(bytes32(uint256(1))), "delegatecall-style");
        assertEq(account.accountId(), "peridot.pid-account-batch.v4");
    }

    /// @dev ANT-763 Tobias follow-up: the executor allowlist must reject
    /// everything outside single+batch, and the frozen v1 forwarder must
    /// reject batch (fail-closed; account would revert anyway).
    function test_ExecutorGarbageModeRejected() public {
        PeridotPermissionExecutor executor = new PeridotPermissionExecutor();
        _installModule(2, address(executor));
        bytes32 batchMode = account.MODE_BATCH();
        bytes32 garbage = bytes32(uint256(0xFF) << 248);
        vm.expectRevert(PeridotPermissionExecutor.UnsupportedExecutionMode.selector);
        executor.executeViaPermissionV2(payable(address(account)), garbage, "");
        vm.expectRevert(PeridotPermissionExecutor.UnsupportedExecutionMode.selector);
        executor.executeViaPermissionV2(payable(address(account)), bytes32(uint256(1)), "");
        vm.expectRevert(PeridotPermissionExecutor.UnsupportedExecutionMode.selector);
        executor.executeViaPermission(payable(address(account)), batchMode, "");
    }

    // ---- session batch (via executor) ----

    function test_BatchSessionHappy() public {
        PeridotPermissionExecutor executor = new PeridotPermissionExecutor();
        _installModule(2, address(executor));
        bytes32 pid = _grant(address(game), MockGame.recordScore.selector, 1 ether);
        address[] memory targets = new address[](2);
        targets[0] = address(game);
        targets[1] = address(game);
        uint256[] memory values = new uint256[](2);
        bytes[] memory datas = new bytes[](2);
        datas[0] = abi.encodeCall(MockGame.recordScore, (5));
        datas[1] = abi.encodeCall(MockGame.recordScore, (7));
        uint256 netFee = 0.002 ether;
        uint256 protocol = netFee / 2;
        vm.expectEmit(true, false, false, true, address(account));
        emit PeridotAccountBatch.PermissionBatchExecuted(pid, 0, 2, netFee, protocol);
        _execBatchSession(executor, pid, targets, values, datas, 0, netFee, netFee + protocol);
        assertEq(game.scores(address(account)), 12, "5 + 7");
        assertEq(account.getPermission(pid).seq, 1, "one seq consumed");
        assertEq(account.getPermission(pid).feeSpent, netFee + protocol, "fee debited once");
    }

    function test_BatchSessionScopePerOp() public {
        PeridotPermissionExecutor executor = new PeridotPermissionExecutor();
        _installModule(2, address(executor));
        bytes32 pid = _grant(address(game), MockGame.recordScore.selector, 1 ether);
        address[] memory targets = new address[](2);
        targets[0] = address(game);
        targets[1] = address(game);
        uint256[] memory values = new uint256[](2);
        bytes[] memory datas = new bytes[](2);
        datas[0] = abi.encodeCall(MockGame.recordScore, (1));
        datas[1] = abi.encodeCall(MockGame.claimReward, ());
        uint256 netFee = 0.002 ether;
        bytes32 opsHash = keccak256(abi.encode(targets, values, datas));
        bytes32 payload = _sessionBatchPayload(pid, 0, opsHash, DEADLINE, POLICY_V1, netFee + netFee / 2);
        (bytes memory auth, bytes memory client, bytes32 r, bytes32 s) = _sigSession(payload);
        bytes memory execCalldata = abi.encode(
            pid, targets, values, datas, DEADLINE, uint64(0), POLICY_V1, netFee + netFee / 2, netFee, address(this),
            auth, client, r, s
        );
        bytes32 batchMode = account.MODE_BATCH();
        vm.expectRevert(PeridotAccountBatch.ScopeMismatch.selector);
        executor.executeViaPermissionV2(payable(address(account)), batchMode, execCalldata);
        assertEq(account.getPermission(pid).seq, 0, "no seq consumed");
        assertEq(game.scores(address(account)), 0, "zero partial state");
    }

    function test_BatchSessionCrossTargetDenied() public {
        PeridotPermissionExecutor executor = new PeridotPermissionExecutor();
        _installModule(2, address(executor));
        bytes32 pid = _grant(address(game), MockGame.recordScore.selector, 1 ether);
        MockGame game2 = new MockGame();
        address[] memory targets = new address[](2);
        targets[0] = address(game);
        targets[1] = address(game2);
        uint256[] memory values = new uint256[](2);
        bytes[] memory datas = new bytes[](2);
        datas[0] = abi.encodeCall(MockGame.recordScore, (1));
        datas[1] = abi.encodeCall(MockGame.recordScore, (1));
        uint256 netFee = 0.002 ether;
        bytes32 opsHash = keccak256(abi.encode(targets, values, datas));
        bytes32 payload = _sessionBatchPayload(pid, 0, opsHash, DEADLINE, POLICY_V1, netFee + netFee / 2);
        (bytes memory auth, bytes memory client, bytes32 r, bytes32 s) = _sigSession(payload);
        bytes memory execCalldata = abi.encode(
            pid, targets, values, datas, DEADLINE, uint64(0), POLICY_V1, netFee + netFee / 2, netFee, address(this),
            auth, client, r, s
        );
        bytes32 batchMode = account.MODE_BATCH();
        vm.expectRevert(PeridotAccountBatch.ScopeMismatch.selector);
        executor.executeViaPermissionV2(payable(address(account)), batchMode, execCalldata);
    }

    function test_BatchSessionValueDenied() public {
        PeridotPermissionExecutor executor = new PeridotPermissionExecutor();
        _installModule(2, address(executor));
        bytes32 pid = _grant(address(game), MockGame.recordScore.selector, 1 ether);
        address[] memory targets = new address[](2);
        targets[0] = address(game);
        targets[1] = address(game);
        uint256[] memory values = new uint256[](2);
        values[1] = 1;
        bytes[] memory datas = new bytes[](2);
        datas[0] = abi.encodeCall(MockGame.recordScore, (1));
        datas[1] = abi.encodeCall(MockGame.recordScore, (1));
        uint256 netFee = 0.002 ether;
        bytes32 opsHash = keccak256(abi.encode(targets, values, datas));
        bytes32 payload = _sessionBatchPayload(pid, 0, opsHash, DEADLINE, POLICY_V1, netFee + netFee / 2);
        (bytes memory auth, bytes memory client, bytes32 r, bytes32 s) = _sigSession(payload);
        bytes memory execCalldata = abi.encode(
            pid, targets, values, datas, DEADLINE, uint64(0), POLICY_V1, netFee + netFee / 2, netFee, address(this),
            auth, client, r, s
        );
        bytes32 batchMode = account.MODE_BATCH();
        vm.expectRevert(PeridotAccountBatch.ScopeMismatch.selector);
        executor.executeViaPermissionV2(payable(address(account)), batchMode, execCalldata);
    }

    function test_BatchSessionSeqOnce() public {
        PeridotPermissionExecutor executor = new PeridotPermissionExecutor();
        _installModule(2, address(executor));
        bytes32 pid = _grant(address(game), MockGame.recordScore.selector, 1 ether);
        address[] memory targets = new address[](1);
        targets[0] = address(game);
        uint256[] memory values = new uint256[](1);
        bytes[] memory datas = new bytes[](1);
        datas[0] = abi.encodeCall(MockGame.recordScore, (1));
        uint256 netFee = 0.002 ether;
        _execBatchSession(executor, pid, targets, values, datas, 0, netFee, netFee + netFee / 2);
        assertEq(account.getPermission(pid).seq, 1);
        // Replay the same seq with a fresh signature over seq 0: BadSeq (pre-verify ordering).
        bytes32 opsHash = keccak256(abi.encode(targets, values, datas));
        bytes32 payload = _sessionBatchPayload(pid, 0, opsHash, DEADLINE, POLICY_V1, netFee + netFee / 2);
        (bytes memory auth, bytes memory client, bytes32 r, bytes32 s) = _sigSession(payload);
        bytes memory execCalldata = abi.encode(
            pid, targets, values, datas, DEADLINE, uint64(0), POLICY_V1, netFee + netFee / 2, netFee, address(this),
            auth, client, r, s
        );
        bytes32 batchMode = account.MODE_BATCH();
        vm.expectRevert(PeridotAccountBatch.BadSeq.selector);
        executor.executeViaPermissionV2(payable(address(account)), batchMode, execCalldata);
    }

    // ---- WP3: session-generation epoch ----

    /// @dev ERC-1271 shares the V3 owner challenge with PeridotAccount/core
    /// builders; a V4-domain challenge must not verify on Batch.
    function test_Batch1271UsesV3Challenge() public {
        bytes32 hash = keccak256("batch-1271-parity");
        bytes32 expected = keccak256(
            abi.encodePacked(DOMAIN_V3, uint8(0x16), block.chainid, address(account), hash)
        );
        (bytes memory auth, bytes memory client, bytes32 r, bytes32 s) = _sigOwner(expected);
        assertEq(
            account.isValidSignature(hash, abi.encode(auth, client, r, s)),
            bytes4(0x1626ba7e),
            "V3 challenge must verify"
        );
        bytes32 wrong = keccak256(
            abi.encodePacked(DOMAIN_V4, uint8(0x16), block.chainid, address(account), hash)
        );
        (auth, client, r, s) = _sigOwner(wrong);
        assertEq(
            account.isValidSignature(hash, abi.encode(auth, client, r, s)),
            bytes4(0xffffffff),
            "V4 1271 challenge must fail on Batch"
        );
    }

    /// @dev Pre-rotation permission works on both live paths (direct single +
    /// batch executor); rotation revokes it with `SessionStaleGeneration`
    /// (before expiry/seq); re-grant under the new owner works.
    function test_BatchRotateRevokesSessions() public {
        PeridotPermissionExecutor executor = new PeridotPermissionExecutor();
        _installModule(2, address(executor));
        bytes32 pid = _grant(address(game), MockGame.recordScore.selector, 1 ether);
        assertEq(account.sessionGeneration(), 0, "fresh epoch must be 0");
        assertEq(account.getPermission(pid).generation, 0, "grant must stamp current epoch");

        // Pre-rotation: direct single works.
        bytes memory singleData = abi.encodeCall(MockGame.recordScore, (4));
        bytes32 singleP = _execSinglePayloadTo(
            pid, 0, address(game), 0, singleData, DEADLINE, POLICY_V1, 0, address(this)
        );
        (bytes memory sa, bytes memory sc, bytes32 sr, bytes32 ss) = _sigSession(singleP);
        account.executeWithPermission(
            pid, address(game), 0, singleData, DEADLINE, 0, POLICY_V1, 0, 0, address(this), sa, sc, sr, ss
        );
        assertEq(game.scores(address(account)), 4);

        // Pre-rotation: batch via executor works (seq 1).
        address[] memory targets = new address[](1);
        targets[0] = address(game);
        uint256[] memory values = new uint256[](1);
        bytes[] memory datas = new bytes[](1);
        datas[0] = abi.encodeCall(MockGame.recordScore, (5));
        _execBatchSession(executor, pid, targets, values, datas, 1, 0, 0);
        assertEq(game.scores(address(account)), 9);

        _rotate(1, SX, SY);
        assertEq(account.sessionGeneration(), 1, "rotation must bump the epoch");
        assertEq(account.authorityX(), SX, "rotation must move authority");

        // Stale: batch path dies SessionStaleGeneration (seq 2, fresh signature).
        bytes32 opsHash = keccak256(abi.encode(targets, values, datas));
        bytes32 staleBatchP = _sessionBatchPayloadTo(
            pid, 2, opsHash, DEADLINE, POLICY_V1, 0, address(this)
        );
        (bytes memory ba, bytes memory bc, bytes32 br, bytes32 bs) = _sigSession(staleBatchP);
        bytes memory staleBatch = abi.encode(
            pid, targets, values, datas, DEADLINE, uint64(2), POLICY_V1, 0, 0, address(this), ba, bc, br, bs
        );
        try executor.executeViaPermissionV2(payable(address(account)), account.MODE_BATCH(), staleBatch) {
            fail("expected revert");
        } catch (bytes memory ret) {
            assertEq(bytes4(ret), PeridotAccountBatch.SessionStaleGeneration.selector, "batch stale selector");
        }
        assertEq(game.scores(address(account)), 9, "stale batch must not touch target");

        // Stale: direct single path dies SessionStaleGeneration (fresh seq 2).
        bytes32 staleSingleP =
            _execSinglePayloadTo(pid, 2, address(game), 0, singleData, DEADLINE, POLICY_V1, 0, address(this));
        (bytes memory xa, bytes memory xc, bytes32 xr, bytes32 xs) = _sigSession(staleSingleP);
        try account.executeWithPermission(
            pid, address(game), 0, singleData, DEADLINE, 2, POLICY_V1, 0, 0, address(this), xa, xc, xr, xs
        ) {
            fail("expected revert");
        } catch (bytes memory ret) {
            assertEq(bytes4(ret), PeridotAccountBatch.SessionStaleGeneration.selector, "single stale selector");
        }
        assertEq(game.scores(address(account)), 9);

        // Recovery: new owner (key 2) re-grants the old session key (key 2 ==
        // new authority, safe for this test); fresh stamp (1) executes.
        bytes32 pid2 = _grantAs(2, address(game), MockGame.recordScore.selector, 1 ether);
        assertEq(account.getPermission(pid2).generation, 1, "re-grant must stamp new epoch");
        bytes32 freshP = _execSinglePayloadTo(
            pid2, 0, address(game), 0, singleData, DEADLINE, POLICY_V1, 0, address(this)
        );
        (bytes memory fa, bytes memory fc, bytes32 fr, bytes32 fs) = _sigSession(freshP);
        account.executeWithPermission(
            pid2, address(game), 0, singleData, DEADLINE, 0, POLICY_V1, 0, 0, address(this), fa, fc, fr, fs
        );
        assertEq(game.scores(address(account)), 13, "re-granted permission executes");
    }

    /// @dev Legacy/pre-upgrade record semantics: fabricated record with no
    /// generation field reads 0 (matching a fresh epoch) and executes; it dies
    /// `SessionStaleGeneration` after the first rotation.
    function test_BatchLegacyRecordGeneration() public {
        EvilTargetBatch evil = new EvilTargetBatch(address(account));
        bytes32 pid = keccak256("legacy-batch-record");
        _fabricateRecord(pid, address(evil), EvilTargetBatch.poke.selector);
        assertEq(account.getPermission(pid).generation, 0, "legacy record reads generation 0");
        bytes memory data = abi.encodeCall(EvilTargetBatch.poke, (7));
        bytes32 p0 = _execSinglePayloadTo(pid, 0, address(evil), 0, data, DEADLINE, POLICY_V1, 0, address(this));
        (bytes memory a0, bytes memory c0, bytes32 r0, bytes32 s0) = _sigSession(p0);
        account.executeWithPermission(
            pid, address(evil), 0, data, DEADLINE, 0, POLICY_V1, 0, 0, address(this), a0, c0, r0, s0
        );
        assertEq(evil.number(), 7);
        _rotate(1, GX, GY); // rotate back to key 1 (owner signs with key 1 currently)
        assertEq(account.sessionGeneration(), 1);
        bytes32 p1 = _execSinglePayloadTo(pid, 1, address(evil), 0, data, DEADLINE, POLICY_V1, 0, address(this));
        (bytes memory a1, bytes memory c1, bytes32 r1, bytes32 s1) = _sigSession(p1);
        try account.executeWithPermission(
            pid, address(evil), 0, data, DEADLINE, 1, POLICY_V1, 0, 0, address(this), a1, c1, r1, s1
        ) {
            fail("expected revert");
        } catch (bytes memory ret) {
            assertEq(bytes4(ret), PeridotAccountBatch.SessionStaleGeneration.selector, "legacy stale selector");
        }
        assertEq(evil.number(), 7);
    }

    /// @dev WP5: batch permission payload binds `feeRecipient` under
    /// DOMAIN_PERM_V3 — a swapped recipient or old V2 payload never verifies.
    function test_BatchSessionFeeRecipientBound() public {
        PeridotPermissionExecutor executor = new PeridotPermissionExecutor();
        _installModule(2, address(executor));
        bytes32 pid = _grant(address(game), MockGame.recordScore.selector, 1 ether);
        address[] memory targets = new address[](1);
        targets[0] = address(game);
        uint256[] memory values = new uint256[](1);
        bytes[] memory datas = new bytes[](1);
        datas[0] = abi.encodeCall(MockGame.recordScore, (1));
        bytes32 opsHash = keccak256(abi.encode(targets, values, datas));
        address signedRecipient = address(0xBEEF);
        bytes32 payload = _sessionBatchPayloadTo(
            pid, 0, opsHash, DEADLINE, POLICY_V1, 0, signedRecipient
        );
        (bytes memory auth, bytes memory client, bytes32 r, bytes32 s) = _sigSession(payload);
        bytes memory swapped = abi.encode(
            pid, targets, values, datas, DEADLINE, uint64(0), POLICY_V1, 0, 0, address(0xCAFE), auth, client, r, s
        );
        try executor.executeViaPermissionV2(payable(address(account)), account.MODE_BATCH(), swapped) {
            fail("expected revert");
        } catch (bytes memory ret) {
            assertEq(bytes4(ret), PeridotAccountBatch.InvalidChallenge.selector, "swapped batch recipient");
        }
        // Old V2 batch payload (no feeRecipient, v2 domain) fails too.
        bytes32 payloadV2 = keccak256(
            abi.encodePacked(
                DOMAIN_PERM_V2, uint8(0x12), account.MODE_BATCH(), block.chainid, address(account), pid, uint64(0),
                opsHash, DEADLINE, POLICY_V1, uint256(0)
            )
        );
        (bytes memory a2, bytes memory c2, bytes32 r2, bytes32 s2) = _sigSession(payloadV2);
        bytes memory v2 = abi.encode(
            pid, targets, values, datas, DEADLINE, uint64(0), POLICY_V1, 0, 0, address(this), a2, c2, r2, s2
        );
        try executor.executeViaPermissionV2(payable(address(account)), account.MODE_BATCH(), v2) {
            fail("expected revert");
        } catch (bytes memory ret) {
            assertEq(bytes4(ret), PeridotAccountBatch.InvalidChallenge.selector, "V2 batch payload must not verify");
        }
        assertEq(game.scores(address(account)), 0);
        assertEq(account.getPermission(pid).seq, 0);
    }

    /// @dev Fabricate a legacy (generation 0) permission record directly in
    /// proxy storage. Slot layout mirrors PeridotPermission: `_permissions` at
    /// slot 3; record slot base+2 packs validAfter/validUntil/kind, base+3
    /// target+selector; appended `generation` at base+12 stays 0.
    function _fabricateRecord(bytes32 pid, address target, bytes4 selector) internal {
        bytes32 base = keccak256(abi.encode(pid, uint256(3)));
        vm.store(address(account), base, SX);
        vm.store(address(account), bytes32(uint256(base) + 1), SY);
        uint64 validAfter = 1_000_000;
        uint64 validUntil = 1_000_000 + 7 days;
        uint256 packed = uint256(validAfter) | (uint256(validUntil) << 64) | (uint256(1) << 192);
        vm.store(address(account), bytes32(uint256(base) + 2), bytes32(packed));
        uint256 scopeWord = uint256(uint160(target)) | (uint256(uint32(selector)) << 160);
        vm.store(address(account), bytes32(uint256(base) + 3), bytes32(scopeWord));
    }

    // ---- fuzz: owner batch shape (properties over money paths) ----

    /// @dev Bounded fuzz: n in 1..5, deltas in 1..100. Scores must equal the
    /// exact sum and exactly one nonce must be consumed per batch.
    function testFuzz_BatchOwnerShape(uint8 nRaw, uint256 seed) public {
        uint256 n = bound(nRaw, 1, 5);
        address[] memory targets = new address[](n);
        uint256[] memory values = new uint256[](n);
        bytes[] memory datas = new bytes[](n);
        uint256 expectedTotal;
        for (uint256 i = 0; i < n; i++) {
            uint256 delta = bound(uint256(keccak256(abi.encode(seed, i))), 1, 100);
            targets[i] = address(game);
            values[i] = 0;
            datas[i] = abi.encodeCall(MockGame.recordScore, (delta));
            expectedTotal += delta;
        }
        uint256 before = game.scores(address(account));
        uint64 nonceBefore = account.nonce();
        uint256 netFee = 0.004 ether;
        _execBatchOwner(targets, values, datas, netFee, netFee + netFee / 2);
        assertEq(game.scores(address(account)), before + expectedTotal, "exact sum");
        assertEq(account.nonce(), nonceBefore + 1, "one nonce per batch");
    }

    function test_ExecuteV4PolicyV3TenPercent() public {
        uint256 netFee = 0.002 ether;
        uint256 protocolFee = netFee / 10;
        uint16 policy = 3;
        uint256 maxFee = netFee + protocolFee;
        bytes32 payload = keccak256(
            abi.encodePacked(
                DOMAIN_V4,
                uint8(0x01),
                block.chainid,
                address(account),
                account.nonce(),
                address(0x1234),
                uint256(0),
                keccak256(""),
                DEADLINE,
                policy,
                maxFee,
                address(this)
            )
        );
        (bytes memory auth, bytes memory client, bytes32 r, bytes32 s) = _sigOwner(payload);
        uint256 factoryBefore = address(factory).balance;
        uint256 relayerBefore = address(this).balance;
        account.executeV4(address(0x1234), 0, "", DEADLINE, policy, maxFee, netFee, address(this), auth, client, r, s);
        assertEq(address(factory).balance, factoryBefore + protocolFee, "10% protocol fee");
        assertEq(address(this).balance, relayerBefore + netFee, "exact relayer reimbursement");
        assertEq(account.nonce(), 1);
    }

    // --- feeRecipient binding (owner batch / 7579 / activation) ---

    address constant FEE = address(0xFEE);

    function test_BatchOwnerPaysBoundFeeRecipient() public {
        address[] memory targets = new address[](1);
        targets[0] = address(game);
        uint256[] memory values = new uint256[](1);
        bytes[] memory datas = new bytes[](1);
        datas[0] = abi.encodeCall(MockGame.recordScore, (1));
        uint256 netFee = 0.002 ether;
        uint256 protocol = netFee / 2;
        bytes32 opsHash = keccak256(abi.encode(targets, values, datas));
        bytes32 payload = _ownerBatchPayload(opsHash, account.nonce(), DEADLINE, POLICY_V1, netFee + protocol, FEE);
        (bytes memory auth, bytes memory client, bytes32 r, bytes32 s) = _sigOwner(payload);
        bytes memory execCalldata = abi.encode(
            targets, values, datas, DEADLINE, POLICY_V1, netFee + protocol, netFee, FEE, auth, client, r, s
        );
        uint256 feeBefore = FEE.balance;
        uint256 selfBefore = address(this).balance;
        account.executeV4(account.MODE_BATCH(), execCalldata);
        assertEq(FEE.balance, feeBefore + netFee, "signed feeRecipient paid");
        assertEq(address(this).balance, selfBefore, "submitter not paid");
        assertEq(game.scores(address(account)), 1);
        // Substituted recipient → InvalidChallenge.
        bytes32 payload2 = _ownerBatchPayload(opsHash, account.nonce(), DEADLINE, POLICY_V1, netFee + protocol, FEE);
        (auth, client, r, s) = _sigOwner(payload2);
        bytes memory swapped = abi.encode(
            targets, values, datas, DEADLINE, POLICY_V1, netFee + protocol, netFee, address(0xCAFE), auth, client, r, s
        );
        bytes32 batchMode = account.MODE_BATCH();
        vm.expectRevert(PeridotAccountBatch.InvalidChallenge.selector);
        account.executeV4(batchMode, swapped);
        // Zero recipient rejected pre-verify.
        vm.expectRevert(PeridotAccountBatch.ZeroAuthority.selector);
        account.executeV4(
            batchMode,
            abi.encode(targets, values, datas, DEADLINE, POLICY_V1, netFee + protocol, netFee, address(0), auth, client, r, s)
        );
    }

    function test_Single7579PaysBoundFeeRecipient() public {
        address to = address(0x1234);
        uint256 netFee = 0.002 ether;
        uint256 protocol = netFee / 2;
        vm.deal(address(account), 1 ether);
        bytes32 payload = keccak256(
            abi.encodePacked(
                DOMAIN_PERM_V2, uint8(0x15), block.chainid, address(account), account.nonce(), to, uint256(0),
                keccak256(""), DEADLINE, POLICY_V1, netFee + protocol, FEE
            )
        );
        (bytes memory auth, bytes memory client, bytes32 r, bytes32 s) = _sigOwner(payload);
        uint256 feeBefore = FEE.balance;
        account.executeV4(
            account.MODE_SINGLE_DEFAULT(),
            abi.encode(to, uint256(0), "", DEADLINE, POLICY_V1, netFee + protocol, netFee, FEE, auth, client, r, s)
        );
        assertEq(FEE.balance, feeBefore + netFee);
        assertEq(account.nonce(), 1);
        // Swapped recipient → InvalidChallenge.
        bytes32 payload2 = keccak256(
            abi.encodePacked(
                DOMAIN_PERM_V2, uint8(0x15), block.chainid, address(account), account.nonce(), to, uint256(0),
                keccak256(""), DEADLINE, POLICY_V1, uint256(0), FEE
            )
        );
        (auth, client, r, s) = _sigOwner(payload2);
        bytes32 singleMode = account.MODE_SINGLE_DEFAULT();
        vm.expectRevert(PeridotAccountBatch.InvalidChallenge.selector);
        account.executeV4(
            singleMode,
            abi.encode(to, uint256(0), "", DEADLINE, POLICY_V1, 0, 0, address(0xCAFE), auth, client, r, s)
        );
    }

    function test_BatchActivationPaysBoundFeeRecipient() public {
        bytes32 pidNew = keccak256("batch-pid-fee");
        address predicted = factory.predictBound(pidNew, GX, GY);
        uint256 netFee = 0.002 ether;
        uint256 protocol = netFee / 2;
        vm.deal(predicted, netFee + protocol);
        bytes32 payload = keccak256(
            abi.encodePacked(
                DOMAIN_V4, uint8(0x05), keccak256(abi.encodePacked(pidNew, GX, GY)), GX, GY, POLICY_V1,
                netFee + protocol, DEADLINE, block.chainid, address(factory), FEE
            )
        );
        (bytes memory auth, bytes memory client, bytes32 r, bytes32 s) = _sigOwner(payload);
        uint256 feeBefore = FEE.balance;
        vm.prank(address(0xbEEF));
        address a = factory.deployAndInitV4(
            pidNew, GX, GY, POLICY_V1, netFee + protocol, DEADLINE, netFee, FEE, auth, client, r, s
        );
        assertEq(a, predicted);
        assertEq(FEE.balance, feeBefore + netFee);
        assertEq(address(0xbEEF).balance, 0);
        // Substituted recipient → InitFailed (fresh pid; the first is deployed).
        bytes32 pidNew2 = keccak256("batch-pid-fee-2");
        address predicted2 = factory.predictBound(pidNew2, GX, GY);
        vm.deal(predicted2, netFee + protocol);
        bytes32 payload2 = keccak256(
            abi.encodePacked(
                DOMAIN_V4, uint8(0x05), keccak256(abi.encodePacked(pidNew2, GX, GY)), GX, GY, POLICY_V1,
                netFee + protocol, DEADLINE, block.chainid, address(factory), FEE
            )
        );
        (auth, client, r, s) = _sigOwner(payload2);
        vm.expectRevert(PeridotFactory.InitFailed.selector);
        factory.deployAndInitV4(
            pidNew2, GX, GY, POLICY_V1, netFee + protocol, DEADLINE, netFee, address(0xCAFE), auth, client, r, s
        );
        assertEq(predicted2.code.length, 0);
    }

    // --- guardian time-lock recovery ---

    function _setGuardianPayload(address account_, uint64 n_, address newGuardian, uint64 deadline)
        internal
        view
        returns (bytes32)
    {
        return keccak256(
            abi.encodePacked(DOMAIN_V3, uint8(0x17), block.chainid, account_, n_, newGuardian, deadline)
        );
    }

    function _cancelRecoveryPayload(address account_, uint64 n_, uint64 deadline)
        internal
        view
        returns (bytes32)
    {
        return keccak256(abi.encodePacked(DOMAIN_V3, uint8(0x18), block.chainid, account_, n_, deadline));
    }

    function _setGuardian(address g) internal {
        bytes32 p = _setGuardianPayload(address(account), account.nonce(), g, DEADLINE);
        (bytes memory auth, bytes memory client, bytes32 r, bytes32 s) = _sigOwner(p);
        account.setGuardian(g, DEADLINE, auth, client, r, s);
    }

    function test_BatchRecoverySetGuardianOwnerOnly() public {
        address g = address(0x9001);
        bytes32 p = _setGuardianPayload(address(account), 0, g, DEADLINE);
        (bytes memory a, bytes memory c, bytes32 r, bytes32 s) = _sigAs(2, p);
        vm.expectRevert(PeridotAccountBatch.Unauthorized.selector);
        account.setGuardian(g, DEADLINE, a, c, r, s);
        bytes32 pExpired = _setGuardianPayload(address(account), 0, g, 999_999);
        (a, c, r, s) = _sigAs(1, pExpired);
        vm.expectRevert(PeridotAccountBatch.Expired.selector);
        account.setGuardian(g, 999_999, a, c, r, s);
        (bytes memory oa, bytes memory oc, bytes32 orr, bytes32 os) = _sigAs(1, p);
        vm.expectEmit(false, false, false, true, address(account));
        emit PeridotAccountBatch.GuardianUpdated(g, 0);
        account.setGuardian(g, DEADLINE, oa, oc, orr, os);
        assertEq(account.guardian(), g);
        assertEq(account.nonce(), 1);
        _setGuardian(address(0));
        assertEq(account.guardian(), address(0));
        vm.expectRevert(PeridotAccountBatch.NotGuardian.selector);
        vm.prank(g);
        account.initiateRecovery(SX, SY);
    }

    function test_BatchRecoveryInitiateGuardianOnlyAndPendingReject() public {
        vm.expectRevert(PeridotAccountBatch.NotGuardian.selector);
        account.initiateRecovery(SX, SY);
        _setGuardian(address(0x9001));
        vm.expectRevert(PeridotAccountBatch.NotGuardian.selector);
        vm.prank(address(0xdead));
        account.initiateRecovery(SX, SY);
        vm.expectRevert(PeridotAccountBatch.ZeroAuthority.selector);
        vm.prank(address(0x9001));
        account.initiateRecovery(bytes32(0), bytes32(0));
        uint64 expectedAfter = uint64(block.timestamp) + 3 days;
        vm.prank(address(0x9001));
        account.initiateRecovery(SX, SY);
        (bytes32 rx, bytes32 ry, uint64 execAfter) = account.recoveryRequest();
        assertEq(rx, SX);
        assertEq(ry, SY);
        assertEq(execAfter, expectedAfter);
        assertEq(account.RECOVERY_DELAY(), 3 days);
        vm.expectRevert(PeridotAccountBatch.RecoveryPending.selector);
        vm.prank(address(0x9001));
        account.initiateRecovery(SX, SY);
    }

    function test_BatchRecoveryCancelOwnerOnly() public {
        bytes32 pNone = _cancelRecoveryPayload(address(account), account.nonce(), DEADLINE);
        (bytes memory auth, bytes memory client, bytes32 r, bytes32 s) = _sigAs(1, pNone);
        vm.expectRevert(PeridotAccountBatch.RecoveryNotFound.selector);
        account.cancelRecovery(DEADLINE, auth, client, r, s);
        _setGuardian(address(0x9001));
        vm.prank(address(0x9001));
        account.initiateRecovery(SX, SY);
        bytes32 pc = _cancelRecoveryPayload(address(account), account.nonce(), DEADLINE);
        (auth, client, r, s) = _sigAs(2, pc);
        vm.expectRevert(PeridotAccountBatch.Unauthorized.selector);
        account.cancelRecovery(DEADLINE, auth, client, r, s);
        uint64 nBefore = account.nonce();
        (auth, client, r, s) = _sigAs(1, pc);
        account.cancelRecovery(DEADLINE, auth, client, r, s);
        (bytes32 rx,, uint64 execAfter) = account.recoveryRequest();
        assertEq(rx, bytes32(0));
        assertEq(execAfter, 0);
        assertEq(account.nonce(), nBefore + 1);
    }

    function test_BatchRecoveryFinalizeEarlyRejectAndMatureRotates() public {
        _setGuardian(address(0x9001));
        vm.expectRevert(PeridotAccountBatch.RecoveryNotFound.selector);
        account.finalizeRecovery();
        vm.prank(address(0x9001));
        account.initiateRecovery(SX, SY);
        vm.expectRevert(PeridotAccountBatch.RecoveryNotReady.selector);
        account.finalizeRecovery();
        vm.warp(uint64(block.timestamp) + 3 days);
        uint64 nonceBefore = account.nonce();
        uint8 genBefore = account.sessionGeneration();
        vm.expectEmit(false, false, false, true, address(account));
        emit PeridotAccountBatch.AuthorityUpdated(SX, SY, nonceBefore);
        vm.expectEmit(false, false, false, true, address(account));
        emit PeridotAccountBatch.RecoveryFinalized(SX, SY);
        vm.prank(address(0xdead)); // permissionless
        account.finalizeRecovery();
        assertEq(account.authorityX(), SX);
        assertEq(account.authorityY(), SY);
        assertEq(account.sessionGeneration(), genBefore + 1);
        assertEq(account.nonce(), nonceBefore + 1);
        (bytes32 rx,, uint64 execAfter) = account.recoveryRequest();
        assertEq(rx, bytes32(0));
        assertEq(execAfter, 0);
        // Old key is dead; new key (privkey 2 == SX/SY) works.
        uint64 dl = uint64(block.timestamp) + 100;
        bytes32 pOld = keccak256(
            abi.encodePacked(
                DOMAIN_V4, uint8(0x01), block.chainid, address(account), account.nonce(), address(0x1234),
                uint256(0), keccak256(""), dl, POLICY_V1, uint256(0), address(this)
            )
        );
        (bytes memory oa, bytes memory oc, bytes32 orr, bytes32 os) = _sigOwner(pOld);
        vm.expectRevert(PeridotAccountBatch.Unauthorized.selector);
        account.executeV4(address(0x1234), 0, "", dl, POLICY_V1, 0, 0, address(this), oa, oc, orr, os);
        bytes32 pNew = keccak256(
            abi.encodePacked(
                DOMAIN_V4, uint8(0x01), block.chainid, address(account), account.nonce(), address(0x1234),
                uint256(0), keccak256(""), dl, POLICY_V1, uint256(0), address(this)
            )
        );
        (bytes memory na, bytes memory nc, bytes32 nr, bytes32 ns) = _sigAs(2, pNew);
        account.executeV4(address(0x1234), 0, "", dl, POLICY_V1, 0, 0, address(this), na, nc, nr, ns);
        assertEq(account.nonce(), nonceBefore + 2);
    }

    function test_BatchRecoveryUpdateAuthorityAndSetGuardianClearPending() public {
        _setGuardian(address(0x9001));
        vm.prank(address(0x9001));
        account.initiateRecovery(SX, SY);
        _setGuardian(address(0x9002));
        (bytes32 rx,, uint64 execAfter) = account.recoveryRequest();
        assertEq(rx, bytes32(0));
        assertEq(execAfter, 0);
        vm.prank(address(0x9002));
        account.initiateRecovery(SX, SY);
        _rotate(1, SX, SY);
        (rx,, execAfter) = account.recoveryRequest();
        assertEq(rx, bytes32(0));
        assertEq(execAfter, 0);
        vm.expectRevert(PeridotAccountBatch.RecoveryNotFound.selector);
        account.finalizeRecovery();
    }

    function test_BatchRecoveryFinalizeRejectsZeroNewAuthority() public {
        vm.store(address(account), bytes32(uint256(48)), bytes32(uint256(uint64(block.timestamp))));
        vm.expectRevert(PeridotAccountBatch.ZeroAuthority.selector);
        account.finalizeRecovery();
    }

    // --- base64url (mirrors the V3/V4 suites) ---

    function b64url(bytes memory data) internal pure returns (string memory) {
        bytes memory table = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
        uint256 len = data.length;
        uint256 outLen = ((len + 2) / 3) * 4 - (3 - (len % 3 == 0 ? 3 : len % 3));
        bytes memory out = new bytes(outLen);
        uint256 j;
        for (uint256 i; i < len;) {
            uint256 b0 = uint8(data[i]);
            uint256 b1 = i + 1 < len ? uint8(data[i + 1]) : 0;
            uint256 b2 = i + 2 < len ? uint8(data[i + 2]) : 0;
            uint256 n_ = (b0 << 16) | (b1 << 8) | b2;
            out[j++] = table[(n_ >> 18) & 0x3f];
            out[j++] = table[(n_ >> 12) & 0x3f];
            if (i + 1 < len) out[j++] = table[(n_ >> 6) & 0x3f];
            if (i + 2 < len) out[j++] = table[n_ & 0x3f];
            unchecked {
                i += 3;
            }
        }
        return string(out);
    }
}
