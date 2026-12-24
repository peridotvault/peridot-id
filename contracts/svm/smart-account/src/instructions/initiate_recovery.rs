//! Initiate a guardian time-lock recovery (guardian-signer authorized).
//!
//! The configured guardian opens a recovery ticket naming a new passkey
//! authority. The old authority stays live until `finalize_recovery`, the
//! owner can `cancel_recovery` any time before finalize, and anyone may
//! finalize once `RECOVERY_DELAY_SECS` (3 days) has elapsed on the chain
//! clock.
//!
//! Ticket PDA `["peridot_id", "recovery", account_id, key_hash]` (76 bytes)
//! records `new_authority`, the current `old_authority`, the `deadline`, and
//! the guardian-config `revision` that initiated it — so a later rotation of
//! either key makes the ticket stale at finalize. An existing valid ticket may
//! be overwritten by the guardian (restart/replace a stale recovery).

use crate::{
    errors::PeridotError,
    state::{
        verify_guardian_pda, verify_pda, verify_recovery_pda, GuardianConfig, RecoveryTicket,
        RecoveryTicketMut, SmartAccount, AUTHORITY_LEN, RECOVERY_DELAY_SECS, RECOVERY_TICKET_LEN,
    },
};
use pinocchio::{
    account::AccountView,
    error::ProgramError,
    sysvars::{clock::Clock, Sysvar},
    Address, ProgramResult,
};
use pinocchio_system::create_account_with_minimum_balance_signed;

use super::InstructionData;

/// Instruction data layout: `new_authority [u8; 33]`.
const NEW_AUTHORITY_OFFSET: usize = 0;

/// Accounts:
///   0. `[]` smart account PDA (must be ACTIVE program-owned)
///   1. `[]` guardian-config PDA (must be live)
///   2. `[WRITE]` recovery-ticket PDA (created if fresh; overwritten if valid)
///   3. `[WRITE, SIGNER]` guardian (must equal the configured guardian; pays ticket rent)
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
    let recovery_ticket = &accounts[2];
    let guardian = &accounts[3];

    if !smart_account.owned_by(program_id) {
        return Err(PeridotError::WrongOwner.into());
    }
    if smart_account.data_len() == 0 {
        return Err(PeridotError::Uninitialized.into());
    }
    if !guardian_config.owned_by(program_id) {
        return Err(PeridotError::WrongOwner.into());
    }
    if !guardian.is_signer() {
        return Err(PeridotError::NotSigner.into());
    }

    let new_authority = data.read_array::<AUTHORITY_LEN>(NEW_AUTHORITY_OFFSET)?;
    if new_authority == [0u8; AUTHORITY_LEN] {
        return Err(PeridotError::Unauthorized.into());
    }

    let (current_authority, account_id, key_hash) = {
        let borrowed = smart_account.try_borrow()?;
        let state = SmartAccount::try_from_bytes(&borrowed)?;
        state.require_active()?;
        (state.authority(), state.account_id(), state.key_hash())
    };
    verify_pda(smart_account, program_id, account_id, key_hash)?;
    verify_guardian_pda(guardian_config, program_id, account_id, key_hash)?;

    let (guardian_key, guardian_revision) = {
        let borrowed = guardian_config.try_borrow()?;
        let cfg = GuardianConfig::try_from_bytes(&borrowed)?;
        (cfg.guardian(), cfg.revision())
    };
    // Zero guardian disables recovery; only the exact configured signer opens.
    if guardian_key == [0u8; 32] {
        return Err(PeridotError::Unauthorized.into());
    }
    if guardian.address().as_array() != &guardian_key {
        return Err(PeridotError::Unauthorized.into());
    }

    let bump = verify_recovery_pda(recovery_ticket, program_id, account_id, key_hash)?;

    // Fresh = unallocated system account. A program-owned ticket must decode as
    // a valid record (the guardian may overwrite/restart a stale one); any
    // other nonempty account is rejected.
    let fresh = recovery_ticket.data_len() == 0 && !recovery_ticket.owned_by(program_id);
    if !fresh {
        if !recovery_ticket.owned_by(program_id) {
            return Err(PeridotError::WrongOwner.into());
        }
        let borrowed = recovery_ticket.try_borrow()?;
        RecoveryTicket::try_from_bytes(&borrowed)?;
    }

    let deadline = Clock::get()?
        .unix_timestamp
        .saturating_add(RECOVERY_DELAY_SECS);

    if fresh {
        let signer_seeds = [bump];
        let seeds = [
            pinocchio::cpi::Seed::from(b"peridot_id".as_slice()),
            pinocchio::cpi::Seed::from(b"recovery".as_slice()),
            pinocchio::cpi::Seed::from(account_id.as_slice()),
            pinocchio::cpi::Seed::from(key_hash.as_slice()),
            pinocchio::cpi::Seed::from(signer_seeds.as_slice()),
        ];
        let signer = pinocchio::cpi::Signer::from(&seeds[..]);
        create_account_with_minimum_balance_signed(
            recovery_ticket,
            RECOVERY_TICKET_LEN,
            program_id,
            guardian,
            None,
            &[signer],
        )?;
    }

    {
        let mut data_ref = recovery_ticket.try_borrow_mut()?;
        let mut ticket = RecoveryTicketMut::try_from_bytes(&mut data_ref)?;
        ticket.initialize(
            new_authority,
            current_authority,
            deadline,
            guardian_revision,
        );
    }

    pinocchio_log::log!("PeridotEvent::RecoveryInitiated");
    Ok(())
}
