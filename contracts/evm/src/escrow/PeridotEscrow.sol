// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {IERC20Escrow} from "./IERC20Escrow.sol";

/// @title PeridotEscrow
/// @notice Non-custodial native/ERC-20 escrow with terms locked when the beneficiary accepts.
/// @dev Terms are bilateral: the depositor funds the escrow, the beneficiary accepts before the
///      deadline, and only the resulting rules govern release, claim, and refund. There is no
///      owner/admin and no arbitrary withdrawal path.
contract PeridotEscrow {
    enum State {
        Open,
        Active,
        Settled
    }

    /// @notice Who receives the funds if the deadline passes with the escrow unsettled.
    enum ExpiryOutcome {
        RefundDepositor,
        PayBeneficiary
    }

    /// @notice Rules fixed at creation and accepted by the beneficiary before the deadline.
    /// @dev `claimBeforeExpiry` and `refundBeforeExpiry` are mutually exclusive: both parties
    ///      cannot race to the same funds before the deadline.
    struct Rules {
        bool claimBeforeExpiry;
        bool refundBeforeExpiry;
        ExpiryOutcome expiryOutcome;
    }

    struct Escrow {
        address depositor;
        address beneficiary;
        address token; // address(0) = native coin
        uint256 amount;
        uint64 deadline;
        State state;
        Rules rules;
    }

    event EscrowCreated(
        uint256 indexed id,
        address indexed depositor,
        address indexed beneficiary,
        address token,
        uint256 amount,
        uint64 deadline,
        bool claimBeforeExpiry,
        bool refundBeforeExpiry,
        ExpiryOutcome expiryOutcome
    );
    event EscrowAccepted(uint256 indexed id, address indexed beneficiary);
    event EscrowReleased(uint256 indexed id, address indexed beneficiary, uint256 amount, uint256 fee);
    event EscrowClaimed(uint256 indexed id, address indexed beneficiary, uint256 amount, uint256 fee);
    event EscrowRefunded(uint256 indexed id, address indexed depositor, uint256 amount);

    error InvalidFeeRecipient();
    error InvalidBeneficiary();
    error InvalidAmount();
    error InvalidDeadline();
    error InvalidToken();
    error InvalidValue();
    error ConflictingRules();
    error InvalidState();
    error Unauthorized();
    error ClaimNotAllowed();
    error RefundNotAllowed();
    error AlreadySettled();
    error TransferFailed();
    error TokenCallFailed();
    error Reentrant();

    /// @notice Protocol fee on beneficiary payouts (release/claim): 1% (100 bps), floor, no minimum.
    uint256 public constant FEE_BPS = 100;
    uint256 public constant BPS_DENOMINATOR = 10_000;

    /// @notice Canonical protocol treasury that receives escrow fees (immutable, never zero).
    address public immutable feeRecipient;

    uint256 public nextEscrowId = 1;
    uint256 private _lock = 1;
    mapping(uint256 id => Escrow escrow) private _escrows;

    constructor(address feeRecipient_) {
        if (feeRecipient_ == address(0)) revert InvalidFeeRecipient();
        feeRecipient = feeRecipient_;
    }

    modifier nonReentrant() {
        if (_lock != 1) revert Reentrant();
        _lock = 2;
        _;
        _lock = 1;
    }

    /// @notice Create and fund an escrow. `token == address(0)` is the chain's native coin.
    function createEscrow(address beneficiary, address token, uint256 amount, uint64 deadline, Rules calldata rules)
        external
        payable
        nonReentrant
        returns (uint256 id)
    {
        if (beneficiary == address(0) || beneficiary == msg.sender) revert InvalidBeneficiary();
        if (amount == 0) revert InvalidAmount();
        if (deadline <= block.timestamp) revert InvalidDeadline();
        if (rules.claimBeforeExpiry && rules.refundBeforeExpiry) revert ConflictingRules();

        if (token == address(0)) {
            if (msg.value != amount) revert InvalidValue();
        } else {
            if (msg.value != 0) revert InvalidValue();
            if (token.code.length == 0) revert InvalidToken();
            uint256 beforeBalance = IERC20Escrow(token).balanceOf(address(this));
            _safeTokenCall(token, abi.encodeCall(IERC20Escrow.transferFrom, (msg.sender, address(this), amount)));
            uint256 afterBalance = IERC20Escrow(token).balanceOf(address(this));
            // Fee-on-transfer/rebasing tokens would leave the escrow short of `amount`.
            if (afterBalance - beforeBalance != amount) revert InvalidToken();
        }

        id = nextEscrowId++;
        _escrows[id] = Escrow({
            depositor: msg.sender,
            beneficiary: beneficiary,
            token: token,
            amount: amount,
            deadline: deadline,
            state: State.Open,
            rules: rules
        });

        emit EscrowCreated(
            id,
            msg.sender,
            beneficiary,
            token,
            amount,
            deadline,
            rules.claimBeforeExpiry,
            rules.refundBeforeExpiry,
            rules.expiryOutcome
        );
    }

    /// @notice Beneficiary accepts the deposited terms before the deadline. Only then do the rules apply.
    function accept(uint256 id) external {
        Escrow storage e = _escrows[id];
        if (e.state != State.Open) revert InvalidState();
        if (msg.sender != e.beneficiary) revert Unauthorized();
        if (block.timestamp >= e.deadline) revert InvalidDeadline();

        e.state = State.Active;
        emit EscrowAccepted(id, msg.sender);
    }

    /// @notice Depositor releases the funds to the beneficiary (allowed before or after acceptance).
    function release(uint256 id) external nonReentrant {
        Escrow storage e = _escrows[id];
        if (e.state == State.Settled) revert AlreadySettled();
        if (msg.sender != e.depositor) revert Unauthorized();

        uint256 amount = e.amount;
        uint256 fee = _settle(e, e.beneficiary, true);
        emit EscrowReleased(id, e.beneficiary, amount, fee);
    }

    /// @notice Beneficiary claims per the accepted rules (before expiry if allowed, otherwise on expiry payout).
    function claim(uint256 id) external nonReentrant {
        Escrow storage e = _escrows[id];
        if (e.state == State.Settled) revert AlreadySettled();
        if (e.state != State.Active) revert InvalidState();
        if (msg.sender != e.beneficiary) revert Unauthorized();

        bool allowed = block.timestamp < e.deadline
            ? e.rules.claimBeforeExpiry
            : e.rules.expiryOutcome == ExpiryOutcome.PayBeneficiary;
        if (!allowed) revert ClaimNotAllowed();

        uint256 amount = e.amount;
        uint256 fee = _settle(e, e.beneficiary, true);
        emit EscrowClaimed(id, e.beneficiary, amount, fee);
    }

    /// @notice Depositor refunds: always available before acceptance; after acceptance only if the rules allow it.
    function refund(uint256 id) external nonReentrant {
        Escrow storage e = _escrows[id];
        if (e.state == State.Settled) revert AlreadySettled();
        if (msg.sender != e.depositor) revert Unauthorized();

        bool allowed;
        if (e.state == State.Open) {
            allowed = true;
        } else if (block.timestamp < e.deadline) {
            allowed = e.rules.refundBeforeExpiry;
        } else {
            allowed = e.rules.expiryOutcome == ExpiryOutcome.RefundDepositor;
        }
        if (!allowed) revert RefundNotAllowed();

        uint256 amount = e.amount;
        _settle(e, e.depositor, false);
        emit EscrowRefunded(id, e.depositor, amount);
    }

    /// @notice Full escrow record for a given id.
    function escrowOf(uint256 id) external view returns (Escrow memory) {
        return _escrows[id];
    }

    /// @dev Effects-before-interactions: mark settled before any token/native transfer.
    ///      Beneficiary payouts charge the 1% protocol fee in the escrow asset; refunds are free.
    function _settle(Escrow storage e, address to, bool chargeFee) private returns (uint256 fee) {
        e.state = State.Settled;
        uint256 amount = e.amount;
        fee = chargeFee ? (amount * FEE_BPS) / BPS_DENOMINATOR : 0;
        uint256 net = amount - fee;
        address token = e.token;
        if (token == address(0)) {
            (bool ok,) = to.call{value: net}("");
            if (!ok) revert TransferFailed();
            if (fee > 0) {
                (ok,) = feeRecipient.call{value: fee}("");
                if (!ok) revert TransferFailed();
            }
        } else {
            _safeTokenCall(token, abi.encodeCall(IERC20Escrow.transfer, (to, net)));
            if (fee > 0) {
                _safeTokenCall(token, abi.encodeCall(IERC20Escrow.transfer, (feeRecipient, fee)));
            }
        }
    }

    /// @dev Accepts standard ERC-20 bool returns and no-return tokens (e.g. USDT-style), rejects false/short data.
    function _safeTokenCall(address token, bytes memory data) private {
        (bool ok, bytes memory result) = token.call(data);
        if (!ok) revert TokenCallFailed();
        if (result.length != 0 && (result.length != 32 || !abi.decode(result, (bool)))) {
            revert TokenCallFailed();
        }
    }
}
