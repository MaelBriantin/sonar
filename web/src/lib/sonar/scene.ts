import {
	Application,
	CanvasTextMetrics,
	Container,
	Graphics,
	Sprite,
	Text,
	TextStyle,
	Texture,
	type FederatedPointerEvent
} from 'pixi.js';
import type { Stack } from '../types/Stack';
import {
	BADGE_GAP,
	createLayout,
	POINT_REACH,
	RING_GAP,
	type Layout,
	type Node,
	type Side,
	type Size
} from './layout';

const BACKGROUND = 0x05070d;
const GRID = 0x5b7fa6;
const ACTIVE = 0x7dd3fc;
const INACTIVE = 0x64748b;
const LABEL = 0xc8d3e6;
const BADGE = 0x0b1220;
const BADGE_PADDING = { x: 7, y: 3 };
const FONT = 'JetBrains Mono';
const LABEL_MARGIN = 120;
const LABEL_STYLE = new TextStyle({ fontFamily: FONT, fontSize: 11, fill: LABEL });
/** Opacity of what is not related to the service under focus. */
const DIMMED = 0.12;
/** Pixels the pointer may move during a click before it counts as a drag. */
const DRAG_THRESHOLD = 4;
/** When the map opens, points fade in from the center out: the outermost starts after this delay. */
const OPENING_SPREAD_MS = 700;
/** How long each point takes to fade in. */
const POINT_FADE_MS = 300;
/** How long links take to fade in, once every point is there. */
const LINK_FADE_MS = 400;
const MIN_ZOOM = 0.5;
const MAX_ZOOM = 6;

interface Point {
	node: Node;
	view: Container;
	badge: Container;
	/** Size of the badge, kept apart: a hidden container measures as empty. */
	size: { width: number; height: number };
	side: Side;
	/** How long after the map opens the point starts to fade in. */
	delay: number;
}

/** The badge of a service, on screen. */
export interface BadgeBox {
	name: string;
	x: number;
	y: number;
	width: number;
	height: number;
	side: Side;
}

export interface SceneOptions {
	onSelect: (name: string | null) => void;
	onHover: (name: string | null) => void;
	/** Where the badge of the tracked service is on screen, each time it moves. */
	onAnchor: (box: BadgeBox | null) => void;
}

export class SonarScene {
	private readonly world = new Container();
	private readonly grid = new Graphics();
	private readonly edges = new Graphics();
	private readonly selection = new Graphics();
	private readonly pointLayer = new Container();
	private readonly glow = createGlowTexture();
	private layout?: Layout;
	private points: Point[] = [];
	private readonly names = new Map<Container, string>();
	private hovered: string | null = null;
	private tracked: string | null = null;
	private pointed: string | null = null;
	private openedAt = 0;
	private readonly pointer = new Graphics();
	private selected: string | null = null;
	private fitScale = 1;
	private drag?: { x: number; y: number; worldX: number; worldY: number; moved: boolean };
	/** Whether the last press ended a drag: Pixi still reports it as a tap. */
	private dragged = false;
	private anchor: BadgeBox | null = null;

	private constructor(
		private readonly app: Application,
		private readonly options: SceneOptions
	) {
		this.world.addChild(this.grid, this.edges, this.selection, this.pointer, this.pointLayer);
		app.stage.addChild(this.world);
		app.renderer.on('resize', () => this.fit());
		app.ticker.add(() => this.draw());

		app.stage.eventMode = 'static';
		app.stage.hitArea = app.screen;
		app.stage.on('pointerdown', (event) => this.startDrag(event));
		app.stage.on('globalpointermove', (event) => this.moveDrag(event));
		app.stage.on('pointerup', () => this.endDrag());
		app.stage.on('pointerupoutside', () => this.endDrag());
		app.stage.on('pointertap', (event) => this.tap(event));
		app.canvas.addEventListener('wheel', (event) => this.zoom(event), { passive: false });
		app.canvas.addEventListener('pointerleave', () => this.hover(null));
	}

	static async create(host: HTMLElement, options: SceneOptions): Promise<SonarScene> {
		await document.fonts.load(`11px "${FONT}"`);
		const app = new Application();
		await app.init({
			resizeTo: host,
			background: BACKGROUND,
			antialias: true,
			resolution: window.devicePixelRatio,
			autoDensity: true
		});
		host.appendChild(app.canvas);
		return new SonarScene(app, options);
	}

	show(stack: Stack) {
		this.layout?.simulation.stop();
		this.names.clear();
		this.pointLayer.removeChildren().forEach((child) => child.destroy({ children: true }));

		this.layout = createLayout(stack, badgeSize);
		this.points = this.layout.nodes.map((node) => this.createPoint(node));
		this.openedAt = performance.now();
		this.drawGrid();
		this.fit();
	}

	select(name: string | null) {
		this.selected = name;
	}

	/** Singles out the point of service `name`, which the user points at outside the canvas. */
	point(name: string | null) {
		this.pointed = name;
	}

	/** Follows the point of service `name` on screen, through `onAnchor`. */
	track(name: string | null) {
		this.tracked = name;
	}

	destroy() {
		this.layout?.simulation.stop();
		this.glow.destroy(true);
		this.app.destroy(true, { children: true });
	}

	private createPoint(node: Node): Point {
		const name = node.service.name;
		const color = node.active ? ACTIVE : INACTIVE;
		const { side } = node;
		const { width, height } = node.badge;
		const view = new Container();

		const halo = new Sprite({ texture: this.glow, anchor: 0.5, tint: color });
		halo.width = halo.height = node.active ? 44 : 28;
		halo.alpha = node.active ? 0.55 : 0.3;
		const core = new Graphics().circle(0, 0, node.active ? 3.5 : 2.5).fill({ color, alpha: 1 });

		const label = new Text({
			text: name,
			style: LABEL_STYLE,
			resolution: window.devicePixelRatio * 2
		});
		label.alpha = node.active ? 0.9 : 0.45;
		label.position.set(BADGE_PADDING.x, BADGE_PADDING.y);
		const frame = new Graphics()
			.roundRect(0, 0, width, height, height / 2)
			.fill({ color: BADGE, alpha: node.active ? 0.85 : 0 })
			.stroke({ width: 1, color, alpha: node.active ? 0.35 : 0.3 });
		const badge = new Container();
		badge.addChild(frame, label);
		badge.position.set(side === 'right' ? BADGE_GAP : -BADGE_GAP - width, -height / 2);

		view.addChild(halo, core, badge);
		view.eventMode = 'static';
		view.cursor = 'pointer';
		view.hitArea = {
			contains: (x: number, y: number) =>
				Math.hypot(x, y) <= POINT_REACH ||
				(x >= badge.x && x <= badge.x + width && y >= badge.y && y <= badge.y + height)
		};
		// Pixi follows the pointer over the whole page: a point under the pinned card is no hover.
		view.on('pointerover', (event) => {
			if (event.nativeEvent.target === this.app.canvas) this.hover(name);
		});
		view.on('pointerout', () => {
			if (this.hovered === name) this.hover(null);
		});
		this.names.set(view, name);
		this.pointLayer.addChild(view);
		return {
			node,
			view,
			badge,
			size: { width, height },
			side,
			delay: (Math.hypot(node.x ?? 0, node.y ?? 0) / this.outerRadius()) * OPENING_SPREAD_MS
		};
	}

	private hover(name: string | null) {
		this.hovered = name;
		this.options.onHover(name);
	}

	private startDrag(event: FederatedPointerEvent) {
		const { x, y } = event.global;
		this.drag = { x, y, worldX: this.world.x, worldY: this.world.y, moved: false };
	}

	private moveDrag(event: FederatedPointerEvent) {
		if (!this.drag) return;
		const dx = event.global.x - this.drag.x;
		const dy = event.global.y - this.drag.y;
		if (!this.drag.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
		this.drag.moved = true;
		this.world.position.set(this.drag.worldX + dx, this.drag.worldY + dy);
	}

	private endDrag() {
		this.dragged = this.drag?.moved ?? false;
		this.drag = undefined;
	}

	/** A click on a point selects its service, a click elsewhere clears the selection. */
	private tap(event: FederatedPointerEvent) {
		if (this.dragged) return;
		const view = event.target instanceof Container ? event.target : null;
		this.options.onSelect((view && this.names.get(view)) ?? null);
	}

	/** Zooms around the pointer, so what is under it stays there. */
	private zoom(event: WheelEvent) {
		event.preventDefault();
		const bounds = this.app.canvas.getBoundingClientRect();
		const pointer = { x: event.clientX - bounds.left, y: event.clientY - bounds.top };
		const anchor = this.world.toLocal(pointer);
		const scale = Math.min(
			this.fitScale * MAX_ZOOM,
			Math.max(this.fitScale * MIN_ZOOM, this.world.scale.x * Math.exp(-event.deltaY * 0.0015))
		);
		this.world.scale.set(scale);
		this.world.position.set(pointer.x - anchor.x * scale, pointer.y - anchor.y * scale);
	}

	private drawGrid() {
		this.grid.clear();
		const radii = this.layout?.radii ?? [];
		const outer = this.outerRadius();
		for (const radius of radii) {
			this.grid.circle(0, 0, radius).stroke({ width: 1, color: GRID, alpha: 0.12 });
		}
		for (let i = 0; i < 12; i++) {
			const angle = (i / 12) * 2 * Math.PI;
			this.grid
				.moveTo(0, 0)
				.lineTo(Math.cos(angle) * outer, Math.sin(angle) * outer)
				.stroke({ width: 1, color: GRID, alpha: 0.05 });
		}
	}

	private outerRadius(): number {
		return this.layout?.radii.at(-1) ?? RING_GAP;
	}

	/** Centers the whole stack in the screen, which also resets zoom and pan. */
	private fit() {
		const { width, height } = this.app.screen;
		const radius = this.outerRadius() + LABEL_MARGIN;
		this.fitScale = Math.min(width, height) / (2 * radius);
		this.world.position.set(width / 2, height / 2);
		this.world.scale.set(this.fitScale);
	}

	private draw() {
		if (!this.layout) return;
		const opened = performance.now() - this.openedAt;
		this.edges.alpha = Math.min(
			1,
			Math.max(0, (opened - OPENING_SPREAD_MS - POINT_FADE_MS) / LINK_FADE_MS)
		);
		const find = (name: string | null) =>
			this.points.find(({ node }) => node.service.name === name)?.node;
		const focus = find(this.hovered ?? this.selected);
		const pointed = find(this.pointed);

		this.edges.clear();
		for (const { source, target } of this.layout.links) {
			if (source === focus || target === focus) continue;
			this.edges.moveTo(source.x ?? 0, source.y ?? 0).lineTo(target.x ?? 0, target.y ?? 0);
		}
		this.edges.stroke({ width: 1, color: ACTIVE, alpha: focus ? 0.05 : 0.18 });
		if (focus) {
			for (const { source, target } of this.layout.links) {
				if (source !== focus && target !== focus) continue;
				this.edges.moveTo(source.x ?? 0, source.y ?? 0).lineTo(target.x ?? 0, target.y ?? 0);
			}
			this.edges.stroke({ width: 1.5, color: ACTIVE, alpha: 0.7 });
		}
		if (focus && pointed) {
			this.edges
				.moveTo(focus.x ?? 0, focus.y ?? 0)
				.lineTo(pointed.x ?? 0, pointed.y ?? 0)
				.stroke({ width: 3, color: ACTIVE, alpha: 1 });
		}

		for (const { node, view, badge, delay } of this.points) {
			view.position.set(node.x ?? 0, node.y ?? 0);
			const related = !focus || focus.neighbors.has(node.service.name) || node === pointed;
			const shown = Math.min(1, Math.max(0, (opened - delay) / POINT_FADE_MS));
			view.alpha = (related ? 1 : DIMMED) * shown;
			// The card of the tracked service unfolds from its badge and takes its place.
			badge.visible = node.service.name !== this.tracked;
		}

		this.selection.clear();
		const selected = find(this.selected);
		if (selected) {
			this.selection
				.circle(selected.x ?? 0, selected.y ?? 0, 11)
				.stroke({ width: 1.5, color: ACTIVE, alpha: 0.9 });
		}
		this.pointer.clear();
		if (pointed) {
			const pulse = 14 + 3 * Math.sin(performance.now() / 150);
			this.pointer
				.circle(pointed.x ?? 0, pointed.y ?? 0, pulse)
				.fill({ color: ACTIVE, alpha: 0.12 })
				.stroke({ width: 2, color: ACTIVE, alpha: 0.95 });
		}
		this.moveAnchor(this.badgeBox(this.tracked));
	}

	private badgeBox(name: string | null): BadgeBox | null {
		const point = this.points.find(({ node }) => node.service.name === name);
		if (!point) return null;
		const { node, badge, size, side } = point;
		const corner = this.world.toGlobal({
			x: (node.x ?? 0) + badge.x,
			y: (node.y ?? 0) + badge.y
		});
		const scale = this.world.scale.x;
		return {
			name: node.service.name,
			x: corner.x,
			y: corner.y,
			width: size.width * scale,
			height: size.height * scale,
			side
		};
	}

	private moveAnchor(box: BadgeBox | null) {
		const previous = this.anchor;
		const moved =
			!box || !previous
				? box !== previous
				: box.name !== previous.name ||
					box.side !== previous.side ||
					(['x', 'y', 'width', 'height'] as const).some(
						(key) => Math.abs(box[key] - previous[key]) > 0.5
					);
		if (!moved) return;
		this.anchor = box;
		this.options.onAnchor(box);
	}
}

/** Size of the badge of service `name`, known before any badge is drawn so the layout makes room for it. */
function badgeSize(name: string): Size {
	const { width, height } = CanvasTextMetrics.measureText(name, LABEL_STYLE);
	return { width: width + 2 * BADGE_PADDING.x, height: height + 2 * BADGE_PADDING.y };
}

function createGlowTexture(): Texture {
	const size = 64;
	const canvas = document.createElement('canvas');
	canvas.width = canvas.height = size;
	const context = canvas.getContext('2d')!;
	const gradient = context.createRadialGradient(
		size / 2,
		size / 2,
		0,
		size / 2,
		size / 2,
		size / 2
	);
	gradient.addColorStop(0, 'rgba(255, 255, 255, 1)');
	gradient.addColorStop(0.25, 'rgba(255, 255, 255, 0.35)');
	gradient.addColorStop(1, 'rgba(255, 255, 255, 0)');
	context.fillStyle = gradient;
	context.fillRect(0, 0, size, size);
	return Texture.from(canvas);
}
