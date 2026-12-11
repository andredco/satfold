// Show exact record bytes locally. Only public records offer a clipboard shortcut.
export function inspectRecord(title, data, { privateBackup = false } = {}) {
  const dialog = document.createElement('dialog');
  dialog.className = 'sf-record-dialog';
  const heading = document.createElement('h2');
  heading.id = 'satfold-record-title';
  heading.textContent = title;
  dialog.setAttribute('aria-labelledby', heading.id);
  const note = document.createElement('p');
  note.textContent = privateBackup
    ? 'Store the complete text in your private password manager or encrypted storage before continuing. Anyone with this key can use it.'
    : 'This is the exact record. You can select and copy its contents.';
  const body = document.createElement('textarea');
  body.readOnly = true;
  body.spellcheck = false;
  body.wrap = 'off';
  body.autocomplete = 'off';
  body.setAttribute('aria-label', title);
  body.value = typeof data === 'string'
    ? data
    : JSON.stringify(data, (_key, value) => typeof value === 'bigint' ? String(value) : value, 2);
  const actions = document.createElement('div');
  const status = document.createElement('p');
  status.setAttribute('role', 'status');
  function button(label, handler) {
    const element = document.createElement('button');
    element.type = 'button';
    element.textContent = label;
    element.onclick = handler;
    actions.append(element);
    return element;
  }
  const close = button('Close', () => dialog.close('cancel'));
  if (privateBackup) {
    button('I stored this key securely', () => dialog.close('stored'));
  } else {
    button('Copy record', async () => {
      try {
        await navigator.clipboard.writeText(body.value);
        status.textContent = 'Copied.';
      } catch {
        body.focus();
        body.select();
        status.textContent = 'Text selected. Use your device’s copy command.';
      }
    });
  }
  dialog.append(heading, note, body, actions, status);
  document.body.append(dialog);
  const onNavigate = () => dialog.close('cancel');
  window.addEventListener('hashchange', onNavigate);
  return new Promise(resolve => {
    dialog.addEventListener('close', () => {
      window.removeEventListener('hashchange', onNavigate);
      body.value = '';
      dialog.remove();
      resolve(dialog.returnValue === 'stored');
    }, { once: true });
    dialog.showModal();
    close.focus();
  });
}
