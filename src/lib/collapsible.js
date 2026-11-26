/**
 * Collapsible settings cards. Each `.collapsible` section has a `.card-toggle` button.
 * A single toolbar button expands or collapses every section at once.
 */

export function initCollapsibles({ sections, toggleAllButton }) {
  const isOpen = (section) => section.classList.contains('is-open');

  function setOpen(section, open) {
    section.classList.toggle('is-open', open);
    section.querySelector('.card-toggle').setAttribute('aria-expanded', String(open));
  }

  function syncToggleAll() {
    const allOpen = sections.every(isOpen);
    toggleAllButton.textContent = allOpen ? 'Collapse all' : 'Expand all';
    toggleAllButton.setAttribute('aria-expanded', String(allOpen));
  }

  for (const section of sections) {
    setOpen(section, false);
    section.querySelector('.card-toggle').addEventListener('click', () => {
      setOpen(section, !isOpen(section));
      syncToggleAll();
    });
  }

  toggleAllButton.addEventListener('click', () => {
    const open = !sections.every(isOpen);
    sections.forEach((section) => setOpen(section, open));
    syncToggleAll();
  });

  syncToggleAll();
}
