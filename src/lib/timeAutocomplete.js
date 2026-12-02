/**
 * Dropdown of arrival-time suggestions under a text input. getSuggestions(query) returns
 * [{ hhmm, label, recent }]; picking one fills the input with its label and calls onSelect(hhmm).
 */
export function attachTimeAutocomplete({ input, list, getSuggestions, onSelect }) {
  let items = [];
  let activeIndex = -1;

  function closeList() {
    list.classList.add('hidden');
    list.innerHTML = '';
    input.setAttribute('aria-expanded', 'false');
    items = [];
    activeIndex = -1;
  }

  function select(item) {
    input.value = item.label;
    closeList();
    onSelect?.(item.hhmm);
  }

  function updateActiveItem() {
    list.querySelectorAll('.autocomplete-item').forEach((el, idx) => {
      el.classList.toggle('active', idx === activeIndex);
      if (idx === activeIndex) el.scrollIntoView({ block: 'nearest' });
    });
  }

  function openList() {
    items = getSuggestions(input.value);
    activeIndex = -1;
    list.innerHTML = '';
    if (items.length === 0) {
      closeList();
      return;
    }
    for (const item of items) {
      const el = document.createElement('div');
      el.className = 'autocomplete-item';
      el.setAttribute('role', 'option');
      el.dataset.hhmm = item.hhmm;
      const label = document.createElement('span');
      label.textContent = item.label;
      el.append(label);
      if (item.recent) {
        const tag = document.createElement('small');
        tag.textContent = 'Recent';
        el.append(tag);
      }
      el.addEventListener('mousedown', (e) => {
        e.preventDefault();
        select(item);
      });
      list.appendChild(el);
    }
    list.classList.remove('hidden');
    input.setAttribute('aria-expanded', 'true');
  }

  input.addEventListener('focus', openList);
  input.addEventListener('input', openList);
  input.addEventListener('keydown', (e) => {
    if (list.classList.contains('hidden')) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        openList();
      }
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      activeIndex = (activeIndex + 1) % items.length;
      updateActiveItem();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      activeIndex = activeIndex <= 0 ? items.length - 1 : activeIndex - 1;
      updateActiveItem();
    } else if (e.key === 'Enter' && activeIndex >= 0) {
      e.preventDefault();
      select(items[activeIndex]);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      closeList();
    }
  });
  input.addEventListener('blur', () => setTimeout(closeList, 150));

  return { close: closeList };
}
