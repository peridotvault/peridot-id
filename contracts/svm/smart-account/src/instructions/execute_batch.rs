//! Generic batch CPI execution, V4 fee-capped domain (discriminator 36).
//!
//! Several CPI calls are authorized by one passkey assertion. `call_hash` is
//! `sha256(call_count ‖ each call's canonical target‖metas‖data bytes)`; the
//! passkey signs the same V4 payload shape as `execute_v4` with op-tag 36.
//! Nonce burn and fee settlement happen once per batch.

use crate::{
    auth,
    errors::PeridotError,
    fee::{policy_protocol_bps_v4, split_attested_fee, total_fee},
    state::{verify_nonce, verify_pda, SmartAccount, SmartAccountMut},
    treasury::verify_treasury_pda,
};
use alloc::vec::Vec;
use pinocchio::{account::AccountView, error::ProgramError, Address, ProgramResult};

use super::InstructionData;

// Layout (after discriminator):
// nonce u64 | call_count u8 | calls[...] | expiry i64 | policy u16 |
// network_fee u64 | max_total_fee u64 | client_json_len u16 | clientDataJSON
// Each call: target [u8;32] | meta_count u8 | metas meta_count×(addr[32]‖flags u8)
//            | data_len u16 | data
const NONCE_OFFSET: usize = 0;
const CALL_COUNT_OFFSET: usize = 8;
const CALLS_OFFSET: usize = 9;
const META_LEN: usize = 33;
const FLAG_SIGNER: u8 = 0x02;

pub const MAX_BATCH_CALLS: usize = 8;
pub const MAX_BATCH_METAS: usize = 128;
pub const MAX_EXECUTE_DATA: usize = 10_240;

fn resolve<'a>(
    accounts: &'a [AccountView],
    used: &mut [bool],
    addr: &Address,
) -> Result<&'a AccountView, ProgramError> {
    let mut found: Option<usize> = None;
    for (i, view) in accounts.iter().enumerate().skip(4) {
        if view.address() == addr {
            found = Some(i);
            break;
        }
    }
    let i = found.ok_or(ProgramError::NotEnoughAccountKeys)?;
    used[i - 4] = true;
    Ok(&accounts[i])
}

struct ParsedCall<'a> {
    target: Address,
    metas: Vec<([u8; 32], u8)>,
    data: &'a [u8],
}

/// Accounts:
///   0. `[WRITE]` smart account PDA (signs each CPI via seeds)
///   1. `[WRITE, SIGNER]` relayer (pays the network fee; receives reimbursement)
///   2. `[WRITE]` canonical revenue vault (protocol fee)
///   3. `[]` instructions sysvar (for secp256r1 introspection)
///   4.. for each call in order: target program account, then each non-PDA meta
///       in bound order. Duplicate non-PDA metas repeat in this list.
pub fn process(
    program_id: &Address,
    accounts: &[AccountView],
    data: &InstructionData,
) -> ProgramResult {
    if accounts.len() < 4 {
        return Err(ProgramError::NotEnoughAccountKeys);
    }
    let smart_account = &accounts[0];
    let relayer = &accounts[1];
    let treasury = &accounts[2];
    let instructions = &accounts[3];

    if !relayer.is_signer() {
        return Err(PeridotError::NotSigner.into());
    }
    if !smart_account.owned_by(program_id) {
        return Err(PeridotError::WrongOwner.into());
    }
    if smart_account.data_len() == 0 {
        return Err(PeridotError::Uninitialized.into());
    }
    verify_treasury_pda(treasury, program_id)?;

    let nonce = data.read_u64_at(NONCE_OFFSET)?;
    let call_count = *data
        .read_bytes(CALL_COUNT_OFFSET, 1)?
        .first()
        .ok_or(ProgramError::InvalidInstructionData)? as usize;
    if call_count == 0 || call_count > MAX_BATCH_CALLS {
        return Err(ProgramError::InvalidInstructionData);
    }

    let mut calls: Vec<ParsedCall> = Vec::with_capacity(call_count);
    let mut off = CALLS_OFFSET;
    let mut total_metas = 0usize;
    let mut total_data = 0usize;
    let mut pda_signs = false;
    for _ in 0..call_count {
        let target_bytes = data.read_array::<32>(off)?;
        let target = Address::new_from_array(target_bytes);
        if &target == program_id {
            return Err(PeridotError::InvalidTarget.into());
        }
        off += 32;
        let meta_count = *data
            .read_bytes(off, 1)?
            .first()
            .ok_or(ProgramError::InvalidInstructionData)? as usize;
        off += 1;
        if meta_count > 64 || total_metas + meta_count > MAX_BATCH_METAS {
            return Err(ProgramError::InvalidInstructionData);
        }
        total_metas += meta_count;
        let mut metas = Vec::with_capacity(meta_count);
        for _ in 0..meta_count {
            let addr = data.read_array::<32>(off)?;
            let flags = *data
                .read_bytes(off + 32, 1)?
                .first()
                .ok_or(ProgramError::InvalidInstructionData)?;
            if addr == *smart_account.address().as_array() && flags & FLAG_SIGNER != 0 {
                pda_signs = true;
            }
            metas.push((addr, flags));
            off += META_LEN;
        }
        let data_len = u16::from_le_bytes(data.read_array::<2>(off)?) as usize;
        off += 2;
        if data_len > MAX_EXECUTE_DATA || total_data + data_len > MAX_EXECUTE_DATA {
            return Err(ProgramError::InvalidInstructionData);
        }
        total_data += data_len;
        let call_data = data.read_bytes(off, data_len)?;
        off += data_len;
        calls.push(ParsedCall { target, metas, data: call_data });
    }
    if !pda_signs {
        return Err(PeridotError::Unauthorized.into());
    }
    let call_bytes = data.read_bytes(CALLS_OFFSET - 1, off - (CALLS_OFFSET - 1))?;

    let expiry = i64::from_le_bytes(data.read_array::<8>(off)?);
    off += 8;
    let policy_version = data.read_u16_at(off)?;
    off += 2;
    let network_fee = data.read_u64_at(off)?;
    off += 8;
    let max_total_fee = data.read_u64_at(off)?;
    off += 8;
    let client_json_len = u16::from_le_bytes(data.read_array::<2>(off)?) as usize;
    off += 2;
    let client_json = data.read_bytes(off, client_json_len)?;

    let (authority, account_id, key_hash) = {
        let borrowed = smart_account.try_borrow()?;
        let state = SmartAccount::try_from_bytes(&borrowed)?;
        state.require_active()?;
        verify_nonce(&state, nonce)?;
        (state.authority(), state.account_id(), state.key_hash())
    };
    let bump = verify_pda(smart_account, program_id, account_id, key_hash)?;

    let bps = policy_protocol_bps_v4(policy_version)?;
    let call_hash = auth::sha256(call_bytes);
    let payload = auth::payload_hash_v4(&[
        &[auth::OP_EXECUTE_BATCH],
        &account_id,
        &nonce.to_le_bytes(),
        &expiry.to_le_bytes(),
        &policy_version.to_le_bytes(),
        &max_total_fee.to_le_bytes(),
        &call_hash,
    ]);
    auth::check_expiry(expiry)?;
    auth::verify_secp256r1_v2(instructions, &authority, client_json, &payload)?;

    let (relayer_fee, protocol_fee) = split_attested_fee(network_fee, bps);
    let total = total_fee(relayer_fee, protocol_fee);
    if total > max_total_fee {
        return Err(PeridotError::FeeExceedsMax.into());
    }
    if smart_account.lamports() < total || total < network_fee {
        return Err(PeridotError::InsufficientFunds.into());
    }

    // Effects first: burn the nonce BEFORE any untrusted CPI.
    let mut data_ref = smart_account.try_borrow_mut()?;
    let mut state = SmartAccountMut::try_from_bytes(&mut data_ref)?;
    state.increment_nonce();
    drop(data_ref);

    // Remaining accounts hold the unique target programs and unique non-PDA
    // meta accounts; resolve each by address (order-independent, deduplicated).
    let mut used = alloc::vec![false; accounts.len() - 4];
    for call in calls.iter() {
        let target_view = resolve(accounts, &mut used, &call.target)?;
        let _ = target_view;

        let mut cpi_addresses: Vec<Address> = Vec::with_capacity(call.metas.len());
        let mut cpi_views: Vec<&AccountView> = Vec::with_capacity(call.metas.len());
        for (addr, _) in call.metas.iter() {
            let parsed = Address::new_from_array(*addr);
            if &parsed == smart_account.address() {
                cpi_views.push(smart_account);
            } else {
                let view = resolve(accounts, &mut used, &parsed)?;
                cpi_views.push(view);
            }
            cpi_addresses.push(parsed);
        }
        let cpi_metas: Vec<pinocchio::instruction::InstructionAccount> = cpi_addresses
            .iter()
            .zip(call.metas.iter())
            .map(|(addr, (_, flags))| {
                pinocchio::instruction::InstructionAccount::new(
                    addr,
                    flags & 0x01 != 0,
                    flags & FLAG_SIGNER != 0,
                )
            })
            .collect();
        let cpi_ix = pinocchio::instruction::InstructionView {
            program_id: &call.target,
            data: call.data,
            accounts: &cpi_metas,
        };
        let signer_seeds = [bump];
        let seeds = [
            pinocchio::cpi::Seed::from(b"peridot_id".as_slice()),
            pinocchio::cpi::Seed::from(b"account".as_slice()),
            pinocchio::cpi::Seed::from(account_id.as_slice()),
            pinocchio::cpi::Seed::from(key_hash.as_slice()),
            pinocchio::cpi::Seed::from(signer_seeds.as_slice()),
        ];
        let signer = pinocchio::cpi::Signer::from(&seeds[..]);
        pinocchio::cpi::invoke_signed_with_slice(&cpi_ix, &cpi_views, &[signer])?;
    }
    if used.iter().any(|u| !*u) {
        return Err(ProgramError::InvalidInstructionData);
    }

    let from = *smart_account;
    let t = *treasury;
    let r = *relayer;
    r.set_lamports(r.lamports() + relayer_fee);
    t.set_lamports(t.lamports() + protocol_fee);
    from.set_lamports(from.lamports() - total);

    pinocchio_log::log!("PeridotEvent::TransactionBatchExecuted");
    Ok(())
}
