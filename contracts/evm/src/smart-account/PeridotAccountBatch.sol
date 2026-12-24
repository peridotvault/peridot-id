// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {P256} from "@openzeppelin/contracts/utils/cryptography/P256.sol";
import {Base64Url} from "./Base64Url.sol";

/// @title PeridotAccountBatch — V4-only passkey smart account with ERC-7579 MODE_BATCH.
/// @notice EVM counterpart of the Solana smart-account program: the authority is a
/// secp256r1 (P-256) WebAuthn passkey. Deployed as an EIP-1167 minimal proxy behind
/// `PeridotFactory` (CREATE2), so the address is counterfactual and identical on
/// every chain that shares the factory. The passkey signs
/// `authenticatorData ‖ sha256(clientDataJSON)` with a domain-separated payload
/// as the WebAuthn challenge — the same binding as `auth.rs::verify_secp256r1_v2`.
/// @dev V4 invariants (see `contracts/WHITEPAPER.md` §2):
/// - The user authorizes the transaction intent plus a `feePolicyVersion` — never
///   amounts. The submitter attests `networkFee`; the contract recomputes
///   `protocolFee` from the immutable policy table and enforces the split:
///   relayerFee (`= networkFee`) → fee payer, protocolFee → factory vault.
/// - The attested `networkFee` is sanity-bounded on-chain against measured gas
///   (`GasAnomaly`); receipt reconciliation verifies attestation vs actual.
/// - Every payload starts with its domain ‖ opTag (+ mode for 7579 paths) so
///   older versions, sibling operations, and single/batch shapes can never verify.
/// - `initializeV4` is reachable only atomically through the factory's passkey-bound
///   `deployAndInitV4` and verifies the activation authorization itself: a compromised
///   relayer can neither choose the authority, squat a salt, change the fee
///   policy, nor redirect funds or revenue.
/// @dev V4-only implementation (ANT-763): the frozen V1/V3 entrypoints were
/// dropped to fit EIP-170 after MODE_BATCH was added. Deployed behind a NEW
/// factory; pre-existing accounts keep the audited `PeridotAccount` bytecode.
contract PeridotAccountBatch {
    uint8 internal constant OP_EXECUTE = 0x01;
    uint8 internal constant OP_ROTATE = 0x03;
    uint8 internal constant OP_ACTIVATE = 0x05;

    /// @dev Fee policy v1: 50% protocol fee (5000 bps of the attested network fee).
    /// Never hardcoded at call sites; new versions arrive via contract upgrade,
    /// never via per-call fields. FROZEN: v1 semantics never change (ANT-544 B-AC9).
    /// @dev ANT-747 (parent ANT-743): on-chain minimum-fee floors are REMOVED.
    /// v2 keeps its version number (in-flight signed intents keep settling) but
    /// settles the pure percentage leg only — identical to v1. No chain table,
    /// no MAX formula: low-cost chains (Monad etc.) settle without floors.
    uint16 internal constant FEE_POLICY_V1 = 1;
    uint256 internal constant PROTOCOL_FEE_BPS_V1 = 5000;
    uint256 internal constant MAX_PROTOCOL_FEE_BPS = 5000;

    /// @dev Fee policy v2 (ANT-544 FR-B, ANT-556): accepted for settlements
    /// signed before ANT-747; percentage leg 5000 bps, floor leg REMOVED
    /// (ANT-747). `protocolFee = floor(networkFee × bps / 10_000)` — the v2
    /// row is `(5000, 0)` on every chain.
    uint16 internal constant FEE_POLICY_V2 = 2;
    uint256 internal constant PROTOCOL_FEE_BPS_V2 = 5000; // ANT-747: floor leg removed; percentage leg only.
    /// Policy v3: 10% of the attested network fee (market rate: 8-10%).
    uint16 internal constant FEE_POLICY_V3 = 3;
    uint256 internal constant PROTOCOL_FEE_BPS_V3 = 1000;

    /// @dev Sanity-bound multiplier: attested networkFee must fit within 2× the
    /// measured execution cost. A bound, not pricing — covers verification/payout
    /// overhead and testnet L2 data fees with headroom.
    uint256 internal constant GAS_SANITY_NUMERATOR = 2;

    /// @dev Maximum authorization lifetime (seconds). Bounds cross-context replay.
    uint64 internal constant MAX_TTL = 600;

    // ---- V4 permission layer (see `contracts/WHITEPAPER.md` §10, canonical) ----
    /// @dev Permission domain. Deliberately DIFFERENT from the owner domains
    /// (DOMAIN_V4) so an owner signature can never verify as a permission
    /// signature and vice versa — this is the load-bearing OWNER vs PERMISSION
    /// distinction (both use P-256). V1 domain + entrypoints were dropped in
    /// this V4-only implementation (pre-existing v1 grants sunset naturally
    /// on the frozen `PeridotAccount` bytecode).
    bytes public constant DOMAIN_PERM_V2 = "PID|EVM|PERMISSION|v2";
    bytes public constant DOMAIN_PERM = "PID|EVM|PERMISSION|v2";
    /// @dev v3 permission-execution domain (WP5): binds the settled
    /// `feeRecipient` into the session-signed payload. Grant/revoke/module
    /// stay v2; v2 permission-execution payloads never verify (no downgrade path).
    bytes public constant DOMAIN_PERM_V3 = "PID|EVM|PERMISSION|v3";

    /// @dev Owner non-fee domain: rotation and ERC-1271 use the same V3
    /// challenge layout as the core/adapter builders and legacy PeridotAccount.
    bytes public constant DOMAIN_V3 = "PID|EVM|SMART_ACCOUNT|v3";

    /// @dev V4 owner-execution domain (ANT-544 B5, ANT-556): fee-capped owner
    /// authorization family. Disjoint from the PERM domain, so V4 signatures
    /// can never verify as permission ones (and vice versa).
    bytes public constant DOMAIN_V4 = "PID|EVM|SMART_ACCOUNT|v4";

    uint8 internal constant OP_GRANT = 0x10;
    uint8 internal constant OP_REVOKE = 0x11;
    uint8 internal constant OP_PERM_EXEC = 0x12;
    uint8 internal constant OP_INSTALL = 0x13;
    uint8 internal constant OP_UNINSTALL = 0x14;
    uint8 internal constant OP_EXEC7579 = 0x15;
    uint8 internal constant OP_1271 = 0x16;
    /// @dev Owner-signed guardian recovery ops (DOMAIN_V3, same shape as rotation).
    uint8 internal constant OP_SET_GUARDIAN = 0x17;
    uint8 internal constant OP_CANCEL_RECOVERY = 0x18;

    /// @dev Guardian recovery time-lock: guardian initiates, anyone finalizes
    /// after this delay; old owner keys can cancel throughout the window.
    uint64 public constant RECOVERY_DELAY = 3 days;

    /// @dev Permission kinds. 0 = empty slot (no permission).
    /// ANT-556 Option A: sessions are NONFINANCIAL-only. Financial kinds 2–5
    /// (ETH/ERC20/ERC721/ERC1155) are REMOVED — a session key alone can never
    /// move value again. Numeric values 2–5 are never reused (history would
    /// otherwise reinterpret); any grant carrying them reverts `ScopeMismatch`.
    uint8 internal constant KIND_NONFINANCIAL = 1;

    /// @dev Longest permission lifetime (seconds): 30 days. Bounds standing authority;
    /// every execution additionally carries a ≤600s deadline (MAX_TTL).
    uint64 internal constant MAX_PERMISSION_TTL = 30 days;
    /// @dev Cap on permission-execution calldata (bytes). Matches the SVM execute cap.
    uint256 internal constant MAX_PERM_DATA = 10_240;

    // ERC-7579 module types (spec §"Module Types").
    uint256 public constant MODULE_TYPE_VALIDATOR = 1;
    uint256 public constant MODULE_TYPE_EXECUTOR = 2;
    uint256 public constant MODULE_TYPE_FALLBACK = 3;
    uint256 public constant MODULE_TYPE_HOOK = 4;

    /// @dev Single-call execution mode (ERC-7579 CallType 0x00 = call, ExecType 0x00 = default).
    bytes32 public constant MODE_SINGLE_DEFAULT = bytes32(0);

    /// @dev Batch execution mode (ERC-7579 CallType 0x01 = batch, ExecType 0x00 = default).
    /// One owner/session signature authorizes an atomic same-target+selector batch
    /// (1..10 ops); a single fee computation + payout pair is amortized over the batch.
    /// Delegatecall modes stay permanently unsupported — see WHITEPAPER.md §10.
    bytes32 public constant MODE_BATCH = bytes32(uint256(0x01) << 248);

    /// @dev Batch bounds: 1..10 ops, 64 KiB total calldata. Bounds worst-case gas
    /// (the signer pays, so oversize batches are self-DoS only) and keeps receipt
    /// shapes predictable for backend reconciliation.
    uint256 internal constant MAX_BATCH_OPS = 10;
    uint256 internal constant MAX_BATCH_CALLDATA = 64 * 1024;

    /// @dev ERC-4337 EntryPoint reservation. Zero = 7579 `executeV4` stays
    /// self-or-EntryPoint gated with no EntryPoint set; a future implementation
    /// may set it. `executeFromExecutorV2` (permission path) is live today.
    address public constant ENTRY_POINT = address(0);

    /// @dev ERC-1271 magic values.
    bytes4 internal constant MAGIC_1271 = 0x1626ba7e;
    bytes4 internal constant MAGIC_1271_INVALID = 0xffffffff;
    /// @dev ERC-7739 support probe (hash + empty signature).
    bytes32 internal constant PROBE_7739_HASH = bytes32(0x7739773977397739773977397739773977397739773977397739773977397739);
    bytes4 internal constant MAGIC_7739 = 0x77390001;

    bytes32 public authorityX;
    bytes32 public authorityY;
    uint64 public nonce;
    bool public initialized;
    /// @dev Canonical revenue recipient: the deploying factory itself, which
    /// accumulates protocol revenue. Set once at init; no setter exists.
    address public factory;

    /// @dev Storage gap for future execution paths (e.g. ERC-4337 adapter).
    /// New state MUST be appended after this gap, never reordered.
    /// @dev V4 consumes 3 slots (permissions, modules, lock); the remainder stays reserved.
    mapping(bytes32 => Permission) private _permissions;
    mapping(uint256 => mapping(address => bool)) private _modules;
    bool private _locked;
    uint256[38] private __gap;

    error AlreadyInitialized();
    error NotInitialized();
    error Unauthorized();
    error InvalidChallenge();
    error Expired();
    error CallFailed();
    error ZeroAuthority();
    error SaltNotBound();
    error InsufficientFunds();
    error UnknownFeePolicy();
    error ExceedsMaxBps();
    error GasAnomaly();
    error InvalidTarget();
    // ---- V4 errors ----
    error PermissionNotFound();
    error AlreadyRevoked();
    error PermissionExpired();
    error BadSeq();
    error ScopeMismatch();
    error DeniedSelector();
    error LimitExceeded();
    error FeeExceedsMax();
    error BadPermissionId();
    error PermissionTTLExceeded();
    error UnsupportedExecutionMode();
    error UnsupportedModuleType();
    error NotModule();
    error AlreadyInstalled();
    error Reentrancy();
    error EmptyBatch();
    error BatchTooLarge();
    /// @dev ANT-868 B3 (EVM parity of the SVM generation epoch): a permission
    /// executed after its stamped generation went stale (owner rotated since
    /// registration). Distinct from `AlreadyRevoked` so UX/indexers can tell
    /// "rotated, re-grant" apart.
    error SessionStaleGeneration();
    // ---- guardian recovery errors ----
    error NotGuardian();
    error RecoveryNotFound();
    error RecoveryPending();
    error RecoveryNotReady();

    event Initialized(bytes32 x, bytes32 y, uint256 networkFee, uint256 protocolFee);
    event Executed(address indexed to, uint256 value, uint256 networkFee, uint256 protocolFee, uint64 nonce);
    event AuthorityUpdated(bytes32 x, bytes32 y, uint64 nonce);
    // ---- V4 events (7579 names kept where the standard defines them) ----
    event PermissionGranted(bytes32 indexed permissionId, bytes32 sessionX, bytes32 sessionY, uint8 kind);
    event PermissionRevoked(bytes32 indexed permissionId);
    event PermissionExecuted(bytes32 indexed permissionId, uint64 seq, address indexed target, uint256 value);
    event ModuleInstalled(uint256 moduleTypeId, address module);
    event ModuleUninstalled(uint256 moduleTypeId, address module);
    event GuardianUpdated(address indexed guardian, uint64 nonce);
    event RecoveryInitiated(bytes32 newX, bytes32 newY, uint64 executeAfter);
    event RecoveryCancelled();
    event RecoveryFinalized(bytes32 newX, bytes32 newY);
    event BatchExecuted(uint64 indexed nonce, uint256 ops, uint256 networkFee, uint256 protocolFee);
    event BatchOpExecuted(uint64 indexed nonce, uint256 indexed opIndex, address indexed target, uint256 value);
    event PermissionBatchExecuted(
        bytes32 indexed permissionId, uint64 seq, uint256 ops, uint256 networkFee, uint256 protocolFee
    );
    event PermissionBatchOpExecuted(
        bytes32 indexed permissionId, uint64 seq, uint256 indexed opIndex, address indexed target, uint256 value
    );

    /// @dev Scoped capability granted by the owner to a P-256 session key.
    /// A permission is NEVER a second wallet: every execution is checked against
    /// this exact record, single-call-only, with owner-initiated revocation.
    /// `spent` tracks value units (legacy financial grants only — always 0 for
    /// NONFINANCIAL; retained so stored records keep their layout).
    /// `feeLimit`/`feeSpent` (ANT-556 Security condition, Tobias-mandated):
    /// every v2 execution debits `networkFee + protocolFee` from the account,
    /// so lifetime session-attributable drain is capped by
    /// `feeSpent + networkFee + protocolFee ≤ feeLimit`, accounted pre-call.
    struct Permission {
        bytes32 sessionX;
        bytes32 sessionY;
        uint64 validAfter;
        uint64 validUntil;
        uint64 seq;
        uint8 kind;
        bool revoked;
        address target;
        bytes4 selector;
        address token;
        address to;
        uint256 perTxCap;
        uint256 totalLimit;
        uint256 spent;
        uint256 nftId;
        uint256 feeLimit;
        uint256 feeSpent;
        /// @dev ANT-868 B3: account `sessionGeneration` stamped at grant time;
        /// `updateAuthority` saturating-bumps the epoch, so rotation implicitly
        /// revokes every older permission. Appended last — pre-upgrade records
        /// read 0, matching a fresh account epoch.
        uint8 generation;
    }

    /// @dev Owner-signed grant arguments (calldata struct to stay under stack limit).
    /// v2 (ANT-556): adds owner-approved `feeLimit`; granted only under
    /// DOMAIN_PERM_V2 with `kind == KIND_NONFINANCIAL`.
    struct GrantArgs {
        bytes32 permissionId;
        bytes32 sessionX;
        bytes32 sessionY;
        uint8 kind;
        address target;
        bytes4 selector;
        address token;
        address to;
        uint256 perTxCap;
        uint256 totalLimit;
        uint256 feeLimit;
        uint256 nftId;
        uint64 validAfter;
        uint64 validUntil;
        bytes32 salt;
        uint64 deadline;
    }

    /// @dev Permission-execution arguments (single struct to stay under stack limit).
    /// Flat-tuple ABI compatible: `executeFromExecutorV2` decodes its
    /// `executionCalldata` directly into this struct.
    /// v3 (WP5): session-signed `maxTotalFee` (user-approved bound on
    /// `networkFee + protocolFee` for THIS execution) + `feeRecipient`.
    struct PermExecArgs {
        bytes32 permissionId;
        address target;
        uint256 value;
        bytes data;
        uint64 deadline;
        uint64 seq;
        uint16 feePolicyVersion;
        uint256 maxTotalFee;
        uint256 networkFee;
        address feeRecipient;
        bytes authenticatorData;
        bytes clientDataJSON;
        bytes32 r;
        bytes32 s;
    }

    /// ERC-7579 owner-execution arguments (decoded from `executionCalldata`).
    /// Carries the owner-signed `maxTotalFee`.
    struct Exec7579Args {
        address target;
        uint256 value;
        bytes data;
        uint64 deadline;
        uint16 feePolicyVersion;
        uint256 maxTotalFee;
        uint256 networkFee;
        address feeRecipient;
        bytes authenticatorData;
        bytes clientDataJSON;
        bytes32 r;
        bytes32 s;
    }

    /// @dev No constructor args so the implementation is redeployable at one
    /// address on every chain (keyless CREATE2 deploy) — the factory embeds it.
    /// @dev Reentrancy mutex. Set around every path that performs an untrusted
    /// external call (owner execute, permission execution, module callbacks).
    /// There is no legitimate reentry: all privileged paths need a fresh
    /// owner/session signature the callee does not have.
    modifier nonReentrant() {
        if (_locked) revert Reentrancy();
        _locked = true;
        _;
        _locked = false;
    }

    /// @notice One-time setup, called atomically by the factory's passkey-bound
    /// `deployAndInit`. Verifies the user's activation authorization (which binds
    /// salt, authority, policy, deadline, chainid, factory — no domain bytes,
    /// ANT-197) before writing any state. The account is pre-funded at its
    /// address (first-top-up, like SVM `activate`); the attested `networkFee`
    /// is split relayerFee → `payer` (the relayer EOA that floated the
    /// deploy; `msg.sender` here is the factory itself),
    /// protocolFee → factory vault. (Gas sanity is enforced by the factory
    /// frame, which observes the full activation cost.)

    /// @notice Fee-capped one-time setup, called atomically by the
    /// factory's passkey-bound `deployAndInitV4`. The activation authorization binds `maxTotalFee`
    /// under DOMAIN_V4, and the contract enforces `networkFee + protocolFee ≤
    /// maxTotalFee` (FeeExceedsMax) with the pure-percentage fee formula
    /// (ANT-747: floor leg removed) before any payout.
    /// @dev B1 binding (ANT-866): same `SaltNotBound` gate as `PeridotAccount`
    /// — `salt` MUST equal `keccak256(pidHash ‖ x ‖ y)`, checked pre-verify.
    /// @dev `nonReentrant` for uniformity (ANT-563 note): not exploitable
    /// without it (`msg.sender == _factory`, payouts only to factory-trusted
    /// targets, `initialized` set before calls), but every other external-call
    /// path carries the lock — so does this one.
    function initializeV4(
        bytes32 salt,
        bytes32 x,
        bytes32 y,
        bytes32 pidHash,
        uint16 feePolicyVersion,
        uint256 maxTotalFee,
        uint64 deadline,
        uint256 networkFee,
        address _factory,
        address feeRecipient,
        bytes calldata authenticatorData,
        bytes calldata clientDataJSON,
        bytes32 r,
        bytes32 s
    ) external nonReentrant {
        if (initialized) revert AlreadyInitialized();
        if (x == 0 && y == 0) revert ZeroAuthority();
        if (msg.sender != _factory) revert Unauthorized();
        if (block.timestamp > deadline) revert Expired();
        if (deadline - block.timestamp > MAX_TTL) revert Expired();
        if (salt != keccak256(abi.encodePacked(pidHash, x, y))) revert SaltNotBound();
        if (feeRecipient == address(0)) revert ZeroAuthority();
        uint256 bps = _policyProtocolBpsV4(feePolicyVersion);
        bytes32 expected = keccak256(
            abi.encodePacked(
                DOMAIN_V4,
                OP_ACTIVATE,
                salt,
                x,
                y,
                feePolicyVersion,
                maxTotalFee,
                deadline,
                block.chainid,
                _factory,
                feeRecipient
            )
        );
        _verifyWithKey(x, y, expected, authenticatorData, clientDataJSON, r, s);
        authorityX = x;
        authorityY = y;
        uint256 protocolFee = _protocolFee(networkFee, bps);
        uint256 totalFee_ = networkFee + protocolFee;
        if (totalFee_ > maxTotalFee) revert FeeExceedsMax();
        factory = _factory;
        initialized = true;
        if (address(this).balance < totalFee_) revert InsufficientFunds();
        if (networkFee > 0) {
            (bool ok, ) = feeRecipient.call{value: networkFee}("");
            if (!ok) revert CallFailed();
        }
        if (protocolFee > 0) {
            (bool ok, ) = _factory.call{value: protocolFee}("");
            if (!ok) revert CallFailed();
        }
        emit Initialized(x, y, networkFee, protocolFee);
    }

    receive() external payable {}

    /// @notice Execute a call authorized by the passkey (v2, ANT-556).
    /// @dev V4 authorization family (`DOMAIN_V4`): the owner
    /// signs `maxTotalFee` (user-approved bound on `networkFee + protocolFee`);
    /// the contract recomputes `protocolFee` with the pure-percentage formula
    /// (ANT-747: floor leg removed) and enforces `totalFee ≤ maxTotalFee`
    /// (FeeExceedsMax) before any value moves.
    function executeV4(
        address to,
        uint256 value,
        bytes calldata data,
        uint64 deadline,
        uint16 feePolicyVersion,
        uint256 maxTotalFee,
        uint256 networkFee,
        address feeRecipient,
        bytes calldata authenticatorData,
        bytes calldata clientDataJSON,
        bytes32 r,
        bytes32 s
    ) external nonReentrant {
        uint256 startGas = gasleft();
        if (!initialized) revert NotInitialized();
        if (to == address(this)) revert InvalidTarget();
        if (block.timestamp > deadline) revert Expired();
        if (deadline - block.timestamp > MAX_TTL) revert Expired();
        if (feeRecipient == address(0)) revert ZeroAuthority();
        bytes32 expected = keccak256(
            abi.encodePacked(
                DOMAIN_V4,
                OP_EXECUTE,
                block.chainid,
                address(this),
                nonce,
                to,
                value,
                keccak256(data),
                deadline,
                feePolicyVersion,
                maxTotalFee,
                feeRecipient
            )
        );
        _verify(expected, authenticatorData, clientDataJSON, r, s);
        uint256 protocolFee = _protocolFee(networkFee, _policyProtocolBpsV4(feePolicyVersion));
        uint256 totalFee_ = networkFee + protocolFee;
        if (totalFee_ > maxTotalFee) revert FeeExceedsMax();
        if (address(this).balance < value + totalFee_) revert InsufficientFunds();
        nonce++;
        (bool ok, ) = to.call{value: value}(data);
        if (!ok) revert CallFailed();
        if (networkFee > 0) {
            (ok, ) = feeRecipient.call{value: networkFee}("");
            if (!ok) revert CallFailed();
        }
        if (protocolFee > 0) {
            (ok, ) = factory.call{value: protocolFee}("");
            if (!ok) revert CallFailed();
        }
        _checkGasSanity(startGas, networkFee);
        emit Executed(to, value, networkFee, protocolFee, nonce - 1);
    }

    /// @notice Rotate the passkey authority. Requires a signature from the current key.
    /// Authorized under DOMAIN_V3 (same owner payload as the core/adapter
    /// builders and the legacy implementation); rotation bumps the session epoch.
    function updateAuthority(
        bytes32 newX,
        bytes32 newY,
        uint64 deadline,
        bytes calldata authenticatorData,
        bytes calldata clientDataJSON,
        bytes32 r,
        bytes32 s
    ) external {
        if (!initialized) revert NotInitialized();
        if (newX == 0 && newY == 0) revert ZeroAuthority();
        if (block.timestamp > deadline) revert Expired();
        if (deadline - block.timestamp > MAX_TTL) revert Expired();
        bytes32 expected = keccak256(
            abi.encodePacked(DOMAIN_V3, OP_ROTATE, block.chainid, address(this), nonce, newX, newY, deadline)
        );
        _verify(expected, authenticatorData, clientDataJSON, r, s);
        authorityX = newX;
        authorityY = newY;
        // ANT-868 B3 (WP3): rotation implicitly revokes every live permission —
        // permissions stamped with an older generation fail execution with
        // `SessionStaleGeneration` until re-granted. Saturating: at 255 further
        // rotations keep the epoch instead of wrapping to 0. Declared after
        // `_lastResult` (new state is appended, never reordered); fresh
        // accounts read 0, matching pre-upgrade records.
        if (sessionGeneration < 255) sessionGeneration++;
        // A stale recovery must never override a newly rotated owner.
        delete recoveryRequest;
        uint64 n = nonce++;
        emit AuthorityUpdated(newX, newY, n);
    }

    // ---- guardian time-lock recovery ----

    /// @notice Set or clear the guardian (owner-signed, DOMAIN_V3). Zero
    /// disables recovery. Changing the guardian clears any pending request.
    function setGuardian(
        address newGuardian,
        uint64 deadline,
        bytes calldata authenticatorData,
        bytes calldata clientDataJSON,
        bytes32 r,
        bytes32 s
    ) external {
        if (!initialized) revert NotInitialized();
        if (block.timestamp > deadline) revert Expired();
        if (deadline - block.timestamp > MAX_TTL) revert Expired();
        bytes32 expected = keccak256(
            abi.encodePacked(
                DOMAIN_V3, OP_SET_GUARDIAN, block.chainid, address(this), nonce, newGuardian, deadline
            )
        );
        _verify(expected, authenticatorData, clientDataJSON, r, s);
        guardian = newGuardian;
        delete recoveryRequest;
        uint64 n = nonce++;
        emit GuardianUpdated(newGuardian, n);
    }

    /// @notice Guardian initiates recovery to a new passkey. Only one request
    /// may be pending at a time (reject while pending).
    function initiateRecovery(bytes32 newX, bytes32 newY) external {
        if (!initialized) revert NotInitialized();
        if (msg.sender != guardian || guardian == address(0)) revert NotGuardian();
        if (newX == 0 && newY == 0) revert ZeroAuthority();
        if (recoveryRequest.executeAfter != 0) revert RecoveryPending();
        uint64 executeAfter = uint64(block.timestamp) + RECOVERY_DELAY;
        recoveryRequest = RecoveryRequest({newX: newX, newY: newY, executeAfter: executeAfter});
        emit RecoveryInitiated(newX, newY, executeAfter);
    }

    /// @notice Owner cancels a pending recovery (old key stays able to cancel).
    function cancelRecovery(
        uint64 deadline,
        bytes calldata authenticatorData,
        bytes calldata clientDataJSON,
        bytes32 r,
        bytes32 s
    ) external {
        if (!initialized) revert NotInitialized();
        if (block.timestamp > deadline) revert Expired();
        if (deadline - block.timestamp > MAX_TTL) revert Expired();
        if (recoveryRequest.executeAfter == 0) revert RecoveryNotFound();
        bytes32 expected = keccak256(
            abi.encodePacked(DOMAIN_V3, OP_CANCEL_RECOVERY, block.chainid, address(this), nonce, deadline)
        );
        _verify(expected, authenticatorData, clientDataJSON, r, s);
        delete recoveryRequest;
        nonce++;
        emit RecoveryCancelled();
    }

    /// @notice Finalize a matured recovery. Permissionless: the time-lock and
    /// guardian-initiated request are the authorization.
    function finalizeRecovery() external {
        if (!initialized) revert NotInitialized();
        RecoveryRequest memory req = recoveryRequest;
        if (req.executeAfter == 0) revert RecoveryNotFound();
        if (block.timestamp < req.executeAfter) revert RecoveryNotReady();
        if (req.newX == 0 && req.newY == 0) revert ZeroAuthority();
        authorityX = req.newX;
        authorityY = req.newY;
        if (sessionGeneration < 255) sessionGeneration++;
        uint64 n = nonce++;
        delete recoveryRequest;
        emit AuthorityUpdated(req.newX, req.newY, n);
        emit RecoveryFinalized(req.newX, req.newY);
    }

    /// @dev Policy gate for the fee-capped V4 entrypoints (ANT-556 + ANT-747):
    /// accepts v1 and v2 — both settle the pure 50% percentage leg, so
    /// pre-ANT-747 v2-signed intents keep settling at the identical price
    /// minus the removed floor leg. Unknown versions revert pre-verify.
    function _policyProtocolBpsV4(uint16 feePolicyVersion) internal pure returns (uint256 bps) {
        if (feePolicyVersion == FEE_POLICY_V1) bps = PROTOCOL_FEE_BPS_V1;
        else if (feePolicyVersion == FEE_POLICY_V2) bps = PROTOCOL_FEE_BPS_V2;
        else if (feePolicyVersion == FEE_POLICY_V3) bps = PROTOCOL_FEE_BPS_V3;
        else revert UnknownFeePolicy();
        if (bps > MAX_PROTOCOL_FEE_BPS) revert ExceedsMaxBps();
    }

    /// @dev protocolFee = floor(networkFee × bps / 10_000). Floor favors the user;
    /// relayerFee is exactly networkFee, so the split never loses dust.
    /// Single money path for every policy version (ANT-747: no floors).
    function _protocolFee(uint256 networkFee, uint256 bps) internal pure returns (uint256) {
        return (networkFee * bps) / 10000;
    }

    /// @dev Sanity-bound the attested networkFee against the FULL execution
    /// frame: `startGas` is captured on entry and the check runs AFTER the
    /// target call + fee payouts, so `measured` covers verification, the
    /// untrusted call, and both payouts. A bound, not pricing: covers
    /// verification/payout overhead plus testnet L2 data fees with headroom.
    /// Prevents wild over-attestation; exact attestation-vs-actual matching
    /// is verified by receipt reconciliation (backend/indexer), which also
    /// carries L1-fee oracles. A pre-call check only measures the verify
    /// prefix and rejects honest estimate-based attestation (ANT-206).
    /// @dev Revert is atomic: a bound violation rolls back the target call
    /// and both payouts (same pattern as `PeridotFactory.deployAndInit`,
    /// which checks after its sub-call). The check is view-only and runs
    /// under the caller's `nonReentrant` lock; moving it post-call changes
    /// no state ordering (effects still precede the untrusted call).
    function _checkGasSanity(uint256 startGas, uint256 networkFee) internal view {
        uint256 measured = (startGas - gasleft()) * tx.gasprice * GAS_SANITY_NUMERATOR;
        if (networkFee > measured) revert GasAnomaly();
    }

    /// @dev Mirrors `auth.rs::verify_secp256r1_v2`: signer == stored authority,
    /// message binds `sha256(clientDataJSON)`, challenge == recomputed payload.
    /// Plus user-verification flag hardening (the RP-ID pin was removed, ANT-197).
    function _verify(
        bytes32 expectedPayload,
        bytes memory authenticatorData,
        bytes memory clientDataJSON,
        bytes32 r,
        bytes32 s
    ) internal view {
        _verifyWithKey(authorityX, authorityY, expectedPayload, authenticatorData, clientDataJSON, r, s);
    }

    /// @dev Full WebAuthn/P-256 verification against an explicit key: UV flag,
    /// message binding, challenge equality, and P-256 signature. Used by
    /// `initialize` (candidate key, nothing stored yet — verify-before-write)
    /// and by every other path with the stored authority via `_verify`.
    /// The RP-ID prefix bytes of `authenticatorData` are intentionally NOT
    /// compared (ANT-197 domain-free). Used for session keys (PERM domain
    /// payloads) and ERC-1271. The caller is responsible for domain separation:
    /// passing the owner key with a PERM payload (or vice versa) can never
    /// verify because the challenge binds the domain.
    function _verifyWithKey(
        bytes32 x,
        bytes32 y,
        bytes32 expectedPayload,
        bytes memory authenticatorData,
        bytes memory clientDataJSON,
        bytes32 r,
        bytes32 s
    ) internal view {
        // 1. User verification (flag bit 0x04 on the 33rd authenticator byte).
        if (authenticatorData.length < 37) revert Unauthorized();
        if (uint8(authenticatorData[32]) & 0x04 == 0) revert Unauthorized();
        // 2. Signed message binds the exact attested bytes.
        bytes32 h = sha256(bytes.concat(authenticatorData, sha256(clientDataJSON)));
        // 3. Challenge inside clientDataJSON must equal the payload (no substitution).
        if (_extractChallenge(clientDataJSON) != expectedPayload) revert InvalidChallenge();
        // 4. P-256 signature over the given key (low-S enforced inside OZ P256).
        if (!P256.verify(h, r, s, x, y)) revert Unauthorized();
    }

    /// @dev Extract `"challenge":"<base64url>"` and decode it to 32 bytes.
    function _extractChallenge(bytes memory json) internal pure returns (bytes32) {
        bytes memory marker = bytes('"challenge":"');
        uint256 start = _find(json, marker);
        if (start == type(uint256).max) revert InvalidChallenge();
        start += marker.length;
        uint256 end = start;
        while (end < json.length && json[end] != '"') end++;
        if (end == json.length) revert InvalidChallenge();
        bytes memory raw = new bytes(end - start);
        for (uint256 i = 0; i < raw.length; i++) raw[i] = json[start + i];
        bytes memory decoded = Base64Url.decode(raw);
        if (decoded.length != 32) revert InvalidChallenge();
        bytes32 out;
        assembly ("memory-safe") {
            out := mload(add(decoded, 32))
        }
        return out;
    }

    /// @dev Naive subslice search (clientDataJSON is small, runs once per tx).
    function _find(bytes memory haystack, bytes memory needle) internal pure returns (uint256) {
        if (needle.length == 0 || needle.length > haystack.length) return type(uint256).max;
        for (uint256 i = 0; i + needle.length <= haystack.length; i++) {
            bool match_ = true;
            for (uint256 j = 0; j < needle.length; j++) {
                if (haystack[i + j] != needle[j]) {
                    match_ = false;
                    break;
                }
            }
            if (match_) return i;
        }
        return type(uint256).max;
    }

    // ============ V4 permission layer + ERC-7579 (see WHITEPAPER.md §10) ============
    // The account stays the permanent asset-owning account. Permissions are scoped
    // capabilities enforced HERE (single audit point), never a second wallet.
    // There is intentionally NO delegatecall anywhere in this file: untrusted code
    // always runs via `call` in its own storage context, and
    // `supportsExecutionMode` rejects delegatecall/batch modes permanently.

    /// @dev Financial/approval selectors a NONFINANCIAL permission may never invoke
    /// directly. Second layer only: the exact target+selector match (grant-time) is
    /// the first. Token standards evolve — review this list per addition.
    function _deniedSelector(bytes4 sel) internal pure returns (bool) {
        if (sel == 0xa9059cbb) return true; // transfer(address,uint256)
        if (sel == 0x23b872dd) return true; // transferFrom(address,address,uint256)
        if (sel == 0x095ea7b3) return true; // approve(address,uint256)
        if (sel == 0x39509351) return true; // increaseAllowance(address,uint256)
        if (sel == 0xa457c2d7) return true; // decreaseAllowance(address,uint256)
        if (sel == 0xd505accf) return true; // permit(...)
        if (sel == 0x42842e0e) return true; // safeTransferFrom(address,address,uint256)
        if (sel == 0xb88d4fde) return true; // safeTransferFrom(address,address,uint256,bytes)
        if (sel == 0xf242432a) return true; // safeTransferFrom(address,address,uint256,uint256,bytes)
        if (sel == 0x2eb2c2d6) return true; // safeBatchTransferFrom(...)
        if (sel == 0xa22cb465) return true; // setApprovalForAll(address,bool)
        if (sel == 0x87517c45) return true; // Permit2 approve(...)
        if (sel == 0x2a2e0c7a) return true; // Permit2 permit(...)
        return false;
    }

    /// @dev Canonical permission id. Binds chain + account + session + full scope +
    /// expiry + owner-chosen salt (uniqueness across re-grants of one scope).
    function _permissionId(
        bytes32 sessionX,
        bytes32 sessionY,
        uint8 kind,
        address target,
        bytes4 selector,
        address token,
        address to,
        uint256 nftId,
        uint64 validUntil,
        bytes32 salt
    ) internal view returns (bytes32) {
        return keccak256(
            abi.encodePacked(
                DOMAIN_PERM,
                block.chainid,
                address(this),
                sessionX,
                sessionY,
                kind,
                target,
                selector,
                token,
                to,
                nftId,
                validUntil,
                salt
            )
        );
    }

    /// @notice Grant a scoped permission to a P-256 session key. Owner-only.
    /// Consumes the owner nonce (ordered with execute/rotate). Revocation is a
    /// separate owner-signed state flip — never needs session cooperation.
    /// @dev v2 (ANT-556 Option A): grants are NONFINANCIAL-only and issued
    /// under DOMAIN_PERM_V2. `feeLimit` is owner-approved in the signed payload
    /// and caps lifetime session-attributable fees (Security condition).
    function grantPermission(
        GrantArgs calldata g,
        bytes calldata authenticatorData,
        bytes calldata clientDataJSON,
        bytes32 r,
        bytes32 s
    ) external {
        if (!initialized) revert NotInitialized();
        if (g.sessionX == 0 && g.sessionY == 0) revert ZeroAuthority();
        // Option A: financial kinds 2–5 are gone; only NONFINANCIAL grants.
        if (g.kind != KIND_NONFINANCIAL) revert ScopeMismatch();
        if (block.timestamp > g.deadline) revert Expired();
        if (g.deadline - block.timestamp > MAX_TTL) revert Expired();
        if (g.validUntil <= block.timestamp) revert PermissionExpired();
        if (g.validUntil <= g.validAfter) revert ScopeMismatch();
        if (g.validUntil - block.timestamp > MAX_PERMISSION_TTL) revert PermissionTTLExceeded();
        bytes32 pid = _permissionId(
            g.sessionX, g.sessionY, g.kind, g.target, g.selector, g.token, g.to, g.nftId, g.validUntil, g.salt
        );
        if (pid != g.permissionId) revert BadPermissionId();
        if (_permissions[pid].sessionX != 0 || _permissions[pid].sessionY != 0) revert AlreadyInstalled();
        // NONFINANCIAL scope hygiene (enforced again at execution).
        if (g.target == address(0) || g.target == address(this) || g.target == factory) revert InvalidTarget();
        if (g.selector == bytes4(0) || _deniedSelector(g.selector)) revert DeniedSelector();
        if (g.token != address(0) || g.to != address(0)) revert ScopeMismatch();
        if (g.perTxCap != 0 || g.totalLimit != 0 || g.nftId != 0) revert ScopeMismatch();
        bytes32 expected = keccak256(
            abi.encodePacked(
                DOMAIN_PERM_V2,
                OP_GRANT,
                block.chainid,
                address(this),
                pid,
                g.sessionX,
                g.sessionY,
                g.kind,
                g.target,
                g.selector,
                g.token,
                g.to,
                g.perTxCap,
                g.totalLimit,
                g.feeLimit,
                g.nftId,
                g.validAfter,
                g.validUntil,
                nonce,
                g.deadline
            )
        );
        _verify(expected, authenticatorData, clientDataJSON, r, s);
        _permissions[pid] = Permission({
            sessionX: g.sessionX,
            sessionY: g.sessionY,
            validAfter: g.validAfter,
            validUntil: g.validUntil,
            seq: 0,
            kind: g.kind,
            revoked: false,
            target: g.target,
            selector: g.selector,
            token: g.token,
            to: g.to,
            perTxCap: g.perTxCap,
            totalLimit: g.totalLimit,
            spent: 0,
            nftId: g.nftId,
            feeLimit: g.feeLimit,
            feeSpent: 0,
            generation: sessionGeneration
        });
        nonce++;
        emit PermissionGranted(pid, g.sessionX, g.sessionY, g.kind);
    }

    /// @notice Revoke a permission. Owner-only, immediate, state-based.
    function revokePermission(
        bytes32 permissionId,
        uint64 deadline,
        bytes calldata authenticatorData,
        bytes calldata clientDataJSON,
        bytes32 r,
        bytes32 s
    ) external {
        if (!initialized) revert NotInitialized();
        if (block.timestamp > deadline) revert Expired();
        if (deadline - block.timestamp > MAX_TTL) revert Expired();
        Permission storage p = _permissions[permissionId];
        if (p.sessionX == 0 && p.sessionY == 0) revert PermissionNotFound();
        if (p.revoked) revert AlreadyRevoked();
        bytes32 expected = keccak256(
            abi.encodePacked(DOMAIN_PERM, OP_REVOKE, block.chainid, address(this), permissionId, nonce, deadline)
        );
        _verify(expected, authenticatorData, clientDataJSON, r, s);
        p.revoked = true;
        nonce++;
        emit PermissionRevoked(permissionId);
    }

    /// @notice Execute one scoped call authorized by a session key (v3, WP5).
    /// The session signs `maxTotalFee` (user-approved bound on
    /// `networkFee + protocolFee` for THIS execution) and `feeRecipient` under
    /// DOMAIN_PERM_V3; lifetime fees are additionally capped by the grant's
    /// `feeLimit`. The frozen v1 overload was dropped in this V4-only
    /// implementation.
    function executeWithPermission(
        bytes32 permissionId,
        address target,
        uint256 value,
        bytes calldata data,
        uint64 deadline,
        uint64 seq,
        uint16 feePolicyVersion,
        uint256 maxTotalFee,
        uint256 networkFee,
        address feeRecipient,
        bytes calldata authenticatorData,
        bytes calldata clientDataJSON,
        bytes32 r,
        bytes32 s
    ) external nonReentrant {
        _executePermission(
            PermExecArgs({
                permissionId: permissionId,
                target: target,
                value: value,
                data: data,
                deadline: deadline,
                seq: seq,
                feePolicyVersion: feePolicyVersion,
                maxTotalFee: maxTotalFee,
                networkFee: networkFee,
                feeRecipient: feeRecipient,
                authenticatorData: authenticatorData,
                clientDataJSON: clientDataJSON,
                r: r,
                s: s
            })
        );
    }

    /// @dev Most recent permission/executor call returndata (for `executeFromExecutorV2`).
    bytes private _lastResult;

    /// @dev Session-generation epoch (ANT-868 B3, WP3): every `updateAuthority`
    /// saturates it upward by one and `grantPermission` stamps the current
    /// value into each new permission record; permission execution requires
    /// record generation == account generation, so rotation implicitly revokes
    /// all live permissions. Declared after `_lastResult` (new state appended,
    /// never reordered). Fresh accounts read 0 — matching pre-upgrade records,
    /// which execute normally until the first post-upgrade rotation.
    uint8 public sessionGeneration;

    /// @dev Guardian recovery state (appended after existing storage, never
    /// reordered). `guardian` is owner-set and may be zero (disabled);
    /// `recoveryRequest` is created by the guardian and finalized after
    /// `RECOVERY_DELAY` (executeAfter == 0 means no pending request).
    address public guardian;
    struct RecoveryRequest {
        bytes32 newX;
        bytes32 newY;
        uint64 executeAfter;
    }
    RecoveryRequest public recoveryRequest;

    /// @dev First 4 bytes of `data` as a selector (reverts on short input via length checks at call sites).
    function _sel(bytes memory data) internal pure returns (bytes4 sel) {
        assembly ("memory-safe") {
            sel := mload(add(data, 32))
        }
    }

    /// @dev Scope enforcement + fee accounting (effects, before the call).
    /// ANT-556 Option A: NONFINANCIAL-only. Any record whose kind is not
    /// NONFINANCIAL reverts `ScopeMismatch`.
    function _enforceScope(Permission storage p, address target, uint256 value, bytes memory data) internal {
        if (p.kind != KIND_NONFINANCIAL) revert ScopeMismatch();
        if (value != 0) revert ScopeMismatch();
        if (target != p.target) revert ScopeMismatch();
        if (data.length < 4 || _sel(data) != p.selector) revert ScopeMismatch();
        if (_deniedSelector(p.selector)) revert DeniedSelector();
    }

    // ---- ERC-7579 module management + execution ----

    /// @notice ERC-7579 account id.
    function accountId() external pure returns (string memory) {
        return "peridot.pid-account-batch.v4";
    }

    /// @notice ERC-7579 `supportsModule`: validators + executors only.
    /// Fallback/handler and hook modules are permanently unsupported (no
    /// delegatecall surface, no pre/post-call injection into auth paths).
    function supportsModule(uint256 moduleTypeId) external pure returns (bool) {
        return moduleTypeId == MODULE_TYPE_VALIDATOR || moduleTypeId == MODULE_TYPE_EXECUTOR;
    }

    /// @notice ERC-7579 `supportsExecutionMode`: single `call` + batch.
    /// Delegatecall modes are permanently unsupported.
    function supportsExecutionMode(bytes32 mode) external pure returns (bool) {
        return mode == MODE_SINGLE_DEFAULT || mode == MODE_BATCH;
    }

    /// @notice ERC-7579 `isModuleInstalled`.
    function isModuleInstalled(uint256 moduleTypeId, address module, bytes calldata) external view returns (bool) {
        return _modules[moduleTypeId][module];
    }

    /// @notice Read a permission record (for wallets/relayers/revocation UX).
    function getPermission(bytes32 permissionId) external view returns (Permission memory) {
        return _permissions[permissionId];
    }

    /// @notice Install a validator/executor module. Owner-only.
    /// Effects first, `onInstall` callback last (a failing init reverts the install).
    function installModule(
        uint256 moduleTypeId,
        address module,
        bytes calldata initData,
        uint64 deadline,
        bytes calldata authenticatorData,
        bytes calldata clientDataJSON,
        bytes32 r,
        bytes32 s
    ) external nonReentrant {
        if (!initialized) revert NotInitialized();
        if (moduleTypeId != MODULE_TYPE_VALIDATOR && moduleTypeId != MODULE_TYPE_EXECUTOR) {
            revert UnsupportedModuleType();
        }
        if (module == address(0) || module == address(this)) revert InvalidTarget();
        if (_modules[moduleTypeId][module]) revert AlreadyInstalled();
        if (block.timestamp > deadline) revert Expired();
        if (deadline - block.timestamp > MAX_TTL) revert Expired();
        bytes32 expected = keccak256(
            abi.encodePacked(
                DOMAIN_PERM, OP_INSTALL, block.chainid, address(this), moduleTypeId, module, keccak256(initData),
                nonce, deadline
            )
        );
        _verify(expected, authenticatorData, clientDataJSON, r, s);
        _modules[moduleTypeId][module] = true;
        nonce++;
        emit ModuleInstalled(moduleTypeId, module);
        (bool ok, ) = module.call(abi.encodeWithSignature("onInstall(bytes)", initData));
        if (!ok) revert CallFailed();
    }

    /// @notice Uninstall a module. Owner-only. Effects first, `onUninstall` last.
    function uninstallModule(
        uint256 moduleTypeId,
        address module,
        bytes calldata deInitData,
        uint64 deadline,
        bytes calldata authenticatorData,
        bytes calldata clientDataJSON,
        bytes32 r,
        bytes32 s
    ) external nonReentrant {
        if (!initialized) revert NotInitialized();
        if (!_modules[moduleTypeId][module]) revert NotModule();
        if (block.timestamp > deadline) revert Expired();
        if (deadline - block.timestamp > MAX_TTL) revert Expired();
        bytes32 expected = keccak256(
            abi.encodePacked(
                DOMAIN_PERM, OP_UNINSTALL, block.chainid, address(this), moduleTypeId, module,
                keccak256(deInitData), nonce, deadline
            )
        );
        _verify(expected, authenticatorData, clientDataJSON, r, s);
        _modules[moduleTypeId][module] = false;
        nonce++;
        emit ModuleUninstalled(moduleTypeId, module);
        (bool ok, ) = module.call(abi.encodeWithSignature("onUninstall(bytes)", deInitData));
        if (!ok) revert CallFailed();
    }

    /// @notice ERC-7579 owner execution (v2, ANT-556).
    /// `abi.encode(target, value, data, deadline, feePolicyVersion, maxTotalFee,
    /// networkFee, feeRecipient, authenticatorData, clientDataJSON, r, s)`. The
    /// owner signs `maxTotalFee` and `feeRecipient` (bound after `maxTotalFee`);
    /// the contract enforces `networkFee + protocolFee ≤
    /// maxTotalFee` (FeeExceedsMax) with the pure-percentage fee formula
    /// (ANT-747: floor leg removed) and pays `networkFee` only to the signed recipient. Single-call only.
    function executeV4(bytes32 mode, bytes calldata executionCalldata) external payable nonReentrant {
        if (mode == MODE_BATCH) {
            _executeBatchV4(executionCalldata);
            return;
        }
        if (mode != MODE_SINGLE_DEFAULT) revert UnsupportedExecutionMode();
        Exec7579Args memory a;
        {
            (
                address target,
                uint256 value,
                bytes memory data,
                uint64 deadline,
                uint16 feePolicyVersion,
                uint256 maxTotalFee,
                uint256 networkFee,
                address feeRecipient,
                bytes memory authenticatorData,
                bytes memory clientDataJSON,
                bytes32 r,
                bytes32 s
            ) = abi.decode(
                executionCalldata,
                (address, uint256, bytes, uint64, uint16, uint256, uint256, address, bytes, bytes, bytes32, bytes32)
            );
            a = Exec7579Args(
                target, value, data, deadline, feePolicyVersion, maxTotalFee, networkFee, feeRecipient,
                authenticatorData, clientDataJSON, r, s
            );
        }
        uint256 startGas = gasleft();
        if (!initialized) revert NotInitialized();
        if (a.target == address(this)) revert InvalidTarget();
        if (block.timestamp > a.deadline) revert Expired();
        if (a.deadline - block.timestamp > MAX_TTL) revert Expired();
        if (a.feeRecipient == address(0)) revert ZeroAuthority();
        uint256 bps = _policyProtocolBpsV4(a.feePolicyVersion);
        bytes32 expected = keccak256(
            abi.encodePacked(
                DOMAIN_PERM_V2, OP_EXEC7579, block.chainid, address(this), nonce, a.target, a.value,
                keccak256(a.data), a.deadline, a.feePolicyVersion, a.maxTotalFee, a.feeRecipient
            )
        );
        _verify(expected, a.authenticatorData, a.clientDataJSON, a.r, a.s);
        uint256 protocolFee = _protocolFee(a.networkFee, bps);
        uint256 totalFee_ = a.networkFee + protocolFee;
        if (totalFee_ > a.maxTotalFee) revert FeeExceedsMax();
        if (address(this).balance < a.value + totalFee_) revert InsufficientFunds();
        nonce++;
        (bool ok, ) = a.target.call{value: a.value}(a.data);
        if (!ok) revert CallFailed();
        if (a.networkFee > 0) {
            (ok, ) = a.feeRecipient.call{value: a.networkFee}("");
            if (!ok) revert CallFailed();
        }
        if (protocolFee > 0) {
            (ok, ) = factory.call{value: protocolFee}("");
            if (!ok) revert CallFailed();
        }
        _checkGasSanity(startGas, a.networkFee);
        emit Executed(a.target, a.value, a.networkFee, protocolFee, nonce - 1);
    }

    /// @notice ERC-7579 executor path (v2, ANT-556). ONLY installed executor modules.
    /// `executionCalldata` = `abi.encode(permissionId, target, value, data,
    /// deadline, seq, feePolicyVersion, maxTotalFee, networkFee, feeRecipient,
    /// authenticatorData, clientDataJSON, r, s)`.
    function executeFromExecutorV2(bytes32 mode, bytes calldata executionCalldata)
        external
        payable
        nonReentrant
        returns (bytes[] memory returnData)
    {
        if (!_modules[MODULE_TYPE_EXECUTOR][msg.sender]) revert NotModule();
        if (mode == MODE_BATCH) {
            return _executeBatchPermission(executionCalldata);
        }
        if (mode != MODE_SINGLE_DEFAULT) revert UnsupportedExecutionMode();
        PermExecArgs memory a;
        {
            (
                bytes32 permissionId,
                address target,
                uint256 value,
                bytes memory data,
                uint64 deadline,
                uint64 seq,
                uint16 feePolicyVersion,
                uint256 maxTotalFee,
                uint256 networkFee,
                address feeRecipient,
                bytes memory authenticatorData,
                bytes memory clientDataJSON,
                bytes32 r,
                bytes32 s
            ) = abi.decode(
                executionCalldata,
                (
                    bytes32, address, uint256, bytes, uint64, uint64, uint16, uint256, uint256, address, bytes, bytes,
                    bytes32, bytes32
                )
            );
            a = PermExecArgs(
                permissionId, target, value, data, deadline, seq, feePolicyVersion, maxTotalFee, networkFee,
                feeRecipient, authenticatorData, clientDataJSON, r, s
            );
        }
        _executePermission(a);
        returnData = new bytes[](1);
        returnData[0] = _lastResult;
    }

    // ---- ERC-7579 MODE_BATCH core (owner + session) ----

    /// @dev Owner batch-execution core (V4 authorization family).
    /// ONE signature authorizes the whole batch:
    /// `DOMAIN_PERM_V2 ‖ OP_EXEC7579 ‖ MODE_BATCH ‖ chainid ‖ account ‖ nonce ‖
    /// opsHash ‖ deadline ‖ feePolicyVersion ‖ maxTotalFee`, where
    /// `opsHash = keccak256(abi.encode(targets, values, datas))`, plus the
    /// signed `feeRecipient` appended after `maxTotalFee`.
    /// Single mode can never verify as batch (and vice versa): the mode bytes
    /// are part of the signed payload (domain separation).
    /// Order: checks → effects (nonce) → untrusted calls (all-or-nothing loop)
    /// → single fee payout pair. Runs under the entrypoint `nonReentrant` lock;
    /// no privileged state is reachable from a callee without a fresh signature.
    function _executeBatchV4(bytes calldata executionCalldata) internal {
        uint256 startGas = gasleft();
        if (!initialized) revert NotInitialized();
        (
            address[] memory targets,
            uint256[] memory values,
            bytes[] memory datas,
            uint64 deadline,
            uint16 feePolicyVersion,
            uint256 maxTotalFee,
            uint256 networkFee,
            address feeRecipient,
            bytes memory authenticatorData,
            bytes memory clientDataJSON,
            bytes32 r,
            bytes32 s
        ) = abi.decode(
            executionCalldata,
            (address[], uint256[], bytes[], uint64, uint16, uint256, uint256, address, bytes, bytes, bytes32, bytes32)
        );
        uint256 n = targets.length;
        if (n == 0) revert EmptyBatch();
        if (n > MAX_BATCH_OPS) revert BatchTooLarge();
        if (values.length != n || datas.length != n) revert ScopeMismatch();
        if (block.timestamp > deadline) revert Expired();
        if (deadline - block.timestamp > MAX_TTL) revert Expired();
        if (feeRecipient == address(0)) revert ZeroAuthority();
        uint256 bps = _policyProtocolBpsV4(feePolicyVersion);
        bytes32 opsHash = keccak256(abi.encode(targets, values, datas));
        bytes32 expected = keccak256(
            abi.encodePacked(
                DOMAIN_PERM_V2, OP_EXEC7579, MODE_BATCH, block.chainid, address(this), nonce, opsHash, deadline,
                feePolicyVersion, maxTotalFee, feeRecipient
            )
        );
        _verify(expected, authenticatorData, clientDataJSON, r, s);
        uint256 totalValue;
        uint256 totalCalldata;
        for (uint256 i = 0; i < n;) {
            if (targets[i] == address(this)) revert InvalidTarget();
            totalValue += values[i];
            totalCalldata += datas[i].length;
            unchecked {
                ++i;
            }
        }
        if (totalCalldata > MAX_BATCH_CALLDATA) revert BatchTooLarge();
        uint256 protocolFee = _protocolFee(networkFee, bps);
        uint256 totalFee_ = networkFee + protocolFee;
        if (totalFee_ > maxTotalFee) revert FeeExceedsMax();
        if (address(this).balance < totalValue + totalFee_) revert InsufficientFunds();
        uint64 batchNonce = nonce++;
        for (uint256 i = 0; i < n;) {
            (bool ok,) = targets[i].call{value: values[i]}(datas[i]);
            if (!ok) revert CallFailed();
            unchecked {
                ++i;
            }
        }
        if (networkFee > 0) {
            (bool ok,) = feeRecipient.call{value: networkFee}("");
            if (!ok) revert CallFailed();
        }
        if (protocolFee > 0) {
            (bool ok,) = factory.call{value: protocolFee}("");
            if (!ok) revert CallFailed();
        }
        _checkGasSanity(startGas, networkFee);
        emit BatchExecuted(batchNonce, n, networkFee, protocolFee);
        for (uint256 i = 0; i < n;) {
            emit BatchOpExecuted(batchNonce, i, targets[i], values[i]);
            unchecked {
                ++i;
            }
        }
    }

    /// @dev Permission-execution core (direct + ERC-7579 executor paths).
    /// V3-only (WP5): the session signs `maxTotalFee` + `feeRecipient` under
    /// DOMAIN_PERM_V3; lifetime fees are capped by the grant's `feeLimit`.
    /// Order: checks → effects (seq/feeSpent) → untrusted call → fee payouts.
    function _executePermission(PermExecArgs memory a) internal {
        uint256 startGas = gasleft();
        if (!initialized) revert NotInitialized();
        if (a.target == address(this) || a.target == factory) revert InvalidTarget();
        if (a.data.length > MAX_PERM_DATA) revert ScopeMismatch();
        if (block.timestamp > a.deadline) revert Expired();
        if (a.deadline - block.timestamp > MAX_TTL) revert Expired();
        if (a.feeRecipient == address(0)) revert ZeroAuthority();
        // Version gate before signature verification: unknown policies revert
        // identically for every caller and reveal nothing about the key.
        // ANT-747: v1 and v2 share the pure-percentage formula (no floors).
        uint256 bps = _policyProtocolBpsV4(a.feePolicyVersion);
        Permission storage p = _permissions[a.permissionId];
        if (p.sessionX == 0 && p.sessionY == 0) revert PermissionNotFound();
        if (p.revoked) revert AlreadyRevoked();
        // ANT-868 B3 (WP3): a permission that predates the latest rotation is
        // dead — reported before expiry/seq details (mirrors PeridotAccount).
        // Fail-closed; pre-upgrade records read generation 0 (fresh epoch).
        if (p.generation != sessionGeneration) revert SessionStaleGeneration();
        if (block.timestamp < p.validAfter || block.timestamp > p.validUntil) revert PermissionExpired();
        if (a.seq != p.seq) revert BadSeq();
        bytes32 expected = keccak256(
            abi.encodePacked(
                DOMAIN_PERM_V3,
                OP_PERM_EXEC,
                block.chainid,
                address(this),
                a.permissionId,
                a.seq,
                a.target,
                a.value,
                keccak256(a.data),
                a.deadline,
                a.feePolicyVersion,
                a.maxTotalFee,
                a.feeRecipient
            )
        );
        _verifyWithKey(p.sessionX, p.sessionY, expected, a.authenticatorData, a.clientDataJSON, a.r, a.s);
        _enforceScope(p, a.target, a.value, a.data);
        p.seq = a.seq + 1;
        uint256 protocolFee = _protocolFee(a.networkFee, bps);
        uint256 totalFee_ = a.networkFee + protocolFee;
        // User-approved per-execution bound: revert before any value moves.
        if (totalFee_ > a.maxTotalFee) revert FeeExceedsMax();
        // Lifetime session-attributable fee cap (Security condition): a
        // compromised session key cannot grief fees past the grant.
        if (p.feeSpent + totalFee_ > p.feeLimit) revert LimitExceeded();
        p.feeSpent += totalFee_;
        if (address(this).balance < a.value + totalFee_) revert InsufficientFunds();
        (bool ok, bytes memory result) = a.target.call{value: a.value}(a.data);
        if (!ok) revert CallFailed();
        if (a.networkFee > 0) {
            (ok,) = a.feeRecipient.call{value: a.networkFee}("");
            if (!ok) revert CallFailed();
        }
        if (protocolFee > 0) {
            (ok,) = factory.call{value: protocolFee}("");
            if (!ok) revert CallFailed();
        }
        // Full-frame sanity bound (ANT-206): see `executeV4` — pre-call checks
        // reject honest estimate-based attestation on fast precompiles.
        _checkGasSanity(startGas, a.networkFee);
        emit PermissionExecuted(a.permissionId, a.seq, a.target, a.value);
        _lastResult = result;
    }

    /// @dev Session batch-execution core (V3-only, same-record batches).
    /// ONE session signature authorizes the whole batch:
    /// `DOMAIN_PERM_V3 ‖ OP_PERM_EXEC ‖ MODE_BATCH ‖ chainid ‖ account ‖
    /// permissionId ‖ seq ‖ opsHash ‖ deadline ‖ feePolicyVersion ‖ maxTotalFee ‖
    /// feeRecipient`.
    /// One `seq` is consumed and `feeSpent` is debited ONCE for the batch; a
    /// single fee computation + payout pair is amortized over all ops.
    /// Every op is checked against the SAME permission record (same-target +
    /// selector v1 rule; cross-grant batches are out). A scope pre-pass runs
    /// BEFORE any call, so authz failures revert with zero partial state
    /// (execution failures revert atomically the same way). Returns per-op
    /// returndata for the 7579 executor path.
    function _executeBatchPermission(bytes calldata executionCalldata)
        internal
        returns (bytes[] memory returnData)
    {
        uint256 startGas = gasleft();
        if (!initialized) revert NotInitialized();
        (
            bytes32 permissionId,
            address[] memory targets,
            uint256[] memory values,
            bytes[] memory datas,
            uint64 deadline,
            uint64 seq,
            uint16 feePolicyVersion,
            uint256 maxTotalFee,
            uint256 networkFee,
            address feeRecipient,
            bytes memory authenticatorData,
            bytes memory clientDataJSON,
            bytes32 r,
            bytes32 s
        ) = abi.decode(
            executionCalldata,
            (
                bytes32, address[], uint256[], bytes[], uint64, uint64, uint16, uint256, uint256, address, bytes, bytes,
                bytes32, bytes32
            )
        );
        uint256 n = targets.length;
        if (n == 0) revert EmptyBatch();
        if (n > MAX_BATCH_OPS) revert BatchTooLarge();
        if (values.length != n || datas.length != n) revert ScopeMismatch();
        if (block.timestamp > deadline) revert Expired();
        if (deadline - block.timestamp > MAX_TTL) revert Expired();
        if (feeRecipient == address(0)) revert ZeroAuthority();
        uint256 bps = _policyProtocolBpsV4(feePolicyVersion);
        Permission storage p = _permissions[permissionId];
        if (p.sessionX == 0 && p.sessionY == 0) revert PermissionNotFound();
        if (p.revoked) revert AlreadyRevoked();
        // ANT-868 B3 (WP3): same stale-generation gate as single execution,
        // before expiry/seq (mirrors PeridotAccount).
        if (p.generation != sessionGeneration) revert SessionStaleGeneration();
        if (block.timestamp < p.validAfter || block.timestamp > p.validUntil) revert PermissionExpired();
        if (seq != p.seq) revert BadSeq();
        bytes32 opsHash = keccak256(abi.encode(targets, values, datas));
        bytes32 expected = keccak256(
            abi.encodePacked(
                DOMAIN_PERM_V3, OP_PERM_EXEC, MODE_BATCH, block.chainid, address(this), permissionId, seq, opsHash,
                deadline, feePolicyVersion, maxTotalFee, feeRecipient
            )
        );
        _verifyWithKey(p.sessionX, p.sessionY, expected, authenticatorData, clientDataJSON, r, s);
        uint256 totalCalldata;
        for (uint256 i = 0; i < n;) {
            if (targets[i] == address(this) || targets[i] == factory) revert InvalidTarget();
            if (datas[i].length > MAX_PERM_DATA) revert ScopeMismatch();
            _enforceScope(p, targets[i], values[i], datas[i]);
            totalCalldata += datas[i].length;
            unchecked {
                ++i;
            }
        }
        if (totalCalldata > MAX_BATCH_CALLDATA) revert BatchTooLarge();
        p.seq = seq + 1;
        uint256 protocolFee = _protocolFee(networkFee, bps);
        uint256 totalFee_ = networkFee + protocolFee;
        if (totalFee_ > maxTotalFee) revert FeeExceedsMax();
        if (p.feeSpent + totalFee_ > p.feeLimit) revert LimitExceeded();
        p.feeSpent += totalFee_;
        if (address(this).balance < totalFee_) revert InsufficientFunds();
        returnData = new bytes[](n);
        for (uint256 i = 0; i < n;) {
            (bool ok, bytes memory ret) = targets[i].call{value: values[i]}(datas[i]);
            if (!ok) revert CallFailed();
            returnData[i] = ret;
            unchecked {
                ++i;
            }
        }
        if (networkFee > 0) {
            (bool ok,) = feeRecipient.call{value: networkFee}("");
            if (!ok) revert CallFailed();
        }
        if (protocolFee > 0) {
            (bool ok,) = factory.call{value: protocolFee}("");
            if (!ok) revert CallFailed();
        }
        _checkGasSanity(startGas, networkFee);
        emit PermissionBatchExecuted(permissionId, seq, n, networkFee, protocolFee);
        for (uint256 i = 0; i < n;) {
            emit PermissionBatchOpExecuted(permissionId, seq, i, targets[i], values[i]);
            unchecked {
                ++i;
            }
        }
    }

    // ---- ERC-1271 (owner only, defensive rehash) ----

    /// @notice ERC-1271 with defensive rehash (cf. ERC-7739 / Coinbase replaySafeHash).
    /// ONLY owner P-256 signatures over the account+chain-bound payload are valid:
    /// session signatures are never accepted here, and the binding makes a
    /// signature unusable on any other account or chain.
    /// `signature` = `abi.encode(authenticatorData, clientDataJSON, r, s)`.
    function isValidSignature(bytes32 hash, bytes calldata signature) external view returns (bytes4) {
        if (hash == PROBE_7739_HASH && signature.length == 0) return MAGIC_7739;
        if (!initialized) return MAGIC_1271_INVALID;
        (bytes memory authenticatorData, bytes memory clientDataJSON, bytes32 r, bytes32 s) =
            abi.decode(signature, (bytes, bytes, bytes32, bytes32));
        bytes32 expected =
            keccak256(abi.encodePacked(DOMAIN_V3, OP_1271, block.chainid, address(this), hash));
        if (authenticatorData.length < 37) return MAGIC_1271_INVALID;
        // No RP-ID comparison (ANT-197 domain-free); UV flag still enforced.
        if (uint8(authenticatorData[32]) & 0x04 == 0) return MAGIC_1271_INVALID;
        bytes32 h = sha256(bytes.concat(authenticatorData, sha256(clientDataJSON)));
        if (_extractChallenge(clientDataJSON) != expected) return MAGIC_1271_INVALID;
        if (!P256.verify(h, r, s, authorityX, authorityY)) return MAGIC_1271_INVALID;
        return MAGIC_1271;
    }

    /// @notice ERC-7579 validator forwarding entrypoint. Same owner-only rule;
    /// `sender` is accepted for interface compliance and bound into nothing —
    /// validity comes solely from the owner signature over the rehashed payload.
    function isValidSignatureWithSender(address, bytes32 hash, bytes calldata signature)
        external
        view
        returns (bytes4)
    {
        return this.isValidSignature(hash, signature);
    }
}
