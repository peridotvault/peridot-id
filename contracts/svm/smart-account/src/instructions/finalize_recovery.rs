//! Finalize a mature guardian recovery (permissionless).
//!
//! Anyone may submit once the chain clock reaches the ticket `deadline`. The
//! vault authority becomes the ticket `new_authority`, the session-generation
//! epoch bumps (revoking all live sessions, exactly like rotation), the vault
//! nonce increments, and the ticket rent refunds into the vault as the ticket
//! PDA closes.
//!
//! Fail-closed staleness: the ticket is only valid while the guardian is not
//! disabled, the guardian-config `revision` is unchanged since initiation,
//! and the vault authority still equals the ticket `old_authority` (an owner
//! rotation makes the pending recovery stale). The guardian can overwrite the
//! ticket with a fresh initiation if it is still valid.

use crate::{
    errors::PeridotError,
    state::{
        check_recovery_mature, verify_guardian_pda, verify_pda, verify_recovery_pda,
        GuardianConfig, RecoveryTicket, SmartAccount, SmartAccountMut, AUTHORITY_LEN,
    },
};
use pinocchio::{
    account::AccountView,
    error::ProgramError,
    sysvars::{clock::Clock, Sysvar},
    Address, ProgramResult,
};

use super::InstructionData;

/// Accounts:
///   0. `[WRITE]` smart account PDA (must be ACTIVE program-owned)
///   1. `[]` guardian-config PDA (must be live)
///   2. `[WRITE]` recovery-ticket PDA (must be live for this vault)
pub fn process(
    program_id: &Address,
    accounts: &[AccountView],
    _data: &InstructionData,
) -> ProgramResult {
    if accounts.len() < 3 {
        return Err(ProgramError::NotEnoughAccountKeys);
    }

    let smart_account = &accounts[0];
    let guardian_config = &accounts[1];
    let ticket = &accounts[2];

    if !smart_account.owned_by(program_id) {
        return Err(PeridotError::WrongOwner.into());
    }
    if smart_account.data_len() == 0 {
        return Err(PeridotError::Uninitialized.into());
    }
    if !guardian_config.owned_by(program_id) {
        return Err(PeridotError::RecoveryNotFound.into());
    }
    if !ticket.owned_by(program_id) {
        return Err(PeridotError::RecoveryNotFound.into());
    }

    let (authority, account_id, key_hash) = {
        let borrowed = smart_account.try_borrow()?;
        let state = SmartAccount::try_from_bytes(&borrowed)?;
        state.require_active()?;
        (state.authority(), state.account_id(), state.key_hash())
    };
    verify_pda(smart_account, program_id, account_id, key_hash)?;
    verify_guardian_pda(guardian_config, program_id, account_id, key_hash)?;
    verify_recovery_pda(ticket, program_id, account_id, key_hash)?;

    let (guardian, guardian_revision) = {
        let borrowed = guardian_config.try_borrow()?;
        let cfg = GuardianConfig::try_from_bytes(&borrowed)?;
        (cfg.guardian(), cfg.revision())
    };
    if guardian == [0u8; 32] {
        return Err(PeridotError::RecoveryStale.into());
    }

    let (new_authority, old_authority, deadline, ticket_revision) = {
        let borrowed = ticket.try_borrow()?;
        let record = RecoveryTicket::try_from_bytes(&borrowed)?;
        (
            record.new_authority(),
            record.old_authority(),
            record.deadline(),
            record.guardian_revision(),
        )
    };
    if new_authority == [0u8; AUTHORITY_LEN]
        || old_authority != authority
        || ticket_revision != guardian_revision
    {
        return Err(PeridotError::RecoveryStale.into());
    }

    // Delay must have elapsed on the chain clock (fail-closed early).
    let now = Clock::get()?.unix_timestamp;
    check_recovery_mature(deadline, now)?;

    // Effects first (checks-effects-interactions): rotate + revoke sessions +
    // burn the nonce BEFORE the ticket rent refund / close.
    {
        let mut data_ref = smart_account.try_borrow_mut()?;
        let mut state = SmartAccountMut::try_from_bytes(&mut data_ref)?;
        state.set_authority(new_authority);
        state.bump_session_generation();
        state.increment_nonce();
    }

    // Ticket rent refunds into the vault (same accounting as close_cancel).
    let lamports = ticket.lamports();
    let to = *smart_account;
    to.set_lamports(to.lamports() + lamports);
    let closed_ticket = *ticket;
    closed_ticket.close()?;

    pinocchio_log::log!("PeridotEvent::RecoveryFinalized");
    Ok(())
}
