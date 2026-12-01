import { MAX_BATCH_SIZE } from './constants.js';
import { address, connectWallet, errorText, readAccount, readHistory } from './wallet.js';
import { matchesConnectedWallet, sendTransaction, transactionForms } from './transactions.js';
import {
  appendRequests, updateBatchTotal, appendHistory, el, field, renderAccount, resetAccountForms, setStatus, showHistoryError, updatePaymentAction,
} from './view.js';

el('max-batch-size').textContent = MAX_BATCH_SIZE;

const injected = window.ethereum;
let session;
let owner;
let account;
let latestBlock;
let nextHistoryEnd;
let revision = 0;

function setBusy(busy) {
  el('workspace').inert = busy;
  el('connection').inert = busy;
}

function disconnect(message) {
  revision++;
  session = null;
  account = null;
  setBusy(false);
  el('workspace').hidden = true;
  el('connection').hidden = false;
  el('network').textContent = 'Disconnected';
  setStatus(message);
}

async function runAction(action, onError = setStatus) {
  if (el('workspace').inert) return;
  const version = revision;
  setBusy(true);
  setStatus('');
  try {
    await action(version);
  } catch (error) {
    if (version === revision) onError(errorText(error));
  } finally {
    if (version === revision) setBusy(false);
  }
}

function bindAction(id, eventName, action) {
  el(id).addEventListener(eventName, event => {
    event.preventDefault();
    runAction(action);
  });
}

async function loadHistoryPage(version) {
  try {
    const page = await readHistory(session, owner, nextHistoryEnd, latestBlock);
    if (version !== revision) return;
    appendHistory(page, latestBlock);
    appendRequests(page.requests, owner, session.sender, actOnRequest);
    nextHistoryEnd = page.start - 1;
  } catch (error) {
    if (version === revision) showHistoryError(errorText(error));
  }
}

async function showAccount(nextOwner, version) {
  const snapshot = await readAccount(session, nextOwner);
  if (version !== revision) return;
  if (owner !== nextOwner || el('workspace').hidden) resetAccountForms(nextOwner);
  owner = nextOwner;
  account = snapshot.account;
  renderAccount(session, owner, snapshot);

  latestBlock = snapshot.block.number;
  nextHistoryEnd = latestBlock;
  for (const id of ['history', 'incoming', 'issued']) el(id).replaceChildren();
  await loadHistoryPage(version);
}

async function openWallet(version, requestAccess) {
  const active = await connectWallet(injected, field('connection', 'contract').value, requestAccess);
  if (version !== revision) return;
  session = active;
  el('network').textContent = 'Chain ID ' + active.chainId;
  await showAccount(active.sender, version);
}

function accountsChanged(accounts) {
  if (!session && accounts.length) return;
  disconnect(session ? 'Wallet account changed.' : 'Wallet disconnected.');
  if (accounts.length) return runAction(version => openWallet(version, false), disconnect);
}

async function refreshAfterConfirmation(hash, version) {
  const message = 'Transaction confirmed · ' + hash;
  setStatus(message);
  try {
    await showAccount(owner, version);
  } catch (error) {
    if (version === revision) {
      setStatus(message + '. Refresh the account to see the latest balance. ' + errorText(error));
    }
  }
}

function actOnRequest(method, id) {
  runAction(version => submitTransaction({ method, args: [id] }, version));
}

async function submitTransaction(call, version) {
  const active = session;
  const matches = await matchesConnectedWallet(injected, active);
  if (version !== revision) return;
  if (!matches) return disconnect('Your account or network changed. Reconnect your wallet.');

  setStatus('Confirm the transaction in your browser wallet.');
  const tx = await sendTransaction(active, call);
  if (version !== revision) return;
  setStatus('Waiting for transaction confirmation · ' + tx.hash);
  await tx.wait();
  if (version === revision) await refreshAfterConfirmation(tx.hash, version);
}

field('connection', 'contract').value = import.meta.env.VITE_WALLET_ADDRESS || '';
bindAction('connection', 'submit', version => openWallet(version, true));
el('disconnect').onclick = () => disconnect('Wallet disconnected from this app.');
injected?.on?.('accountsChanged', accountsChanged);
injected?.on?.('chainChanged', () => {
  field('connection', 'contract').value = '';
  disconnect('Network changed. Enter the contract address for the new network.');
});

bindAction('select-account', 'submit', version => showAccount(address(field('select-account', 'owner').value), version));
bindAction('my-account', 'click', version => showAccount(session.sender, version));
bindAction('refresh', 'click', version => showAccount(owner, version));
bindAction('older', 'click', loadHistoryPage);
field('batch', 'transfers').oninput = updateBatchTotal;
field('payment', 'action').onchange = () => updatePaymentAction(owner);

for (const [formId, prepare] of Object.entries(transactionForms)) {
  bindAction(formId, 'submit', version => {
    const input = new FormData(el(formId));
    return submitTransaction(prepare(input, owner, account), version);
  });
}
