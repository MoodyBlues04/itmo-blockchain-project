import { REQUEST_STATUSES } from './constants.js';
import { parseBatch } from './transactions.js';
import { formatEther } from 'ethers';
import { eth, eventText, keyName, rights, usageToday } from './wallet.js';

export const el = id => document.getElementById(id);
export const field = (form, name) => el(form).elements.namedItem(name);

export function setStatus(message) {
  el('status').textContent = message;
}

function listItem(title, detail) {
  const item = document.createElement('li');
  const heading = document.createElement('strong');
  heading.textContent = title;
  item.append(heading);
  if (detail) {
    const description = document.createElement('small');
    description.textContent = detail;
    item.append(description);
  }
  return item;
}

const paymentHelp = {
  deposit: 'Send ETH from your connected wallet to the recipient’s internal account.',
  transferInternal: 'Transfer ETH from the active account to another registered internal account.',
  withdraw: 'Send ETH from the active account to an external address on this network.',
};

export function updatePaymentAction(owner) {
  const action = field('payment', 'action').value;
  field('payment', 'to').value = action === 'deposit' ? owner : '';
  el('payment-help').textContent = paymentHelp[action];
}

function accountCondition(account) {
  if (!account.exists) return 'Make a deposit to open this account.';
  if (account.settings.isFrozen) return 'Spending is frozen. This account can still receive ETH.';
  if (!account.settings.dailyLimit) return 'The owner must set a daily limit before spending from this account.';
  return 'Account active';
}

function renderBalance(account, timestamp) {
  const { spent, remaining } = usageToday(account, timestamp);
  el('balance').textContent = formatEther(account.balance);
  el('daily').textContent = eth(account.settings.dailyLimit);
  el('spent').textContent = eth(spent);
  el('remaining').textContent = eth(remaining);
  el('condition').textContent = accountCondition(account);
}

function renderSettings(account, isOwner) {
  el('access-help').textContent = isOwner
    ? 'The new limit takes effect immediately. ETH already spent today still counts toward it.'
    : 'You are signing as a delegate. Your key needs the SetFrozen permission to freeze or unfreeze spending.';
  el('limit').hidden = !isOwner || !account.exists;
  field('limit', 'amount').value = formatEther(account.settings.dailyLimit);
  el('freeze').hidden = !account.exists;
  el('freeze').querySelector('button').textContent = account.settings.isFrozen ? 'Unfreeze spending' : 'Freeze spending';
  el('management').hidden = !isOwner || !account.exists;
}

function keyDetails(id, terms, timestamp) {
  const permissions = rights.filter((_, index) => Number(terms.permissions) & (1 << index));
  const expiry = terms.expiresAt <= 8640000000000n
    ? new Date(Number(terms.expiresAt) * 1000).toLocaleString('en')
    : terms.expiresAt + ' Unix';
  return [
    id,
    permissions.join(', ') || 'No permissions',
    'Per-transaction limit ' + eth(terms.perTxLimit),
    'Remaining budget ' + eth(terms.totalBudget - terms.spentBudget) + ' of ' + eth(terms.totalBudget),
    (terms.expiresAt <= BigInt(timestamp) ? 'Expired ' : 'Expires ') + expiry,
  ].join(' · ');
}

function renderKeys(keys, timestamp) {
  const list = el('keys');
  const select = field('assignment', 'id');
  const previous = select.value;
  list.replaceChildren();
  select.replaceChildren();
  for (const { id, terms } of keys) {
    const name = keyName(id);
    list.append(listItem(name, keyDetails(id, terms, timestamp)));
    select.add(new Option(name, id));
  }
  if (keys.some(key => key.id === previous)) select.value = previous;
  if (!keys.length) list.append(listItem('No keys yet'));
  el('assignment').hidden = !keys.length;
}

export function resetAccountForms(owner) {
  for (const form of ['payment', 'assignment', 'create-key', 'create-request', 'batch']) el(form).reset();
  updatePaymentAction(owner);
  updateBatchTotal();
}

export function renderAccount(session, owner, { account, keys, block }) {
  el('create-request').hidden = owner !== session.sender;
  el('signer').textContent = session.sender;
  el('owner').textContent = owner;
  el('contract').textContent = session.contract.target;
  field('select-account', 'owner').value = owner;
  renderBalance(account, block.timestamp);
  renderSettings(account, owner === session.sender);
  renderKeys(keys, block.timestamp);
  el('connection').hidden = true;
  el('workspace').hidden = false;
}

export function appendHistory({ rows, start }, end) {
  const list = el('history');
  for (const { log, event } of rows) {
    list.append(listItem(eventText(event), 'Block ' + log.blockNumber + ' · ' + log.transactionHash));
  }
  el('history-range').textContent = 'Blocks ' + start + '–' + end +
    (list.childElementCount ? '' : ' · No account activity in this range');
  el('older').textContent = 'Load older blocks';
  el('older').hidden = start === 0;
}

export function showHistoryError(message) {
  el('history-range').textContent = 'Could not load account activity. ' + message;
  el('older').textContent = 'Try again';
  el('older').hidden = false;
}

export function updateBatchTotal() {
  const text = field('batch', 'transfers').value;
  const output = el('batch-total');
  try {
    const transfers = text.trim() ? parseBatch(text) : [];
    const total = transfers.reduce((sum, item) => sum + item.amount, 0n);
    output.textContent = 'Batch total: ' + eth(total);
  } catch (error) {
    output.textContent = error.message;
  }
}

export function appendRequests(requests, owner, signer, onAction) {
  for (const { id, request } of requests) {
    const incoming = request.payer === owner;
    const title = '#' + id + ' · ' + eth(request.amount) + ' · ' + REQUEST_STATUSES[Number(request.status)];
    const detail = incoming ? 'From ' + request.requester : 'Payer ' + request.payer;
    const item = listItem(title, detail);
    if (request.status === 0n && (incoming || request.requester === signer)) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = incoming ? 'Pay request' : 'Cancel request';
      button.onclick = () => onAction(incoming ? 'payPaymentRequest' : 'cancelPaymentRequest', id);
      item.append(button);
    }
    el(incoming ? 'incoming' : 'issued').append(item);
  }
}
