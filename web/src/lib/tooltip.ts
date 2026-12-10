import type { Attachment } from 'svelte/attachments';

/** How long the pointer rests on an element before its tooltip shows. */
const DELAY_MS = 400;
/** Moving on from one tooltip to the next within this long shows the next one at once. */
const CHAIN_MS = 300;
/** Room between the element and its tooltip, and between the tooltip and the edges of the window. */
const GAP = 6;

/** When a tooltip last went away, so that the next one need not wait. */
let hiddenAt = -Infinity;

/**
 * Shows `text` in a tooltip of our own under the element while the pointer rests on it. It is a
 * popover, so that it shows above the details too and no card clips it.
 */
export function tooltip(text: string): Attachment<HTMLElement> {
	return (node) => {
		const tip = document.createElement('div');
		tip.className = 'tooltip';
		tip.popover = 'manual';
		tip.textContent = text;
		document.body.append(tip);
		let timer: ReturnType<typeof setTimeout> | undefined;

		function show() {
			tip.showPopover();
			const anchor = node.getBoundingClientRect();
			const { width, height } = tip.getBoundingClientRect();
			const x = anchor.left + anchor.width / 2 - width / 2;
			const below = anchor.bottom + GAP;
			// Under the element, or over it when the window ends first.
			const y = below + height + GAP > innerHeight ? anchor.top - GAP - height : below;
			tip.style.left = `${Math.min(Math.max(x, GAP), innerWidth - width - GAP)}px`;
			tip.style.top = `${y}px`;
		}

		function enter() {
			clearTimeout(timer);
			const chained = performance.now() - hiddenAt < CHAIN_MS;
			timer = setTimeout(show, chained ? 0 : DELAY_MS);
		}

		function leave() {
			clearTimeout(timer);
			if (!tip.matches(':popover-open')) return;
			tip.hidePopover();
			hiddenAt = performance.now();
		}

		node.addEventListener('pointerenter', enter);
		node.addEventListener('pointerleave', leave);
		// A press hides it: a click, or a drag that would carry it along.
		node.addEventListener('pointerdown', leave);
		return () => {
			clearTimeout(timer);
			node.removeEventListener('pointerenter', enter);
			node.removeEventListener('pointerleave', leave);
			node.removeEventListener('pointerdown', leave);
			tip.remove();
		};
	};
}
