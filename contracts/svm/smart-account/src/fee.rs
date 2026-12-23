//! V3 fee policy: attested network fee + fixed protocol percentage.
//!
//! The user authorizes the transaction intent plus a `feePolicyVersion` — never
//! amounts. The relayer attests `network_fee` (realtime network cost); the program
//! recomputes `protocol_fee` from the immutable policy table and enforces the split:
//! relayerFee (`= network_fee`) → fee payer, protocolFee → canonical revenue vault.
//! Rates live here — never at call sites, never in per-call fields.
//! See `contracts/WHITEPAPER.md` §2.

use crate::errors::PeridotError;
use pinocchio::error::ProgramError;

/// Only supported fee-policy version (v1, frozen).
pub const FEE_POLICY_V1: u16 = 1;
/// Policy v1 protocol fee: 50% of the attested network fee (5000 bps).
pub const PROTOCOL_FEE_BPS_V1: u16 = 5000;
/// Fee-policy v2 (ANT-544 FR-B, ANT-556): accepted for settlements signed
/// before ANT-747. Percentage leg 5000 bps; the per-chain floor leg is
/// REMOVED (ANT-747, parent ANT-743) — v2 settles the pure percentage leg,
/// identically to v1, on every chain.
pub const FEE_POLICY_V2: u16 = 2;
/// Policy v2 protocol fee: 50% of the attested network fee (5000 bps).
pub const PROTOCOL_FEE_BPS_V2: u16 = 5000;
/// Fee-policy v3: EVM 10% of network fee (1000 bps); SVM flat per action.
pub const FEE_POLICY_V3: u16 = 3;
/// Policy v3 EVM percentage leg: 10% (1000 bps).
pub const PROTOCOL_FEE_BPS_V3: u16 = 1000;
/// Policy v3 SVM protocol fee: flat 10_000 lamports (0.00001 SOL) per
/// sponsored action, independent of the relayer-attested network fee.
pub const SVM_PROTOCOL_FEE_LAMPORTS: u64 = 10_000;
/// Protocol-enforced maximum percentage any policy may carry.
pub const MAX_PROTOCOL_FEE_BPS: u16 = 5000;

/// Protocol-fee bps for a signed policy version, enforcing the protocol maximum.
/// FROZEN v1 behavior: version 1 → 5000 bps, anything else → UnknownFeePolicy.
/// The frozen V3 entrypoints keep this gate (ANT-544 B-AC9); the fee-capped V4
/// entrypoints use `policy_protocol_bps_v4` below.
pub fn policy_protocol_bps(version: u16) -> Result<u16, ProgramError> {
    let bps = match version {
        FEE_POLICY_V1 => PROTOCOL_FEE_BPS_V1,
        _ => return Err(PeridotError::UnknownFeePolicy.into()),
    };
    if bps > MAX_PROTOCOL_FEE_BPS {
        return Err(PeridotError::ExceedsMaxBps.into());
    }
    Ok(bps)
}

/// Policy gate for the fee-capped V4 entrypoints (ANT-556 + ANT-747): accepts
/// v1/v2 (pure 50% percentage leg) and v3 (SVM flat fee, EVM 10%). Unknown
/// versions fail closed (safe before signature verification).
pub fn policy_protocol_bps_v4(version: u16) -> Result<u16, ProgramError> {
    let bps = match version {
        FEE_POLICY_V1 => PROTOCOL_FEE_BPS_V1,
        FEE_POLICY_V2 => PROTOCOL_FEE_BPS_V2,
        FEE_POLICY_V3 => PROTOCOL_FEE_BPS_V3,
        _ => return Err(PeridotError::UnknownFeePolicy.into()),
    };
    if bps > MAX_PROTOCOL_FEE_BPS {
        return Err(PeridotError::ExceedsMaxBps.into());
    }
    Ok(bps)
}

/// Split an attested network fee into `(relayer_fee, protocol_fee)` where
/// `relayer_fee = network_fee` (exact reimbursement) and
/// `protocol_fee = floor(network_fee × bps / 10_000)` (floor favors the user).
/// Frozen v1 formula.
pub fn split_attested_fee(network_fee: u64, bps: u16) -> (u64, u64) {
    let protocol_fee =
        ((network_fee as u128 * bps as u128) / 10_000u128) as u64;
    (network_fee, protocol_fee)
}

/// Split an attested network fee for a signed policy version on SVM:
/// v1/v2 settle the pure percentage leg (`split_attested_fee`), v3 settles the
/// flat `SVM_PROTOCOL_FEE_LAMPORTS` regardless of network fee. Validates the
/// version fail-closed.
pub fn split_fee_v4(network_fee: u64, version: u16) -> Result<(u64, u64), ProgramError> {
    let bps = policy_protocol_bps_v4(version)?;
    if version == FEE_POLICY_V3 {
        return Ok((network_fee, SVM_PROTOCOL_FEE_LAMPORTS));
    }
    Ok(split_attested_fee(network_fee, bps))
}

/// Total debit for a spend: `network_fee + protocol_fee`, saturating at u64::MAX
/// (callers treat saturation as unaffordable via the balance check).
pub fn total_fee(network_fee: u64, protocol_fee: u64) -> u64 {
    network_fee.saturating_add(protocol_fee)
}

/// User-approved fee cap (V4/V5): the attested `network_fee + protocol_fee`
/// must not exceed the signed `max_total_fee` (`FeeExceedsMax`). Pure so the
/// cap can be host-tested with an inflated relayer-attested network fee.
pub fn check_max_total_fee(total: u64, max_total_fee: u64) -> Result<(), ProgramError> {
    if total > max_total_fee {
        return Err(PeridotError::FeeExceedsMax.into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn split_attested_50_percent_policy() {
        // network 10000 at 5000 bps → relayer 10000, protocol 5000.
        let (relayer_fee, protocol_fee) = split_attested_fee(10_000, 5000);
        assert_eq!((relayer_fee, protocol_fee), (10_000, 5_000));
    }

    #[test]
    fn split_attested_zero_is_zero() {
        assert_eq!(split_attested_fee(0, 5000), (0, 0));
    }

    #[test]
    fn split_attested_floors_protocol_fee() {
        // 1 lamport at 50% → protocol 0, relayer made whole exactly.
        assert_eq!(split_attested_fee(1, 5000), (1, 0));
        // No dust loss: relayer + protocol always reconstructible from inputs.
        for fee in [0u64, 1, 2, 3, 7, 999, 1_000_000, u64::MAX / 2] {
            let (r, p) = split_attested_fee(fee, 5000);
            assert_eq!(r, fee);
            assert!(p <= fee / 2 + 1);
        }
    }

    #[test]
    fn unknown_policy_rejected() {
        assert!(policy_protocol_bps(1).is_ok());
        assert!(policy_protocol_bps(2).is_err());
        assert!(policy_protocol_bps(0).is_err());
        // V4 gate accepts v1 + v2 (pre-ANT-747 v2 intents keep settling);
        // unknown versions still fail closed.
        assert!(policy_protocol_bps_v4(1).is_ok());
        assert!(policy_protocol_bps_v4(2).is_ok());
        assert!(policy_protocol_bps_v4(3).is_ok());
        assert!(policy_protocol_bps_v4(0).is_err());
        assert!(policy_protocol_bps_v4(4).is_err());
    }

    #[test]
    fn policy_v4_gate_pins_pure_percent() {
        // v1 and v2 both resolve to 5000 bps — no floor leg anywhere.
        assert_eq!(policy_protocol_bps_v4(1).unwrap(), 5000);
        assert_eq!(policy_protocol_bps_v4(2).unwrap(), 5000);
        assert_eq!(policy_protocol_bps_v4(3).unwrap(), 1000);
    }

    #[test]
    fn policy_v3_svm_is_flat_per_action() {
        // Flat 10_000 lamports regardless of attested network fee.
        assert_eq!(split_fee_v4(0, 3).unwrap(), (0, 10_000));
        assert_eq!(split_fee_v4(5_000, 3).unwrap(), (5_000, 10_000));
        assert_eq!(split_fee_v4(1_000_000, 3).unwrap(), (1_000_000, 10_000));
        // V1/V2 unchanged.
        assert_eq!(split_fee_v4(5_000, 1).unwrap(), (5_000, 2_500));
        assert_eq!(split_fee_v4(5_000, 2).unwrap(), (5_000, 2_500));
        // Unknown policy fails closed.
        assert!(split_fee_v4(5_000, 0).is_err());
        assert!(split_fee_v4(5_000, 4).is_err());
    }

    #[test]
    fn pure_percent_no_floor_regression() {
        // ANT-747 regression: the removed 17_000-lamport floor no longer
        // applies. network 5000 → protocol 2500 (total 7500), not 22_000.
        let (r, p) = split_attested_fee(5_000, 5000);
        assert_eq!((r, p), (5_000, 2_500));
        assert_eq!(total_fee(r, p), 7_500);
        // Zero network fee settles zero protocol fee (never a floor charge).
        assert_eq!(split_attested_fee(0, 5000), (0, 0));
        // Percentage leg unchanged above the old floor boundary.
        assert_eq!(split_attested_fee(100_000, 5000), (100_000, 50_000));
        assert_eq!(split_attested_fee(34_000, 5000), (34_000, 17_000));
    }

    #[test]
    fn total_fee_additive() {
        assert_eq!(total_fee(10_000, 5_000), 15_000);
        assert_eq!(total_fee(u64::MAX, 1), u64::MAX); // saturates, never wraps
    }

    // ---- ANT-870 P6.2: u64 fee-arithmetic overflow probes ----
    //
    // `split_attested_fee` multiplies in u128 precisely so no u64 input can
    // overflow (`u64::MAX * u16::MAX` fits u128 with room); `total_fee`
    // saturates. These probes pin that over the full input domain instead of
    // trusting the type: boundary table plus a fixed-seed pseudorandom sweep
    // (deterministic — no RNG dependency, same corpus every run).

    /// Reference formula in u128 (what the code must equal, exactly).
    fn ref_protocol_fee(network_fee: u64, bps: u16) -> u64 {
        ((network_fee as u128 * bps as u128) / 10_000u128) as u64
    }

    #[test]
    fn fee_split_matches_reference_on_boundaries() {
        // Gas/overflow lens: u64 edges x bps edges, including bps > 100% —
        // the helper takes any u16, so probe the whole u16 range shape.
        for &fee in &[0u64, 1, 2, 9_999, 10_000, u64::MAX - 1, u64::MAX] {
            for &bps in &[0u16, 1, 2, 4_999, 5_000, 5_001, 9_999, 10_000, 10_001, u16::MAX] {
                let (r, p) = split_attested_fee(fee, bps);
                assert_eq!(r, fee, "relayer leg is exact reimbursement");
                assert_eq!(p, ref_protocol_fee(fee, bps), "fee={fee} bps={bps}");
                // total_fee saturates; the u128 sum tells which side we are on.
                let wide = fee as u128 + p as u128;
                assert_eq!(
                    total_fee(r, p),
                    if wide > u64::MAX as u128 { u64::MAX } else { wide as u64 },
                    "fee={fee} bps={bps}"
                );
            }
        }
    }

    #[test]
    fn fee_split_sweep_fixed_seed() {
        // xorshift64*: deterministic, no dev-dependency, 8192 samples over
        // the joint (fee, bps) domain incl. adversarial neighborhoods.
        let mut x: u64 = 0x9E3779B97F4A7C15;
        let mut next = || {
            x ^= x >> 12;
            x ^= x << 25;
            x ^= x >> 27;
            x = x.wrapping_mul(0x2545F4914F6CDD1D);
            x
        };
        for _ in 0..8192 {
            // Mix uniform u64 with edge-neighborhood values.
            let fee = match next() % 4 {
                0 => next(),
                1 => u64::MAX - (next() % 16),
                2 => next() % 20_001,
                _ => (next() % 3).saturating_mul(u64::MAX / 2),
            };
            let bps = (next() % 65536) as u16;
            let (r, p) = split_attested_fee(fee, bps);
            assert_eq!(r, fee);
            assert_eq!(p, ref_protocol_fee(fee, bps));
            assert!(p <= fee || bps > 10_000, "protocol leg never exceeds fee at ≤100%");
            let t = total_fee(r, p);
            assert!(t >= r, "total never below the relayer leg");
        }
    }

    #[test]
    fn inflated_network_fee_above_max_total_fee_reverts_fee_exceeds_max() {
        // Relayer inflates the attested network_fee past the passkey-signed
        // max_total_fee -> FeeExceedsMax (V4/V5 path, every policy version).
        let max_total_fee = 150_000u64;
        for version in [FEE_POLICY_V1, FEE_POLICY_V2, FEE_POLICY_V3] {
            let (relayer_fee, protocol_fee) = split_fee_v4(1_000_000, version).unwrap();
            assert_eq!(
                check_max_total_fee(total_fee(relayer_fee, protocol_fee), max_total_fee),
                Err(PeridotError::FeeExceedsMax.into()),
                "policy {version} inflated fee must exceed the cap"
            );
        }
        // At the cap passes; one lamport over fails.
        let (r, p) = split_fee_v4(100_000, FEE_POLICY_V1).unwrap();
        let total = total_fee(r, p);
        assert_eq!(total, 150_000);
        assert!(check_max_total_fee(total, max_total_fee).is_ok());
        assert_eq!(
            check_max_total_fee(total, max_total_fee - 1),
            Err(PeridotError::FeeExceedsMax.into())
        );
    }

    #[test]
    fn fee_invariants_hold() {
        // Floor favors the user; relayer is always made whole exactly.
        for fee in [0u64, 1, 3, 7, 999, 10_000, 4_294_967_295, u64::MAX] {
            let (r, p) = split_attested_fee(fee, 5000);
            assert_eq!(r, fee);
            assert!(p <= fee / 2 + 1, "50% leg within one lamport of half");
            // Monotone in fee at fixed policy.
            let (_, p2) = split_attested_fee(fee.saturating_add(1), 5000);
            assert!(p2 >= p);
        }
        // Monotone in bps at fixed fee (no wraparound kinks).
        let mut prev = 0u64;
        for bps in [0u16, 1, 100, 5_000, 10_000, 30_000, u16::MAX] {
            let (_, p) = split_attested_fee(1_000_000, bps);
            assert!(p >= prev, "bps={bps}");
            prev = p;
        }
    }
}
