import { BADGE_GAP } from './layout';
import type { BadgeBox } from './scene';

export interface Rect {
	x: number;
	y: number;
	width: number;
	height: number;
}

/** A link on screen, between the services it joins. */
export interface Segment {
	source: string;
	target: string;
	x1: number;
	y1: number;
	x2: number;
	y2: number;
}

/** What a card should leave in sight, on screen. */
export interface Obstacles {
	links: Segment[];
	points: { x: number; y: number }[];
}

/** Where a card sits from its badge: the badge stays on one of its edges. */
export interface Offset {
	dx: number;
	dy: number;
}

const MARGIN = 16;
/**
 * What covering things costs: the point of the card's own service most of all, so that the card
 * leaves it in sight wherever it can, then its links.
 */
const COST = { ownPoint: 100_000, focusLink: 60, link: 6, point: 300 };
/**
 * Room a card leaves around the point of its service, for the star: less than the gap to its
 * badge, which the card unfolds from and may sit against.
 */
const CLEARANCE = 6;
/** Places tried along each edge, corners included. */
const STEPS = 8;

/** The card growing from the badge towards its side and down, as long as nothing is in the way. */
export function defaultOffset(anchor: BadgeBox, size: { width: number }): Offset {
	return { dx: anchor.side === 'right' ? 0 : anchor.width - size.width, dy: 0 };
}

/** Where a card of `size` at `offset` from `anchor` lands, kept on screen. */
export function cardRect(
	anchor: BadgeBox,
	offset: Offset,
	size: { width: number; height: number },
	screen: { width: number; height: number }
): Rect {
	return {
		x: clamp(anchor.x + offset.dx, MARGIN, screen.width - size.width - MARGIN),
		y: clamp(anchor.y + offset.dy, MARGIN, screen.height - size.height - MARGIN),
		...size
	};
}

/** Whether the card had to leave its badge to stay on screen. */
export function isShifted(
	anchor: BadgeBox,
	offset: Offset,
	size: { width: number; height: number },
	screen: { width: number; height: number }
): boolean {
	const rect = cardRect(anchor, offset, size, screen);
	return (
		Math.abs(rect.x - anchor.x - offset.dx) > 0.5 || Math.abs(rect.y - anchor.y - offset.dy) > 0.5
	);
}

/**
 * The place, along the badge's edges, from which the card of `service` hides the least: its own
 * links first, then the other links and points. Ties keep the default place, then the corners.
 */
export function placeCard(
	anchor: BadgeBox,
	size: { width: number; height: number },
	screen: { width: number; height: number },
	obstacles: Obstacles,
	service: string
): Offset {
	let best = defaultOffset(anchor, size);
	let lowest = Infinity;
	for (const offset of [best, ...candidates(anchor, size)]) {
		const rect = cardRect(anchor, offset, size, screen);
		let cost = 0;
		for (const link of obstacles.links) {
			const weight =
				link.source === service || link.target === service ? COST.focusLink : COST.link;
			cost += weight * clippedLength(link, rect);
		}
		for (const point of obstacles.points) if (contains(rect, point)) cost += COST.point;
		if (hides(rect, pointOf(anchor))) cost += COST.ownPoint;
		if (cost < lowest) {
			lowest = cost;
			best = offset;
		}
	}
	return best;
}

/**
 * Offsets that keep the badge against an edge of the card: corners first, then along each edge.
 * Then, for when none of those leaves the point in sight, the card right above or below the badge.
 */
function candidates(anchor: BadgeBox, size: { width: number; height: number }): Offset[] {
	const left = anchor.width - size.width;
	const top = anchor.height - size.height;
	const along = (end: number) =>
		Array.from({ length: STEPS - 1 }, (_, i) => (end * (i + 1)) / STEPS);
	return [
		{ dx: 0, dy: 0 },
		{ dx: left, dy: 0 },
		{ dx: 0, dy: top },
		{ dx: left, dy: top },
		...along(left).flatMap((dx) => [
			{ dx, dy: 0 },
			{ dx, dy: top }
		]),
		...along(top).flatMap((dy) => [
			{ dx: 0, dy },
			{ dx: left, dy }
		]),
		...[-size.height, anchor.height].flatMap((dy) =>
			[0, left, ...along(left)].map((dx) => ({ dx, dy }))
		)
	];
}

/** The point of the service of `anchor` on screen, beside its badge. */
export function pointOf(anchor: BadgeBox): { x: number; y: number } {
	return {
		x: anchor.side === 'right' ? anchor.x - BADGE_GAP : anchor.x + anchor.width + BADGE_GAP,
		y: anchor.y + anchor.height / 2
	};
}

/** Whether `rect` covers `point`, or comes too close to it to leave its star in sight. */
export function hides(rect: Rect, point: { x: number; y: number }): boolean {
	return contains(
		{
			x: rect.x - CLEARANCE,
			y: rect.y - CLEARANCE,
			width: rect.width + 2 * CLEARANCE,
			height: rect.height + 2 * CLEARANCE
		},
		point
	);
}

/** Where a box of `width` goes beside `point`, clear of it: after it, or before it. */
export function besides(point: { x: number; y: number }, width: number, after: boolean): number {
	return after ? point.x + CLEARANCE : point.x - CLEARANCE - width;
}

export function clamp(value: number, min: number, max: number) {
	return Math.max(min, Math.min(value, max));
}

function contains(rect: Rect, { x, y }: { x: number; y: number }) {
	return x >= rect.x && x <= rect.x + rect.width && y >= rect.y && y <= rect.y + rect.height;
}

/** Length of `segment` inside `rect` (Liang–Barsky clipping). */
function clippedLength(segment: Segment, rect: Rect) {
	const dx = segment.x2 - segment.x1;
	const dy = segment.y2 - segment.y1;
	let enter = 0;
	let exit = 1;
	const edges: [number, number][] = [
		[-dx, segment.x1 - rect.x],
		[dx, rect.x + rect.width - segment.x1],
		[-dy, segment.y1 - rect.y],
		[dy, rect.y + rect.height - segment.y1]
	];
	for (const [p, q] of edges) {
		if (p === 0) {
			if (q < 0) return 0;
			continue;
		}
		const t = q / p;
		if (p < 0) enter = Math.max(enter, t);
		else exit = Math.min(exit, t);
		if (enter > exit) return 0;
	}
	return (exit - enter) * Math.hypot(dx, dy);
}
