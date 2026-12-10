import {
	forceCollide,
	forceLink,
	forceManyBody,
	forceRadial,
	forceSimulation,
	type Simulation,
	type SimulationLinkDatum,
	type SimulationNodeDatum
} from 'd3-force';
import { isActive } from '../stack';
import type { Service } from '../types/Service';
import type { Stack } from '../types/Stack';

export const RING_GAP = 110;

export interface Node extends SimulationNodeDatum {
	service: Service;
	ring: number;
	active: boolean;
	/** Names of the services it depends on and of those depending on it, itself included. */
	neighbors: Set<string>;
	/** Where the settled layout puts it; `x` and `y` travel there from the center when the sonar opens. */
	home: { x: number; y: number };
}

export type Link = SimulationLinkDatum<Node> & { source: Node; target: Node };

export interface Layout {
	nodes: Node[];
	links: Link[];
	rings: number;
	simulation: Simulation<Node, Link>;
}

export function ringRadius(ring: number): number {
	return (ring + 0.5) * RING_GAP;
}

/**
 * Services nothing depends on and that depend on nothing go on an extra outer ring: they are not part
 * of the infrastructure the center stands for.
 */
export function createLayout(stack: Stack): Layout {
	const byName = new Map(stack.services.map((service) => [service.name, service]));
	const dependents = new Set(
		stack.services.flatMap((service) => service.depends_on.map((d) => d.service))
	);
	const depths = new Map<string, number>();
	const depth = (service: Service): number => {
		const known = depths.get(service.name);
		if (known !== undefined) return known;
		// Compose rejects dependency cycles, the guard only keeps a broken input from looping.
		depths.set(service.name, 0);
		const value = Math.max(
			0,
			...service.depends_on
				.map((d) => byName.get(d.service))
				.filter((s) => s !== undefined)
				.map((s) => depth(s) + 1)
		);
		depths.set(service.name, value);
		return value;
	};

	const isolated = (service: Service) =>
		service.depends_on.length === 0 && !dependents.has(service.name);
	const connected = stack.services.filter((service) => !isolated(service));
	const outerRing = Math.max(-1, ...connected.map(depth)) + 1;

	const nodes: Node[] = stack.services.map((service) => {
		const ring = isolated(service) ? outerRing : depth(service);
		const angle = Math.random() * 2 * Math.PI;
		return {
			service,
			ring,
			active: isActive(service),
			neighbors: new Set([service.name]),
			home: { x: 0, y: 0 },
			x: Math.cos(angle) * ringRadius(ring),
			y: Math.sin(angle) * ringRadius(ring)
		};
	});
	const nodeByName = new Map(nodes.map((node) => [node.service.name, node]));
	const links: Link[] = nodes.flatMap((node) =>
		node.service.depends_on.flatMap((d) => {
			const target = nodeByName.get(d.service);
			return target ? [{ source: node, target }] : [];
		})
	);
	for (const { source, target } of links) {
		source.neighbors.add(target.service.name);
		target.neighbors.add(source.service.name);
	}

	const simulation = forceSimulation(nodes)
		.force('radial', forceRadial<Node>((node) => ringRadius(node.ring)).strength(1))
		.force('link', forceLink<Node, Link>(links).strength(0.05))
		.force('charge', forceManyBody<Node>().strength(-80))
		.force('collide', forceCollide<Node>(34))
		.stop();
	// Settles the layout up front: points then reach it along a short, steady animation instead of
	// drifting for seconds under the forces.
	const ticks = Math.ceil(Math.log(simulation.alphaMin()) / Math.log(1 - simulation.alphaDecay()));
	simulation.tick(ticks);
	for (const node of nodes) {
		node.home = { x: node.x ?? 0, y: node.y ?? 0 };
		node.x = node.y = 0;
	}

	return { nodes, links, rings: outerRing + 1, simulation };
}
