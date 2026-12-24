'use client';

import { useEffect } from 'react';

/** The drawing of a component in the page's schemas section, copied into a route's fold */
function borrow(fold: HTMLDetailsElement) {
  const name = fold.dataset.schema;
  if (!name || fold.dataset.filled) return;
  const source = document.getElementById(`schema-${name}`)?.querySelector(':scope > .api-schema');
  if (!source) return;
  fold.querySelector(':scope > .api-fold-link')?.remove();
  fold.append(source.cloneNode(true));
  fold.dataset.filled = '1';
}

/**
 * What the folds of a tag's page do beyond `<details>`: a route's body, folded, shows the schema
 * the page draws once further down when it is opened, and a link to a schema opens the schema it
 * lands on (a browser scrolls to a closed `<details>` but leaves it closed).
 */
export function ApiFolds() {
  useEffect(() => {
    const onToggle = (event: Event) => {
      const fold = event.target;
      if (fold instanceof HTMLDetailsElement && fold.open) borrow(fold);
    };
    const onHash = () => {
      const id = decodeURIComponent(window.location.hash.slice(1));
      const target = id ? document.getElementById(id) : null;
      if (target instanceof HTMLDetailsElement) target.open = true;
    };
    // `toggle` does not bubble, so it is caught on its way down
    document.addEventListener('toggle', onToggle, true);
    window.addEventListener('hashchange', onHash);
    onHash();
    // A fold the browser opened before this script ran (a restored page, a link's target)
    for (const fold of document.querySelectorAll<HTMLDetailsElement>('details[data-schema][open]')) borrow(fold);
    return () => {
      document.removeEventListener('toggle', onToggle, true);
      window.removeEventListener('hashchange', onHash);
    };
  }, []);
  return null;
}
