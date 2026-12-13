//! Work that can never go on though no run of it ended (#5893): a worker whose thread was
//! archived, or whose workspace preparation failed and cannot be retried (nothing reached the
//! agent, `core::child_preparation`). Its entry left the ledger only on a run end, so it held a
//! lane, stayed in the bot's Tasks list as working and made every new request for the same title
//! join it (JOINED_NOTE). The supervisor settles it when it sees the card
//! ([WorkLedger::dismissed]) and admission checks the key's workers again first.

use goat2_contracts::ThreadCard;

use super::work_ledger;
use crate::core::Host;

/// Whether `card`'s work is over for good with no run going: archived, or its workspace
/// preparation failed and its last failure offers no Retry. A retryable failure keeps its work
/// (the child waits for Retry and reports then).
pub fn work_dismissed(host: &Host, card: &ThreadCard) -> bool {
    if card.active_run_id.is_some() {
        return false;
    }
    if card.archived_at.is_some() {
        return true;
    }
    super::terminal_preparation(host, card)
}

/// Settle a tracked worker whose work is over ([work_dismissed]): `Some(queued)` when it left
/// the ledger (`queued`: a lane it freed went to queued work, whose notice waits in the outbox),
/// None when it is not tracked or its work goes on.
pub(super) fn settle(host: &Host, card: &ThreadCard, now_ms: i64) -> Option<bool> {
    work_ledger::dismiss_card(host, card, now_ms)
}
