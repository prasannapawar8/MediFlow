/**
 * Queue board motion: the shared `flip()` helper plus a short fade-out for patients who leave the
 * board entirely (completed). The leaving card is replaced by a non-interactive ghost at its old
 * position while the remaining cards slide into the gap, so nothing waits for the animation.
 */
import { flip, reducedMotion, EASE_OUT } from '../../core/motion.js';

const LEAVE_MS = 220;
const FLIP_MS = 380;
let unclipTimer;

/**
 * @param {HTMLElement} board  flip root containing every column
 * @param {Set<string>} nextKeys  tokens that will still be on the board after `mutate`
 * @param {() => void} mutate  re-renders the changed columns
 */
export function flipBoard(board, nextKeys, mutate) {
  if (reducedMotion()) {
    mutate();
    return;
  }

  const box = board.getBoundingClientRect();
  const leaving = [];
  board.querySelectorAll('[data-flip-key]').forEach((el) => {
    if (nextKeys.has(el.dataset.flipKey)) return;
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) return;
    leaving.push({ el: el.cloneNode(true), r });
  });

  // cards travel between columns: let them leave their column's clipping box while they move
  board.classList.add('is-flipping');
  clearTimeout(unclipTimer);
  unclipTimer = setTimeout(() => board.classList.remove('is-flipping'), FLIP_MS + 40);

  flip(board, mutate, { duration: FLIP_MS });

  leaving.forEach(({ el, r }) => {
    el.removeAttribute('data-flip-key');
    el.removeAttribute('data-token');
    el.querySelectorAll('[data-since]').forEach((n) => n.removeAttribute('data-since'));
    el.querySelectorAll('[data-focus], [id]').forEach((n) => {
      n.removeAttribute('data-focus');
      n.removeAttribute('id');
    });
    el.classList.remove('is-new');
    el.classList.add('queue-ghost');
    el.setAttribute('aria-hidden', 'true');
    el.inert = true;
    Object.assign(el.style, {
      left: `${r.left - box.left}px`,
      top: `${r.top - box.top}px`,
      width: `${r.width}px`,
      height: `${r.height}px`,
    });
    board.append(el);
    el.animate(
      [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'scale(0.96)' }],
      { duration: LEAVE_MS, easing: EASE_OUT, fill: 'forwards' },
    ).finished.then(() => el.remove(), () => el.remove());
  });
}
