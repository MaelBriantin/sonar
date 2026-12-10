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
import type { Obstacles, Rect } from './placement';
import { ROLE_COLOR, techIcon, techRole } from '../tech';
import type { Service } from '../types/Service';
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
/** Size of the icon of what a service runs, before its name in the badge. */
const ICON_SIZE = 11;
const ICON_GAP = 5;
/** Pixels of the icon textures: sharp up to the deepest zoom. */
const ICON_RESOLUTION = 96;
const FONT = 'JetBrains Mono';
/** Pixels kept free around the map when it fits the screen. */
const SCREEN_MARGIN = 24;
/** Height of the middle of lowercase letters above the baseline, in ems. */
const X_MIDDLE = 0.27;
const LABEL_STYLE = new TextStyle({ fontFamily: FONT, fontSize: 12, fill: LABEL });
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
/** Points drift this far along their ring and back, on screen, each at its own pace. */
const FLOAT_PX = 3;
const FLOAT_MS = { min: 7000, spread: 5000 };
/** How long the view takes to bring a pinned star to its center, zooming out if its path needs it. */
const CENTER_MS = 600;
/** The flare a star gives off when its service is pinned. */
const FLARE_MS = 700;
const FLARE_REACH = 26;
/** Stars twinkle, each at its own pace between these periods. */
const TWINKLE_MS = { min: 1800, spread: 1800 };
const TWINKLE_DEPTH = 0.25;
/**
 * A star grows with how many services depend on it, so that the ones much relied on stand out.
 * Past `max` dependents it grows no more.
 */
const STAR_GROWTH = { perDependent: 0.25, max: 9 };
/** How long a lit link takes to draw itself; the links one step further start after it. */
const TRACE_MS = 250;
/** Each link down the path is this much fainter than the one before, down to a floor. */
const TRACE_FADE = 0.85;
const TRACE_FLOOR = 0.4;
/** On screen, the width of the links of the pinned service itself, then of the rest of its path. */
const TRACE_WIDTH = { near: 2, far: 1 };
/** Hovering a point of the path singles out the route to it: the rest of the path fades this far. */
const ROUTE_ASIDE = 0.12;
/**
 * A link of the path fades from where it starts to where it leads, down to this share of its
 * brightness, so that it shows which way it goes. Drawn in pieces: one stroke has one color.
 */
const TRACE_END = 0.3;
const TRACE_PIECES = 8;
/** How long a point the path reaches glows. */
const ARRIVAL_MS = 350;
const MIN_ZOOM = 0.5;
const MAX_ZOOM = 6;

/** A link of the path lit from the focused service, `level` steps away from it. */
interface Trace {
	from: Node;
	to: Node;
	level: number;
}

interface Point {
	node: Node;
	view: Container;
	badge: Container;
	/** Size of the badge, kept apart: a hidden container measures as empty. */
	size: { width: number; height: number };
	side: Side;
	/** How long after the map opens the point starts to fade in. */
	delay: number;
	/** Whether there is room for its badge at this zoom. */
	placed: boolean;
	/** Whether its badge went over to the other side of the point, out from under the open card. */
	flipped: boolean;
	halo: Sprite;
	/** How bright its halo is, before twinkling. */
	brightness: number;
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
	/** Where the badges of the tracked services are on screen, each time one moves. */
	onAnchors: (boxes: BadgeBox[]) => void;
}

export class SonarScene {
	private readonly world = new Container();
	private readonly rings = new Graphics();
	private readonly edges = new Graphics();
	private readonly selection = new Graphics();
	private readonly pointLayer = new Container();
	private readonly glow = createGlowTexture();
	/** One texture per icon, shared by the services that run the same thing. */
	private readonly icons = new Map<string, Texture>();
	private layout?: Layout;
	private points: Point[] = [];
	private readonly names = new Map<Container, string>();
	private hovered: string | null = null;
	private tracked: string[] = [];
	/** Where the open card is on screen: the badges it would hide move out from under it. */
	private covered: Rect | null = null;
	private pointed: string | null = null;
	private openedAt = 0;
	private readonly pointer = new Graphics();
	private selected: string | null = null;
	private flare: { name: string; at: number } | null = null;
	/** The view gliding to center a pinned star, from where it was, and to the zoom it ends at. */
	private glide: {
		name: string;
		from: { x: number; y: number; scale: number };
		scale: number;
		at: number;
	} | null = null;
	/** The path lit from the pinned service, each link with when it starts drawing itself. */
	private trace: { focus: Node; links: (Trace & { start: number })[] } | null = null;
	/** The time of the frame being drawn. */
	private now = 0;
	/**
	 * How long each point has drifted, by service: a point stops while hovered or while its card is
	 * open, so it stays still under the pointer and its card does not shake.
	 */
	private readonly drifted = new Map<string, number>();
	private fitScale = 1;
	private drag?: { x: number; y: number; worldX: number; worldY: number; moved: boolean };
	/** Whether the last press ended a drag: Pixi still reports it as a tap. */
	private dragged = false;
	private anchors: BadgeBox[] = [];
	/** The view the badges were last placed for: placing them again only matters once it moves. */
	private placedFor = '';

	private constructor(
		private readonly app: Application,
		private readonly options: SceneOptions
	) {
		this.world.addChild(this.rings, this.edges, this.selection, this.pointer, this.pointLayer);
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
		this.placedFor = '';
		this.openedAt = performance.now();
		this.fit();
	}

	select(name: string | null) {
		if (name && name !== this.selected) {
			const at = performance.now();
			this.flare = { name, at };
			const scale = this.world.scale.x;
			this.glide = {
				name,
				from: { x: this.world.x, y: this.world.y, scale },
				scale: this.framing(name, scale),
				at
			};
		}
		this.selected = name;
	}

	/** Singles out the point of service `name`, which the user points at outside the canvas. */
	point(name: string | null) {
		this.pointed = name;
	}

	/** The links and points on screen, for a card to keep in sight. */
	obstacles(): Obstacles {
		const scale = this.world.scale.x;
		const screen = (node: Node) => {
			const { x, y } = this.at(node);
			return { x: this.world.x + x * scale, y: this.world.y + y * scale };
		};
		return {
			links: (this.layout?.links ?? []).map(({ source, target }) => {
				const from = screen(source);
				const to = screen(target);
				return {
					source: source.service.name,
					target: target.service.name,
					x1: from.x,
					y1: from.y,
					x2: to.x,
					y2: to.y
				};
			}),
			points: this.points.map(({ node }) => screen(node))
		};
	}

	/** Follows the points of services `names` on screen, through `onAnchors`. */
	track(names: string[]) {
		this.tracked = names;
	}

	cover(rect: Rect | null) {
		this.covered = rect;
	}

	destroy() {
		this.layout?.simulation.stop();
		this.glow.destroy(true);
		for (const texture of this.icons.values()) texture.destroy(true);
		this.app.destroy(true, { children: true });
	}

	private createPoint(node: Node): Point {
		const name = node.service.name;
		const color = node.active ? ROLE_COLOR[techRole(node.service.tech)] : INACTIVE;
		const { side } = node;
		const { width, height } = node.badge;
		const view = new Container();

		const dependents = (this.layout?.links ?? []).filter(({ target }) => target === node).length;
		const star = 1 + STAR_GROWTH.perDependent * Math.sqrt(Math.min(dependents, STAR_GROWTH.max));
		const halo = new Sprite({ texture: this.glow, anchor: 0.5, tint: color });
		halo.width = halo.height = (node.active ? 44 : 28) * star;
		const brightness = node.active ? 0.55 : 0.3;
		halo.alpha = brightness;
		const core = new Graphics()
			.circle(0, 0, (node.active ? 3.5 : 2.5) * star)
			.fill({ color, alpha: 1 });

		const label = new Text({
			text: name,
			style: LABEL_STYLE,
			resolution: window.devicePixelRatio * 2
		});
		label.alpha = node.active ? 0.9 : 0.45;
		const icon = this.iconSprite(node.service.tech);
		if (icon) {
			icon.alpha = label.alpha;
			icon.position.set(BADGE_PADDING.x, (height - ICON_SIZE) / 2);
		}
		// Names are mostly lowercase, whose middle sits below the middle of their line: that middle
		// goes in the middle of the badge, in line with the icon.
		const { ascent } = CanvasTextMetrics.measureText(name, LABEL_STYLE).fontProperties;
		label.position.set(
			BADGE_PADDING.x + (icon ? ICON_SIZE + ICON_GAP : 0),
			height / 2 - (ascent - X_MIDDLE * LABEL_STYLE.fontSize)
		);
		const frame = new Graphics()
			.roundRect(0, 0, width, height, height / 2)
			.fill({ color: BADGE, alpha: node.active ? 0.85 : 0 })
			.stroke({ width: 1, color, alpha: node.active ? 0.35 : 0.3 });
		const badge = new Container();
		badge.addChild(frame, label);
		if (icon) badge.addChild(icon);
		badge.position.set(side === 'right' ? BADGE_GAP : -BADGE_GAP - width, -height / 2);

		const point: Point = {
			node,
			view,
			badge,
			size: { width, height },
			side,
			delay: (Math.hypot(node.x ?? 0, node.y ?? 0) / this.outerRadius()) * OPENING_SPREAD_MS,
			placed: true,
			flipped: false,
			halo,
			brightness
		};

		view.addChild(halo, core, badge);
		view.eventMode = 'static';
		view.cursor = 'pointer';
		// Not `badge.visible`: the badge of the hovered service hides behind its card, and losing the
		// pointer for that would close the card, show the badge again, and so on.
		view.hitArea = {
			contains: (x: number, y: number) =>
				Math.hypot(x, y) <= POINT_REACH ||
				(point.placed &&
					x >= badge.x &&
					x <= badge.x + width &&
					y >= badge.y &&
					y <= badge.y + height)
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
		return point;
	}

	private iconSprite(slug: string | null): Sprite | undefined {
		const icon = techIcon(slug);
		if (!icon) return undefined;
		let texture = this.icons.get(icon.slug);
		if (!texture) {
			texture = createIconTexture(icon.path);
			this.icons.set(icon.slug, texture);
		}
		const sprite = new Sprite({ texture, tint: LABEL });
		sprite.width = sprite.height = ICON_SIZE;
		return sprite;
	}

	private hover(name: string | null) {
		this.hovered = name;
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
		this.glide = null;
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
		this.glide = null;
		const anchor = this.world.toLocal(pointer);
		const scale = Math.min(
			this.fitScale * MAX_ZOOM,
			Math.max(this.fitScale * MIN_ZOOM, this.world.scale.x * Math.exp(-event.deltaY * 0.0015))
		);
		this.world.scale.set(scale);
		this.world.position.set(pointer.x - anchor.x * scale, pointer.y - anchor.y * scale);
	}

	/** Where `node` is drawn: drifting a little along its ring, on screen, and back. */
	private at(node: Node): { x: number; y: number } {
		const x = node.x ?? 0;
		const y = node.y ?? 0;
		const radius = Math.hypot(x, y);
		if (radius === 0) return { x, y };
		const seed = hash(node.service.name);
		const period = FLOAT_MS.min + (seed % 1000) * (FLOAT_MS.spread / 1000);
		const phase = ((seed >> 10) % 1000) / 1000;
		const time = this.drifted.get(node.service.name) ?? 0;
		const drift = (FLOAT_PX / this.world.scale.x) * Math.sin(2 * Math.PI * (time / period + phase));
		return { x: x - (y / radius) * drift, y: y + (x / radius) * drift };
	}

	/**
	 * The path from `focus`: down to what it depends on and on to what those depend on, up to what
	 * depends on it and on to what depends on those. Each point is reached once, by its shortest way.
	 */
	private traceFrom(focus: Node): Trace[] {
		const links = this.layout?.links ?? [];
		const traces: Trace[] = [];
		const reached = new Set<Node>([focus]);
		for (const down of [true, false]) {
			let current = [focus];
			for (let level = 1; current.length > 0; level++) {
				const next: Node[] = [];
				for (const from of current) {
					for (const { source, target } of links) {
						const [near, far] = down ? [source, target] : [target, source];
						if (near !== from || reached.has(far)) continue;
						reached.add(far);
						next.push(far);
						traces.push({ from, to: far, level });
					}
				}
				current = next;
			}
		}
		return traces;
	}

	/**
	 * The zoom that shows the whole path of `name` with it in the center: `scale` itself when the
	 * path fits, else zoomed out just enough, down to the least zoom.
	 */
	private framing(name: string, scale: number): number {
		const focus = this.points.find(({ node }) => node.service.name === name)?.node;
		if (!focus) return scale;
		const path = new Set([focus, ...this.traceFrom(focus).map(({ to }) => to)]);
		const { width, height } = this.app.screen;
		let fit = scale;
		for (const { node, size } of this.points) {
			if (!path.has(node)) continue;
			const dx = Math.abs((node.x ?? 0) - (focus.x ?? 0));
			const dy = Math.abs((node.y ?? 0) - (focus.y ?? 0));
			if (dx > 0) fit = Math.min(fit, (width / 2 - SCREEN_MARGIN - BADGE_GAP - size.width) / dx);
			if (dy > 0) fit = Math.min(fit, (height / 2 - SCREEN_MARGIN - size.height / 2) / dy);
		}
		return Math.max(fit, this.fitScale * MIN_ZOOM);
	}

	/** Moves the view on towards having `node` in its center, while a glide lasts. */
	private glideTo(node: Node | undefined) {
		if (!this.glide || !node) return;
		const progress = Math.min(1, (this.now - this.glide.at) / CENTER_MS);
		const eased = 1 - (1 - progress) ** 3;
		const { from } = this.glide;
		const scale = from.scale + (this.glide.scale - from.scale) * eased;
		this.world.scale.set(scale);
		const { x, y } = this.at(node);
		const { width, height } = this.app.screen;
		this.world.position.set(
			from.x + (width / 2 - x * scale - from.x) * eased,
			from.y + (height / 2 - y * scale - from.y) * eased
		);
		if (progress === 1) this.glide = null;
	}

	/** How bright a star is at this moment, against its usual brightness. */
	private twinkle(node: Node): number {
		const seed = hash(`${node.service.name}*`);
		const period = TWINKLE_MS.min + (seed % 1000) * (TWINKLE_MS.spread / 1000);
		const phase = ((seed >> 10) % 1000) / 1000;
		return 1 - (TWINKLE_DEPTH * (1 + Math.sin(2 * Math.PI * (this.now / period + phase)))) / 2;
	}

	/** The links of the lit path from the pinned service to `node`, if the path goes through it. */
	private routeTo(node: Node | undefined): Set<Trace> | null {
		const links = this.trace?.links ?? [];
		const toward = new Map(links.map((link) => [link.to, link]));
		let link = node && toward.get(node);
		if (!link) return null;
		const route = new Set<Trace>();
		for (; link; link = toward.get(link.from)) route.add(link);
		return route;
	}

	/**
	 * When each link of a new path starts drawing: the links the path on screen already shows stay
	 * as they are, and the others draw out from them, one step after another.
	 */
	private schedule(links: Trace[]): (Trace & { start: number })[] {
		const key = (a: Node, b: Node) => [a.service.name, b.service.name].sort().join(' ');
		const shown = new Set(
			(this.trace?.links ?? [])
				.filter(({ start }) => this.now - start >= TRACE_MS)
				.map(({ from, to }) => key(from, to))
		);
		/** How many links have to draw before the path reaches each point. */
		const steps = new Map<Node, number>();
		return links.map((link) => {
			const before = steps.get(link.from) ?? 0;
			if (shown.has(key(link.from, link.to))) {
				steps.set(link.to, before);
				return { ...link, start: -Infinity };
			}
			steps.set(link.to, before + 1);
			return { ...link, start: this.now + before * TRACE_MS };
		});
	}

	private line(source: Node, target: Node) {
		const from = this.at(source);
		const to = this.at(target);
		this.edges.moveTo(from.x, from.y).lineTo(to.x, to.y);
	}

	/** The rings, which a slow wave lights up from the center out. */
	/** The rings, faint orbits that tell how deep in the dependencies a service is. */
	private drawRings() {
		this.rings.clear();
		for (const radius of this.layout?.radii ?? []) {
			this.rings.circle(0, 0, radius);
		}
		this.rings.stroke({ width: 1 / this.world.scale.x, color: GRID, alpha: 0.08 });
	}

	private outerRadius(): number {
		return this.layout?.radii.at(-1) ?? RING_GAP;
	}

	/**
	 * Centers the whole stack in the screen, which also resets zoom and pan. Badges keep their size on
	 * screen, so each one bounds the zoom: it must fit between its point and the edge.
	 */
	private fit() {
		const { width, height } = this.app.screen;
		let scale = (Math.min(width, height) / 2 - SCREEN_MARGIN) / this.outerRadius();
		for (const { node, size } of this.points) {
			const x = Math.abs(node.x ?? 0);
			const y = Math.abs(node.y ?? 0);
			if (x > 0) scale = Math.min(scale, (width / 2 - SCREEN_MARGIN - BADGE_GAP - size.width) / x);
			if (y > 0) scale = Math.min(scale, (height / 2 - SCREEN_MARGIN - size.height / 2) / y);
		}
		// A window too small for the badges still shows the map, with badges going past its edges.
		this.fitScale = Math.max(scale, 0.05);
		this.world.position.set(width / 2, height / 2);
		this.world.scale.set(this.fitScale);
	}

	private draw() {
		if (!this.layout) return;
		const now = performance.now();
		// A hidden tab draws no frames: drifting on from there beats jumping ahead.
		const elapsed = Math.min(now - (this.now || now), 100);
		this.now = now;
		// A pinned service holds the focus: hovering another one lights up its badge, not its links.
		const hovered = this.selected === null ? this.hovered : null;
		for (const { node } of this.points) {
			const name = node.service.name;
			if (name === this.hovered || this.tracked.includes(name)) continue;
			this.drifted.set(name, (this.drifted.get(name) ?? 0) + elapsed);
		}
		const opened = this.now - this.openedAt;
		this.drawRings();
		this.edges.alpha = Math.min(
			1,
			Math.max(0, (opened - OPENING_SPREAD_MS - POINT_FADE_MS) / LINK_FADE_MS)
		);
		const find = (name: string | null) =>
			this.points.find(({ node }) => node.service.name === name)?.node;
		// Only a click focuses: hovering lights up the links of a point and leaves the rest alone, so
		// that sweeping over the map does not flash it.
		const focus = find(this.selected);
		const glanced = find(hovered);
		const pointed = find(this.pointed);
		this.glideTo(find(this.glide?.name ?? null));
		if (focus !== this.trace?.focus) {
			this.trace = focus ? { focus, links: this.schedule(this.traceFrom(focus)) } : null;
		}

		this.edges.clear();
		for (const { source, target } of this.layout.links) {
			if (source === focus || target === focus) continue;
			if (source === glanced || target === glanced) continue;
			this.line(source, target);
		}
		const line = 1 / this.world.scale.x;
		this.edges.stroke({ width: line, color: ACTIVE, alpha: focus ? 0.05 : 0.18 });
		if (glanced) {
			for (const { source, target } of this.layout.links) {
				if (source === glanced || target === glanced) this.line(source, target);
			}
			this.edges.stroke({ width: 1.5 * line, color: ACTIVE, alpha: 0.6 });
		}
		/** The points the path has reached, with how many steps away they are. */
		const reached = new Map<Node, number>();
		const arrivals: { node: Node; glow: number; alpha: number }[] = [];
		const route = this.routeTo(find(this.hovered));
		for (const link of this.trace?.links ?? []) {
			const { from, to, level, start } = link;
			const progress = Math.min(1, (this.now - start) / TRACE_MS);
			if (progress <= 0) continue;
			const near = level === 1;
			const faded = Math.max(TRACE_FLOOR, 0.7 * TRACE_FADE ** (level - 1));
			const onRoute = route?.has(link);
			const alpha = route ? (onRoute ? 1 : ROUTE_ASIDE) : faded;
			const width = (onRoute || near ? TRACE_WIDTH.near : TRACE_WIDTH.far) * line;
			const a = this.at(from);
			const b = this.at(to);
			const eased = 1 - (1 - progress) ** 3;
			const tip = { x: a.x + (b.x - a.x) * eased, y: a.y + (b.y - a.y) * eased };
			const along = (t: number) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
			for (let i = 0; i < TRACE_PIECES && i / TRACE_PIECES < eased; i++) {
				const pieceFrom = along(i / TRACE_PIECES);
				const pieceTo = along(Math.min(eased, (i + 1) / TRACE_PIECES));
				const fade = 1 - (1 - TRACE_END) * ((i + 0.5) / TRACE_PIECES);
				this.edges
					.moveTo(pieceFrom.x, pieceFrom.y)
					.lineTo(pieceTo.x, pieceTo.y)
					.stroke({ width, color: ACTIVE, alpha: alpha * fade });
			}
			if (progress < 1) {
				this.edges.circle(tip.x, tip.y, 2.5 * line).fill({ color: ACTIVE, alpha: 1 });
				continue;
			}
			reached.set(to, level);
			const glow = (this.now - start - TRACE_MS) / ARRIVAL_MS;
			if (glow < 1) arrivals.push({ node: to, glow, alpha });
		}
		if (focus && pointed) {
			this.line(focus, pointed);
			this.edges.stroke({ width: 3 * line, color: ACTIVE, alpha: 1 });
		}

		// Points and badges keep their size on screen: zooming spreads them instead of growing them.
		const unzoom = 1 / this.world.scale.x;
		this.placeBadges();
		for (const { node, view, badge, delay, placed, halo, brightness } of this.points) {
			if (node.active) halo.alpha = brightness * this.twinkle(node);
			const { x, y } = this.at(node);
			view.position.set(x, y);
			view.scale.set(unzoom);
			// Lit in full as the path reaches it: only links fade, so active and inactive stay apart.
			const lit =
				!focus ||
				node === focus ||
				node === pointed ||
				reached.has(node) ||
				node.service.name === this.hovered
					? 1
					: DIMMED;
			const shown = Math.min(1, Math.max(0, (opened - delay) / POINT_FADE_MS));
			view.alpha = lit * shown;
			// The card of the tracked service unfolds from its badge and takes its place.
			badge.visible = !this.tracked.includes(node.service.name) && placed;
		}

		this.selection.clear();
		const selected = find(this.selected);
		if (selected) {
			const { x, y } = this.at(selected);
			this.selection
				.circle(x, y, 11 * unzoom)
				.stroke({ width: 1.5 * unzoom, color: ACTIVE, alpha: 0.9 });
		}
		for (const { node, glow, alpha } of arrivals) {
			const { x, y } = this.at(node);
			this.selection
				.circle(x, y, (6 + 10 * glow) * unzoom)
				.stroke({ width: 1.5 * unzoom, color: ACTIVE, alpha: alpha * (1 - glow) });
		}
		const flared = find(this.flare?.name ?? null);
		const flare = this.flare && (this.now - this.flare.at) / FLARE_MS;
		if (flared && flare !== null && flare < 1) {
			const { x, y } = this.at(flared);
			const reach = 1 - (1 - flare) ** 3;
			const spike = (8 + FLARE_REACH * reach) * unzoom;
			this.selection
				.circle(x, y, (4 + (FLARE_REACH / 2) * reach) * unzoom)
				.fill({ color: ACTIVE, alpha: 0.25 * (1 - flare) })
				.moveTo(x - spike, y)
				.lineTo(x + spike, y)
				.moveTo(x, y - spike)
				.lineTo(x, y + spike)
				.stroke({ width: unzoom, color: ACTIVE, alpha: 0.8 * (1 - flare) });
		}
		this.pointer.clear();
		if (pointed) {
			const pulse = (14 + 3 * Math.sin(performance.now() / 150)) * unzoom;
			const { x, y } = this.at(pointed);
			this.pointer
				.circle(x, y, pulse)
				.fill({ color: ACTIVE, alpha: 0.12 })
				.stroke({ width: 2 * unzoom, color: ACTIVE, alpha: 0.95 });
		}
		this.moveAnchors(
			this.tracked.flatMap((name) => {
				const box = this.badgeBox(name);
				return box ? [box] : [];
			})
		);
	}

	/**
	 * Finds the badges there is room for at this zoom, as on a map: a badge that would cover one
	 * already placed stays hidden until zooming in makes room. Active services come first, from the
	 * center out. Hovering changes nothing here, or badges would come and go under the pointer.
	 */
	private placeBadges() {
		const cover = this.covered && Object.values(this.covered).join(',');
		const view = `${this.world.x},${this.world.y},${this.world.scale.x},${cover}`;
		if (view === this.placedFor) return;
		this.placedFor = view;
		const order = [...this.points].sort(
			(a, b) =>
				Number(b.node.active) - Number(a.node.active) ||
				a.node.ring - b.node.ring ||
				a.node.service.name.localeCompare(b.node.service.name)
		);
		const overlap = (a: Rect, b: Rect) =>
			a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
		const taken: BadgeBox[] = [];
		/** Badges under the open card, to move out from under it once the others have their place. */
		const covered: Point[] = [];
		for (const point of order) {
			this.flip(point, false);
			const box = this.screenBox(point);
			// The badge the card unfolds from stays where it is: the card takes its place.
			const tracked = this.tracked.includes(point.node.service.name);
			if (this.covered && !tracked && overlap(box, this.covered)) {
				point.placed = false;
				covered.push(point);
				continue;
			}
			point.placed = taken.every((other) => !overlap(box, other));
			if (point.placed) taken.push(box);
		}
		// Only into room nobody uses: no badge, no point, and out of the card.
		const scale = this.world.scale.x;
		const dots = this.points.map(({ node }) => {
			const { x, y } = this.at(node);
			const reach = 4;
			return {
				node,
				rect: {
					x: this.world.x + x * scale - reach,
					y: this.world.y + y * scale - reach,
					width: 2 * reach,
					height: 2 * reach
				}
			};
		});
		for (const point of covered) {
			this.flip(point, true);
			const box = this.screenBox(point);
			point.placed =
				!(this.covered && overlap(box, this.covered)) &&
				taken.every((other) => !overlap(box, other)) &&
				dots.every(({ node, rect }) => node === point.node || !overlap(box, rect));
			if (point.placed) taken.push(box);
			else this.flip(point, false);
		}
	}

	/** Puts the badge of `point` on the side of the point it was laid out on, or on the other one. */
	private flip(point: Point, flipped: boolean) {
		point.flipped = flipped;
		const { width, height } = point.size;
		const side = this.sideOf(point);
		point.badge.position.set(side === 'right' ? BADGE_GAP : -BADGE_GAP - width, -height / 2);
	}

	private sideOf({ side, flipped }: Point): Side {
		if (!flipped) return side;
		return side === 'right' ? 'left' : 'right';
	}

	/** Where the badge of `point` is on screen, shown or not. */
	private screenBox(point: Point): BadgeBox {
		const { node, badge, size } = point;
		const scale = this.world.scale.x;
		return {
			name: node.service.name,
			x: this.world.x + this.at(node).x * scale + badge.x,
			y: this.world.y + this.at(node).y * scale + badge.y,
			width: size.width,
			height: size.height,
			side: this.sideOf(point)
		};
	}

	private badgeBox(name: string | null): BadgeBox | null {
		const point = this.points.find(({ node }) => node.service.name === name);
		return point ? this.screenBox(point) : null;
	}

	private moveAnchors(boxes: BadgeBox[]) {
		const previous = this.anchors;
		const moved =
			boxes.length !== previous.length ||
			boxes.some((box, i) => {
				const before = previous[i];
				return (
					box.name !== before.name ||
					box.side !== before.side ||
					(['x', 'y', 'width', 'height'] as const).some(
						(key) => Math.abs(box[key] - before[key]) > 0.5
					)
				);
			});
		if (!moved) return;
		this.anchors = boxes;
		this.options.onAnchors(boxes);
	}
}

/** Size of the badge of `service`, known before any badge is drawn so the layout makes room for it. */
function badgeSize(service: Service): Size {
	const { width, height } = CanvasTextMetrics.measureText(service.name, LABEL_STYLE);
	const icon = techIcon(service.tech) ? ICON_SIZE + ICON_GAP : 0;
	return { width: width + icon + 2 * BADGE_PADDING.x, height: height + 2 * BADGE_PADDING.y };
}

/** A Simple Icons path, 24 units wide, drawn white so a tint gives it any color. */
function createIconTexture(path: string): Texture {
	const canvas = document.createElement('canvas');
	canvas.width = canvas.height = ICON_RESOLUTION;
	const context = canvas.getContext('2d')!;
	context.scale(ICON_RESOLUTION / 24, ICON_RESOLUTION / 24);
	context.fillStyle = '#ffffff';
	context.fill(new Path2D(path));
	return Texture.from(canvas);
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

/** A stable number for `text`, so each point keeps its own pace from one load to the next. */
function hash(text: string): number {
	let value = 0;
	for (const char of text) value = (Math.imul(value, 31) + char.charCodeAt(0)) >>> 0;
	return value;
}
