// Adds and removes repeatable rows in the demo student profile.

// The server renders a blank row so changes also work without JavaScript.
for (const group of document.querySelectorAll('[data-profile-rows]')) {
  const rows = group.querySelector('tbody');
  const template = group.querySelector('template');
  const add = group.querySelector('[data-add-row]');
  add.hidden = false;
  for (const remove of rows.querySelectorAll('[data-remove-row]')) remove.hidden = false;

  add.addEventListener('click', () => {
    const row = template.content.firstElementChild.cloneNode(true);
    row.querySelector('[data-remove-row]').hidden = false;
    rows.append(row);
    row.querySelector('select').focus();
  });

  rows.addEventListener('click', event => {
    const remove = event.target.closest('[data-remove-row]');
    if (!remove) return;
    const row = remove.closest('tr');
    const next = row.nextElementSibling ?? row.previousElementSibling;
    row.remove();
    // Keep keyboard focus in the table, or move it to Add when the table is empty.
    (next?.querySelector('[data-remove-row]') ?? add).focus();
  });
}
