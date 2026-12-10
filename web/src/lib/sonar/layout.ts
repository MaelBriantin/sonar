import {
	forceLink,
	forceManyBody,
	forceSimulation,
	type Simulation,
	type SimulationLinkDatum,
	type SimulationNodeDatum
} from 'd3-force';
import type { Observed } from '../live';
import { isActive } from '../stack';
import type { Service } from '../types/Service';
import type { Stack } from '../types/Stack';

export const RING_GAP = 110;
/** How much farther a ring moves when its services do not fit on it. */
const RING_GROWTH = 30;
/** Rounds of growing crowded rings before the layout gives up and keeps some overlaps. */
const MAX_ROUNDS = 12;
/** Space between a point and its badge. */
export const BADGE_GAP = 9;
/** Radius around a point that catches the pointer, on top of its badge. */
export const POINT_REACH = 14;
/** Space kept between what two services take on screen. */
const BOX_MARGIN = 4;
const BOX_STRENGTH = 0.5;

/** Badges sit on the side of their point away from the center, so they never cover the inner rings. */
export type Side = 'left' | 'right';

export interface Size {
	width: number;
	height: number;
}

interface Box {
	left: number;
	right: number;
	top: number;
	bottom: number;
}

export interface Node extends SimulationNodeDatum {
	service: Service;
	ring: number;
	active: boolean;
	/** Names of the services it depends on and of those depending on it, itself included. */
	neighbors: Set<string>;
	badge: Size;
	side: Side;
}

export type Link = SimulationLinkDatum<Node> & {
	source: Node;
	target: Node;
	/** Seen in the traffic, the services talking without Compose linking them. */
	observed: boolean;
};

export interface Layout {
	nodes: Node[];
	links: Link[];
	/** Radius of each ring, from the center out. */
	radii: number[];
	simulation: Simulation<Node, Link>;
}

/**
 * Services nothing depends on and that depend on nothing go on an extra outer ring: they are not part
 * of the infrastructure the center stands for. A service seen calling another, without Compose
 * linking them, depends on it as far as the rings go; it draws them together less than a link
 * Compose declares, so that the rings keep their order.
 */
export function createLayout(
	stack: Stack,
	badgeSize: (service: Service) => Size,
	observed: Observed[]
): Layout {
	const byName = new Map(stack.services.map((service) => [service.name, service]));
	// What each service depends on: in Compose, or as seen in the traffic between services Compose
	// does not link either way.
	const declared = (a: string, b: string) =>
		byName.get(a)?.depends_on.some((d) => d.service === b) ||
		byName.get(b)?.depends_on.some((d) => d.service === a);
	const calls = new Map(
		stack.services.map((service) => [service.name, service.depends_on.map((d) => d.service)])
	);
	for (const [from, to] of observed) {
		if (from === to || !byName.has(to) || declared(from, to)) continue;
		calls.get(from)?.push(to);
	}
	const dependents = new Set([...calls.values()].flat());
	const depths = new Map<string, number>();
	const depth = (service: Service): number => {
		const known = depths.get(service.name);
		if (known !== undefined) return known;
		// Compose rejects dependency cycles, but two services may call each other: the guard keeps
		// them from looping.
		depths.set(service.name, 0);
		const value = Math.max(
			0,
			...(calls.get(service.name) ?? [])
				.map((name) => byName.get(name))
				.filter((s) => s !== undefined)
				.map((s) => depth(s) + 1)
		);
		depths.set(service.name, value);
		return value;
	};

	const isolated = (service: Service) =>
		(calls.get(service.name) ?? []).length === 0 && !dependents.has(service.name);
	const connected = stack.services.filter((service) => !isolated(service));
	const outerRing = Math.max(-1, ...connected.map(depth)) + 1;

	const nodes: Node[] = stack.services.map((service) => {
		return {
			service,
			ring: isolated(service) ? outerRing : depth(service),
			active: isActive(service),
			neighbors: new Set([service.name]),
			badge: badgeSize(service),
			side: 'right'
		};
	});
	const nodeByName = new Map(nodes.map((node) => [node.service.name, node]));
	const links: Link[] = nodes.flatMap((node) =>
		node.service.depends_on.flatMap((d) => {
			const target = nodeByName.get(d.service);
			return target ? [{ source: node, target, observed: false }] : [];
		})
	);
	for (const [from, to] of observed) {
		const source = nodeByName.get(from);
		const target = nodeByName.get(to);
		if (source && target && source !== target && !linked(links, source, target)) {
			links.push({ source, target, observed: true });
		}
	}
	for (const { source, target } of links) {
		source.neighbors.add(target.service.name);
		target.neighbors.add(source.service.name);
	}
	spread(nodes, links, outerRing + 1);

	const simulation = forceSimulation(nodes)
		.force(
			'link',
			forceLink<Node, Link>(links).strength(({ observed }) => (observed ? 0.02 : 0.05))
		)
		.force('charge', forceManyBody<Node>().strength(-80))
		.force('boxes', forceBoxes(nodes))
		.stop();

	// Settles the layout up front, so the map opens with points already in place. Points only slide
	// along their ring; a ring whose services still overlap moves out, and the rings beyond it too.
	const growth = new Array<number>(outerRing + 1).fill(0);
	let radii = ringRadii(growth);
	for (let round = 0; round < MAX_ROUNDS; round++) {
		settle(simulation, nodes, radii);
		const crowded = crowdedRings(nodes);
		if (crowded.size === 0) break;
		for (const ring of crowded) growth[ring] += RING_GROWTH;
		radii = ringRadii(growth);
	}

	return { nodes, links, radii, simulation };
}

/** Whether a link already ties `a` and `b`, either way. */
export function linked(links: Link[], a: Node, b: Node): boolean {
	return links.some(
		({ source, target }) => (source === a && target === b) || (source === b && target === a)
	);
}

/**
 * Places the services of each ring at even intervals around it, from the center out. Without
 * randomness, the forces then settle the same way at each load. Services sit in the order of the
 * services they depend on, so related ones start side by side, and each ring turns to keep them as
 * close as it can to their dependencies.
 */
function spread(nodes: Node[], links: Link[], rings: number) {
	const angles = new Map<Node, number>();
	for (let ring = 0; ring < rings; ring++) {
		const members = nodes.filter((node) => node.ring === ring);
		const wanted = new Map(
			members.map((node) => {
				const dependencies = links
					.filter(({ source }) => source === node)
					.map(({ target }) => angles.get(target) ?? 0);
				return [node, dependencies.length ? turn(circularMean(dependencies)) : null];
			})
		);
		members.sort(
			(a, b) =>
				(wanted.get(a) ?? 0) - (wanted.get(b) ?? 0) || a.service.name.localeCompare(b.service.name)
		);
		const slot = (2 * Math.PI) / members.length;
		const shifts = members.flatMap((node, i) => {
			const angle = wanted.get(node);
			return angle === null || angle === undefined ? [] : [angle - i * slot];
		});
		const offset = shifts.length ? circularMean(shifts) : -Math.PI / 2;
		members.forEach((node, i) => {
			const angle = offset + i * slot;
			angles.set(node, angle);
			node.x = Math.cos(angle) * RING_GAP;
			node.y = Math.sin(angle) * RING_GAP;
		});
	}
}

function circularMean(angles: number[]): number {
	const sin = angles.reduce((sum, angle) => sum + Math.sin(angle), 0);
	const cos = angles.reduce((sum, angle) => sum + Math.cos(angle), 0);
	return Math.atan2(sin, cos);
}

/** The same angle, between 0 and a full turn. */
function turn(angle: number): number {
	const full = 2 * Math.PI;
	return ((angle % full) + full) % full;
}

/** Rings sit `RING_GAP` apart, plus what each ring and those inside it had to grow. */
function ringRadii(growth: number[]): number[] {
	let grown = 0;
	return growth.map((extra, ring) => {
		grown += extra;
		return (ring + 0.5) * RING_GAP + grown;
	});
}

function settle(simulation: Simulation<Node, Link>, nodes: Node[], radii: number[]) {
	simulation.alpha(1);
	const ticks = Math.ceil(Math.log(simulation.alphaMin()) / Math.log(1 - simulation.alphaDecay()));
	for (let tick = 0; tick < ticks; tick++) {
		simulation.tick();
		for (const node of nodes) pin(node, radii[node.ring]);
	}
}

/** Puts `node` back on its ring at the same angle, and keeps only the part of its speed along it. */
function pin(node: Node, radius: number) {
	const x = node.x ?? 0;
	const y = node.y ?? 0;
	const length = Math.hypot(x, y) || 1;
	const [ux, uy] = [x / length, y / length];
	node.x = ux * radius;
	node.y = uy * radius;
	const outward = (node.vx ?? 0) * ux + (node.vy ?? 0) * uy;
	node.vx = (node.vx ?? 0) - outward * ux;
	node.vy = (node.vy ?? 0) - outward * uy;
}

/**
 * Rings that must grow so their services stop overlapping: the ring of both services, or the outer
 * one when they sit on different rings.
 */
function crowdedRings(nodes: Node[]): Set<number> {
	const crowded = new Set<number>();
	const boxes = nodes.map((node) => box(node));
	for (let i = 0; i < nodes.length; i++) {
		for (let j = i + 1; j < nodes.length; j++) {
			const { x, y } = overlap(boxes[i], boxes[j]);
			if (x > BOX_MARGIN && y > BOX_MARGIN) crowded.add(Math.max(nodes[i].ring, nodes[j].ring));
		}
	}
	return crowded;
}

/** What a service takes on screen: its point and its badge. */
function box(node: Node): Box {
	const { side } = node;
	const x = node.x ?? 0;
	const y = node.y ?? 0;
	const half = Math.max(POINT_REACH, node.badge.height / 2);
	const reach = BADGE_GAP + node.badge.width;
	return {
		left: side === 'left' ? x - reach : x - POINT_REACH,
		right: side === 'right' ? x + reach : x + POINT_REACH,
		top: y - half,
		bottom: y + half
	};
}

/** How far `a` and `b` overlap on each axis, margin included; no overlap if either is negative. */
function overlap(a: Box, b: Box) {
	return {
		x: Math.min(a.right, b.right) - Math.max(a.left, b.left) + BOX_MARGIN,
		y: Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) + BOX_MARGIN
	};
}

/** Pushes apart services whose points or badges overlap, along the axis they overlap the least. */
function forceBoxes(nodes: Node[]) {
	return () => {
		for (const node of nodes) node.side = (node.x ?? 0) < 0 ? 'left' : 'right';
		const boxes = nodes.map((node) => box(node));
		for (let i = 0; i < nodes.length; i++) {
			for (let j = i + 1; j < nodes.length; j++) {
				const { x, y } = overlap(boxes[i], boxes[j]);
				if (x <= 0 || y <= 0) continue;
				const [a, b] = [nodes[i], nodes[j]];
				if (x < y) {
					const push =
						(x / 2) *
						BOX_STRENGTH *
						direction(boxes[i].left + boxes[i].right, boxes[j].left + boxes[j].right, i);
					a.vx = (a.vx ?? 0) + push;
					b.vx = (b.vx ?? 0) - push;
				} else {
					const push = (y / 2) * BOX_STRENGTH * direction(boxes[i].top, boxes[j].top, i);
					a.vy = (a.vy ?? 0) + push;
					b.vy = (b.vy ?? 0) - push;
				}
			}
		}
	};
}

/** Which way to push the first of two boxes away from the second; `tie` breaks exact ties. */
function direction(first: number, second: number, tie: number): number {
	if (first === second) return tie % 2 === 0 ? 1 : -1;
	return first > second ? 1 : -1;
}
