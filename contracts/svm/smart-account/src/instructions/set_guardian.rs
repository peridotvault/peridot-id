//! Configure the account guardian (owner-signed, V3 passkey payload).
//!
//! The owner binds (or rotates, or zeroes to disable) the single guardian key
//! in the guardian-config PDA `["peridot_id", "guardian", account_id,
//! key_hash]` (34 bytes). Each write bumps the stored `revision`
//! (saturating), and any pending recovery stamped with an older revision goes
//! stale at `finalize_recovery`. Guardian zero is allowed and disables
//! recovery while still bumping the revision.
//!
//! The V3 payload binds `op 38 ‖ account_id ‖ nonce ‖ guardian ‖ expiry`, so a
//! signature for one account, guardian, or action can never be substituted.

use crate::{
    auth,
    errors::PeridotError,
    state::{
        verify_guardian_pda, verify_nonce, verify_pda, GuardianConfig, GuardianConfigMut,
        SmartAccount, SmartAccountMut, GUARDIAN_CONFIG_LEN,
    },
};
use pinocchio::{account::AccountView, error::ProgramError, Address, ProgramResult};
use pinocchio_system::create_account_with_minimum_balance_signed;

use super::InstructionData;

/// Instruction data layout:
/// `nonce u64 | guardian [u8; 32] | expiry i64 | client_json_len u16 | clientDataJSON`.
const NONCE_OFFSET: usize = 0;
const GUARDIAN_OFFSET: usize = 8;
const EXPIRY_OFFSET: usize = 40;
const CLIENT_JSON_LEN_OFFSET: usize = 48;

/// Accounts:
///   0. `[WRITE]` smart account PDA (must be ACTIVE program-owned)
///   1. `[WRITE]` guardian-config PDA (created on first use, updated after)
///   2. `[WRITE, SIGNER]` payer (fronts the config rent on creation)
///   3. `[]` instructions sysvar (for secp256r1 introspection)
///   4. `[]` system program
pub fn process(
    program_id: &Address,
    accounts: &[AccountView],
    data: &InstructionData,
) -> ProgramResult {
    if accounts.len() < 5 {
        return Err(ProgramError::NotEnoughAccountKeys);
    }

    let smart_account = &accounts[0];
    let guardian_config = &accounts[1];
    let payer = &accounts[2];
    let instructions = &accounts[3];

    if !payer.is_signer() {
        return Err(PeridotError::NotSigner.into());
    }
    if !smart_account.owned_by(program_id) {
        return Err(PeridotError::WrongOwner.into());
    }
    if smart_account.data_len() == 0 {
        return Err(PeridotError::Uninitialized.into());
    }

    let nonce = data.read_u64_at(NONCE_OFFSET)?;
    let guardian = data.read_array::<32>(GUARDIAN_OFFSET)?;
    let expiry = i64::from_le_bytes(data.read_array::<8>(EXPIRY_OFFSET)?);
    let client_json_len = u16::from_le_bytes(data.read_array::<2>(CLIENT_JSON_LEN_OFFSET)?) as usize;
    let client_json = data.read_bytes(CLIENT_JSON_LEN_OFFSET + 2, client_json_len)?;

    let (authority, account_id, key_hash) = {
        let borrowed = smart_account.try_borrow()?;
        let state = SmartAccount::try_from_bytes(&borrowed)?;
        state.require_active()?;
        verify_nonce(&state, nonce)?;
        (state.authority(), state.account_id(), state.key_hash())
    };
    verify_pda(smart_account, program_id, account_id, key_hash)?;
    let bump = verify_guardian_pda(guardian_config, program_id, account_id, key_hash)?;

    let payload = auth::payload_hash_v3(&[
        &[auth::OP_SET_GUARDIAN],
        &account_id,
        &nonce.to_le_bytes(),
        &guardian,
        &expiry.to_le_bytes(),
    ]);
    auth::check_expiry(expiry)?;
    auth::verify_secp256r1_v2(instructions, &authority, client_json, &payload)?;

    // Validate an existing config before any effect/CPI so a foreign or
    // malformed account rejects cleanly. Fresh = unallocated system account.
    let fresh = guardian_config.data_len() == 0 && !guardian_config.owned_by(program_id);
    let revision = if fresh {
        1u8
    } else {
        if !guardian_config.owned_by(program_id) {
            return Err(PeridotError::WrongOwner.into());
        }
        let borrowed = guardian_config.try_borrow()?;
        let existing = GuardianConfig::try_from_bytes(&borrowed)?;
        existing.revision().saturating_add(1)
    };

    // Effects first (checks-effects-interactions): consume the owner nonce
    // BEFORE the config creation CPI. A failure below reverts atomically.
    {
        let mut data_ref = smart_account.try_borrow_mut()?;
        let mut state = SmartAccountMut::try_from_bytes(&mut data_ref)?;
        state.increment_nonce();
    }

    if fresh {
        let signer_seeds = [bump];
        let seeds = [
            pinocchio::cpi::Seed::from(b"peridot_id".as_slice()),
            pinocchio::cpi::Seed::from(b"guardian".as_slice()),
            pinocchio::cpi::Seed::from(account_id.as_slice()),
            pinocchio::cpi::Seed::from(key_hash.as_slice()),
            pinocchio::cpi::Seed::from(signer_seeds.as_slice()),
        ];
        let signer = pinocchio::cpi::Signer::from(&seeds[..]);
        create_account_with_minimum_balance_signed(
            guardian_config,
            GUARDIAN_CONFIG_LEN,
            program_id,
            payer,
            None,
            &[signer],
        )?;
    }

    {
        let mut data_ref = guardian_config.try_borrow_mut()?;
        let mut cfg = GuardianConfigMut::try_from_bytes(&mut data_ref)?;
        cfg.initialize(guardian, revision);
    }

    pinocchio_log::log!("PeridotEvent::GuardianUpdated");
    Ok(())
}
