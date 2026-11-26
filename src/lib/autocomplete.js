import { fetchPlaceAutocomplete } from './places.js';

function escapeHtml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/**
 * Attaches Places Autocomplete to an address input. Picking a suggestion fills the
 * input and calls onSelect(pred). Typing again calls onManualEdit().
 */
export function attachAddressAutocomplete({ input, list, getApiKey, onSelect, onManualEdit }) {
  let timer = null;
  let requestSeq = 0;
  let sessionToken = crypto.randomUUID();
  let predictions = [];
  let activeIndex = -1;

  function closeList() {
    list.classList.add('hidden');
    list.innerHTML = '';
    predictions = [];
    activeIndex = -1;
  }

  function selectPrediction(pred) {
    input.value = pred.text;
    onSelect(pred);
    sessionToken = crypto.randomUUID();
    closeList();
  }

  function updateActiveItem() {
    list.querySelectorAll('.autocomplete-item').forEach((el, idx) => {
      el.classList.toggle('active', idx === activeIndex);
    });
  }

  input.addEventListener('keydown', (e) => {
    if (list.classList.contains('hidden') || predictions.length === 0) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      activeIndex = (activeIndex + 1) % predictions.length;
      updateActiveItem();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      activeIndex = activeIndex <= 0 ? predictions.length - 1 : activeIndex - 1;
      updateActiveItem();
    } else if (e.key === 'Enter' && activeIndex >= 0) {
      e.preventDefault();
      selectPrediction(predictions[activeIndex]);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      closeList();
    }
  });

  input.addEventListener('input', () => {
    onManualEdit?.();
    const query = input.value.trim();
    const apiKey = getApiKey();
    clearTimeout(timer);
    if (!apiKey || query.length < 3) {
      closeList();
      return;
    }
    const seq = ++requestSeq;
    timer = setTimeout(async () => {
      try {
        const found = await fetchPlaceAutocomplete({ apiKey, input: query, sessionToken });
        if (seq !== requestSeq) return;
        list.innerHTML = '';
        predictions = found;
        activeIndex = -1;
        if (found.length === 0) {
          closeList();
          return;
        }
        found.forEach((pred, idx) => {
          const item = document.createElement('div');
          item.className = 'autocomplete-item';
          item.dataset.idx = String(idx);
          item.setAttribute('role', 'option');
          item.innerHTML = `<strong>${escapeHtml(pred.mainText)}</strong>${
            pred.secondaryText ? `<small>${escapeHtml(pred.secondaryText)}</small>` : ''
          }`;
          item.addEventListener('mousedown', (e) => {
            e.preventDefault();
            selectPrediction(pred);
          });
          list.appendChild(item);
        });
        list.classList.remove('hidden');
      } catch (err) {
        if (seq !== requestSeq) return;
        predictions = [];
        activeIndex = -1;
        list.innerHTML = `<div class="autocomplete-error">${escapeHtml(
          err?.message || 'Address autocomplete unavailable'
        )}</div>`;
        list.classList.remove('hidden');
      }
    }, 280);
  });

  input.addEventListener('blur', () => setTimeout(closeList, 150));
}
