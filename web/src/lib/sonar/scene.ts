import {
	Application,
	CanvasTextMetrics,
	Container,
	Graphics,
	Sprite,
	Text,
	TextStyle,
	Texture,
	type ColorSource,
	type FederatedPointerEvent
} from 'pixi.js';
import type { Obstacles, Rect } from './placement';
import { CONDITION_COLOR, conditionOf, isHollow, type LiveView, type Observed } from '../live';
import type { Flow } from '../types/Flow';
import { techIcon } from '../tech';
import type { Service } from '../types/Service';
import type { Stack } from '../types/Stack';
import {
	BADGE_GAP,
	createLayout,
	linked,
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
/** How much of its glow a hollow star keeps when its service stopped on a failure, to be seen. */
const FAILED_GLOW = 0.5;
/** The ring a star gives off once, when what its containers are doing changes. */
const CHANGE_MS = 900;
const CHANGE_REACH = 18;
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
/** How long the view takes to bring a pinned star to its center, zooming out if its path needs it. */
const CENTER_MS = 600;
/** How long a badge takes to go over to the other side of its point. */
const CROSS_MS = 250;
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
/** How long a lit link takes to draw itself. */
const TRACE_MS = 250;
/** The links of the pinned service, as bright and as wide on screen as this. */
const TRACE = { alpha: 0.7, width: 2 };
/**
 * Each level further down a chain draws once the one before has arrived, paler and thinner than
 * it, so that the eye reads the neighbors first. Stars it reaches light up as much, down to `lit`.
 */
const LEVEL = { fade: 0.7, thin: 0.85, lit: 0.45 };
/**
 * The traffic between two services runs along their link as a flow: the link lights up with the
 * bytes going over it, and waves of light run down it from the service that calls to the one it
 * calls, closer together as more goes. Sizes are on screen.
 */
const FLOW = {
	/** Pixels a second the waves run at. */
	speed: 90,
	/** Pixels between two waves, from a trickle to a flood. */
	spacing: { calm: 220, busy: 60 },
	/** Pixels of the pieces the link is drawn in, each as bright as the waves are there. */
	step: 4,
	/** How long the light of a link takes to follow a change of traffic. */
	easeMs: 600,
	color: 0x7dd3fc,
	/** On a link seen in the traffic only. */
	observed: 0xc4b5fd
};
/** The links seen in the traffic only, dashed: pixels of each dash and of each gap, on screen. */
const OBSERVED = { color: 0xc4b5fd, dash: 3, gap: 4 };
/** How much light `bytes` a second give, from 0 to 1: about 1 for 10 MB a second. */
function flowLevel(bytes: number): number {
	return Math.min(1, Math.log2(1 + bytes / 1024) / 13);
}
/** How much more of its glow a star gives off, at most, with the traffic through it. */
const BUSY_GLOW = { alpha: 1.2, size: 0.5 };

/** The traffic from one service to another, flowing along their link. */
interface Stream {
	from: Node;
	to: Node;
	/** How much light the traffic gives, now and as it was last told. */
	level: number;
	target: number;
	/** How far the waves have run, in waves. */
	phase: number;
}
/** How long a neighbor glows as its link reaches it. */
const ARRIVAL_MS = 350;
const MIN_ZOOM = 0.5;
const MAX_ZOOM = 6;

/** A link of the pinned service, from it to the service at its other end. */
interface Trace {
	from: Node;
	to: Node;
	observed: boolean;
	/** How many links away from the pinned service it ends: 1 for its neighbors. */
	depth: number;
}

/** Which chains of the pinned service light up: what it depends on, what depends on it. */
export interface Chain {
	down: boolean;
	up: boolean;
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
	/** Where its badge set off from when it last went over to the other side, and when. */
	crossing: { from: number; at: number } | null;
	halo: Sprite;
	core: Graphics;
	/** The star of a service that runs nothing: hollow, an outline in place of its core. */
	shell: Graphics;
	/** The border of its badge, in the color of how its service stands. */
	outline: Graphics;
	/** Radius of its core, on screen. */
	radius: number;
	/** How bright its halo is, before twinkling. */
	brightness: number;
	/** The scale of its halo, at its usual size. */
	haloScale: number;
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
	/** Rings around the stars whose containers call for attention. */
	private readonly signals = new Graphics();
	/** The flows along the links, of the traffic between services. */
	private readonly traffic = new Graphics();
	private readonly streams = new Map<string, Stream>();
	/** How busy each star is with the traffic leaving, reaching or going through it, from 0 to 1. */
	private readonly busy = new Map<Node, number>();
	/** The time of the frame before, for the flows to move on from there. */
	private before = 0;
	/** The services the legend singles out, the rest of the map dimmed. */
	private highlighted: Set<string> | null = null;
	/** What Docker says of the containers, once the live feed has spoken. */
	private live: LiveView | null = null;
	/** When what the containers of each service do last changed, and the color it changed to. */
	private readonly changes = new Map<string, { at: number; color: ColorSource }>();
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
	private chain: Chain = { down: true, up: false };
	/** The time of the frame being drawn. */
	private now = 0;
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
		this.world.addChild(
			this.rings,
			this.edges,
			this.traffic,
			this.signals,
			this.selection,
			this.pointer,
			this.pointLayer
		);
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

	/** Lays out `stack`, its services drawn together by their links: those of `observed` included. */
	show(stack: Stack, observed: Observed[]) {
		this.layout?.simulation.stop();
		this.names.clear();
		this.pointLayer.removeChildren().forEach((child) => child.destroy({ children: true }));

		this.layout = createLayout(stack, badgeSize, observed);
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

	/**
	 * Links the services of `observed` that talk without a link between them, where they are: the
	 * map lays them out together from the next load on, not under the eyes of who looks at it.
	 */
	observe(observed: Observed[]) {
		if (!this.layout) return;
		const find = (name: string) => this.points.find(({ node }) => node.service.name === name)?.node;
		for (const [from, to] of observed) {
			const source = find(from);
			const target = find(to);
			if (!source || !target || source === target || linked(this.layout.links, source, target)) {
				continue;
			}
			this.layout.links.push({ source, target, observed: true });
			source.neighbors.add(target.service.name);
			target.neighbors.add(source.service.name);
		}
	}

	/** Sets the traffic between services from what went over the last second. */
	showFlows(flows: Flow[]) {
		for (const stream of this.streams.values()) stream.target = 0;
		const find = (name: string) => this.points.find(({ node }) => node.service.name === name)?.node;
		for (const flow of flows) {
			const from = find(flow.from);
			const to = find(flow.to);
			if (!from || !to || from === to) continue;
			const key = `${flow.from} ${flow.to}`;
			const stream = this.streams.get(key) ?? {
				from,
				to,
				level: 0,
				target: 0,
				phase: 0
			};
			stream.target = flowLevel(flow.sent + flow.received);
			this.streams.set(key, stream);
		}
	}

	/** Singles out services `names`, dimming the rest of the map, or none. */
	highlight(names: string[] | null) {
		this.highlighted = names && new Set(names);
	}

	/**
	 * Shows what the containers are doing: a star whose service runs nothing goes out, and one
	 * whose service calls for attention gets a ring. A star whose service changed flares once.
	 */
	showLive(view: LiveView) {
		const before = this.live?.available ? this.live.services : null;
		this.live = view;
		if (!before || !view.available) return;
		for (const [name, state] of view.services) {
			const was = before.get(name);
			if (
				was?.status === state.status &&
				was.health === state.health &&
				was.running === state.running
			) {
				continue;
			}
			const condition = conditionOf(view, name, true) ?? 'stopped';
			const color = CONDITION_COLOR[condition];
			this.changes.set(name, { at: this.now, color });
		}
	}

	/** The color of how the service of `node` stands, as its star shows it. */
	private colorOf(node: Node): ColorSource {
		const condition = conditionOf(this.live, node.service.name, node.active);
		return condition ? CONDITION_COLOR[condition] : INACTIVE;
	}

	destroy() {
		this.layout?.simulation.stop();
		this.glow.destroy(true);
		for (const texture of this.icons.values()) texture.destroy(true);
		this.app.destroy(true, { children: true });
	}

	private createPoint(node: Node): Point {
		const name = node.service.name;
		// White, to be tinted at each frame in the color of how its service stands.
		const color = 0xffffff;
		const { side } = node;
		const { width, height } = node.badge;
		const view = new Container();

		const dependents = (this.layout?.links ?? []).filter(({ target }) => target === node).length;
		const star = 1 + STAR_GROWTH.perDependent * Math.sqrt(Math.min(dependents, STAR_GROWTH.max));
		const halo = new Sprite({ texture: this.glow, anchor: 0.5, tint: color });
		halo.width = halo.height = (node.active ? 44 : 28) * star;
		const brightness = node.active ? 0.55 : 0.3;
		halo.alpha = brightness;
		const radius = (node.active ? 3.5 : 2.5) * star;
		const core = new Graphics().circle(0, 0, radius).fill({ color, alpha: 1 });
		// Filled with the sky, so that links stop at its edge. Tinting darkens that fill a little more,
		// too little to be seen.
		const shell = new Graphics()
			.circle(0, 0, radius)
			.fill({ color: BACKGROUND, alpha: 1 })
			.stroke({ width: 1.5, color, alpha: 1 });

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
			.fill({ color: BADGE, alpha: node.active ? 0.85 : 0 });
		const outline = new Graphics()
			.roundRect(0, 0, width, height, height / 2)
			.stroke({ width: 1, color, alpha: 1 });
		const badge = new Container();
		badge.addChild(frame, outline, label);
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
			crossing: null,
			halo,
			core,
			shell,
			outline,
			radius,
			brightness,
			haloScale: halo.scale.x
		};

		view.addChild(halo, core, shell, badge);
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

	/** Where `node` is drawn: stars stay where they are. */
	private at(node: Node): { x: number; y: number } {
		return { x: node.x ?? 0, y: node.y ?? 0 };
	}

	/** The links of `focus`, from it to its neighbors: further on, the map turns into a tangle. */
	/**
	 * The links of the chains of `focus` that `chain` asks for, level by level: down to the services
	 * that depend on nothing, up to those nothing depends on. A service sits at the level it is
	 * reached first, and each link leads one level further.
	 */
	private traceFrom(focus: Node): Trace[] {
		const links = this.layout?.links ?? [];
		const traces: Trace[] = [];
		for (const way of ['down', 'up'] as const) {
			if (!this.chain[way]) continue;
			const depths = new Map<Node, number>([[focus, 0]]);
			let level = [focus];
			for (let depth = 1; level.length > 0; depth++) {
				const next: Node[] = [];
				for (const { source, target, observed } of links) {
					const [from, to] = way === 'down' ? [source, target] : [target, source];
					if (!level.includes(from)) continue;
					const known = depths.get(to);
					if (known !== undefined && known < depth) continue;
					if (known === undefined) {
						depths.set(to, depth);
						next.push(to);
					}
					traces.push({ from, to, observed, depth });
				}
				level = next;
			}
		}
		return traces;
	}

	/** Lights up the chains of the pinned service that `chain` asks for, the others going out. */
	showChain(chain: Chain) {
		this.chain = chain;
		if (this.trace) {
			const { focus } = this.trace;
			this.trace = { focus, links: this.schedule(this.traceFrom(focus)) };
		}
	}

	/**
	 * The zoom that shows `name` and all its neighbors with it in the center: `scale` itself when
	 * they fit, else zoomed out just enough, down to the least zoom.
	 */
	private framing(name: string, scale: number): number {
		const focus = this.points.find(({ node }) => node.service.name === name)?.node;
		if (!focus) return scale;
		// Its neighbors only: a whole chain would zoom the map out too far to read it.
		const neighbors = this.traceFrom(focus).filter(({ depth }) => depth === 1);
		const path = new Set([focus, ...neighbors.map(({ to }) => to)]);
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

	/**
	 * When each link of the newly pinned service starts drawing: the links on screen already stay as
	 * they are, as when moving on to a neighbor, and the others draw out now.
	 */
	private schedule(links: Trace[]): (Trace & { start: number })[] {
		const key = (a: Node, b: Node) => [a.service.name, b.service.name].sort().join(' ');
		const shown = new Set(
			(this.trace?.links ?? [])
				.filter(({ start }) => this.now - start >= TRACE_MS)
				.map(({ from, to }) => key(from, to))
		);
		return links.map((link) => ({
			...link,
			start: shown.has(key(link.from, link.to)) ? -Infinity : this.now + (link.depth - 1) * TRACE_MS
		}));
	}

	/**
	 * Lights up the links with their traffic, its waves running on from the frame before: those of
	 * the pinned service in full, the others dimmed, as its links are. Sets how busy each star is.
	 */
	private drawTraffic(focus: Node | undefined, alpha: number) {
		const elapsed = Math.min(1000, this.now - this.before);
		const ease = 1 - Math.exp(-elapsed / FLOW.easeMs);
		const scale = this.world.scale.x;
		this.traffic.clear();
		this.busy.clear();
		for (const [key, stream] of this.streams) {
			stream.level += (stream.target - stream.level) * ease;
			if (stream.target === 0 && stream.level < 0.005) {
				this.streams.delete(key);
				continue;
			}
			const { from, to, level } = stream;
			for (const node of [from, to]) {
				this.busy.set(node, Math.min(1, (this.busy.get(node) ?? 0) + level));
			}
			const spacing = FLOW.spacing.calm + (FLOW.spacing.busy - FLOW.spacing.calm) * level;
			stream.phase += ((elapsed / 1000) * FLOW.speed) / spacing;
			const lit =
				alpha *
				(focus && focus !== from && focus !== to ? DIMMED : 1) *
				(this.highlighted &&
				!this.highlighted.has(from.service.name) &&
				!this.highlighted.has(to.service.name)
					? DIMMED
					: 1);
			const a = this.at(from);
			const b = this.at(to);
			const length = Math.hypot(b.x - a.x, b.y - a.y) * scale;
			const pieces = Math.max(1, Math.round(length / FLOW.step));
			const declared = (this.layout?.links ?? []).some(
				({ source, target, observed }) =>
					!observed && ((source === from && target === to) || (source === to && target === from))
			);
			const color = declared ? FLOW.color : FLOW.observed;
			const width = (1 + 1.5 * level) / scale;
			// Light traffic still shows, and fades out to nothing as it stops.
			const shown = Math.min(1, 8 * level) * (0.35 + 0.65 * level);
			for (let piece = 0; piece < pieces; piece++) {
				const start = piece / pieces;
				const end = (piece + 1) / pieces;
				// Soft crests, one every `spacing` pixels, running from `from` to `to`.
				const wave = (start * length) / spacing - stream.phase;
				const crest = (0.5 + 0.5 * Math.cos(2 * Math.PI * wave)) ** 4;
				this.traffic
					.moveTo(a.x + (b.x - a.x) * start, a.y + (b.y - a.y) * start)
					.lineTo(a.x + (b.x - a.x) * end, a.y + (b.y - a.y) * end)
					.stroke({ width, color, alpha: lit * shown * (0.25 + 0.75 * crest) });
			}
		}
		this.before = this.now;
	}

	/** The link from `source` to `target`, dashed when it was only seen in the traffic. */
	private line(source: Node, target: Node, dashed = false) {
		const from = this.at(source);
		const to = this.at(target);
		if (!dashed) {
			this.edges.moveTo(from.x, from.y).lineTo(to.x, to.y);
			return;
		}
		const length = Math.hypot(to.x - from.x, to.y - from.y);
		const scale = this.world.scale.x;
		const period = (OBSERVED.dash + OBSERVED.gap) / scale;
		for (let at = 0; at < length; at += period) {
			const end = Math.min(length, at + OBSERVED.dash / scale);
			this.edges
				.moveTo(from.x + ((to.x - from.x) * at) / length, from.y + ((to.y - from.y) * at) / length)
				.lineTo(
					from.x + ((to.x - from.x) * end) / length,
					from.y + ((to.y - from.y) * end) / length
				);
		}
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
		this.now = performance.now();
		// A pinned service holds the focus: hovering another one lights up its badge, not its links.
		const hovered = this.selected === null ? this.hovered : null;
		const opened = this.now - this.openedAt;
		this.drawRings();
		this.edges.alpha =
			Math.min(1, Math.max(0, (opened - OPENING_SPREAD_MS - POINT_FADE_MS) / LINK_FADE_MS)) *
			(this.highlighted && !this.selected ? DIMMED : 1);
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
		const line = 1 / this.world.scale.x;
		// The links Compose declares, then those only seen in the traffic, each kind in its color.
		for (const kind of [false, true]) {
			const color = kind ? OBSERVED.color : ACTIVE;
			for (const { source, target, observed } of this.layout.links) {
				if (observed !== kind) continue;
				if (source === focus || target === focus) continue;
				if (source === glanced || target === glanced) continue;
				this.line(source, target, observed);
			}
			this.edges.stroke({ width: line, color, alpha: focus ? 0.05 : 0.18 });
			if (glanced) {
				for (const { source, target, observed } of this.layout.links) {
					if (observed !== kind) continue;
					if (source === glanced || target === glanced) this.line(source, target, observed);
				}
				this.edges.stroke({ width: 1.5 * line, color, alpha: 0.6 });
			}
		}
		/** The services the links have reached, at the level each was reached first. */
		const reached = new Map<Node, number>();
		const arrivals: { node: Node; glow: number; depth: number }[] = [];
		for (const { from, to, start, observed, depth } of this.trace?.links ?? []) {
			if (this.now < start) continue;
			const progress = Math.min(1, (this.now - start) / TRACE_MS);
			const fade = LEVEL.fade ** (depth - 1);
			const a = this.at(from);
			const b = this.at(to);
			const eased = 1 - (1 - progress) ** 3;
			const tip = { x: a.x + (b.x - a.x) * eased, y: a.y + (b.y - a.y) * eased };
			this.edges
				.moveTo(a.x, a.y)
				.lineTo(tip.x, tip.y)
				.stroke({
					width: TRACE.width * LEVEL.thin ** (depth - 1) * line,
					color: observed ? OBSERVED.color : ACTIVE,
					alpha: TRACE.alpha * fade
				});
			if (progress < 1) {
				this.edges.circle(tip.x, tip.y, 2.5 * line).fill({ color: ACTIVE, alpha: fade });
				continue;
			}
			reached.set(to, Math.min(depth, reached.get(to) ?? depth));
			const glow = (this.now - start - TRACE_MS) / ARRIVAL_MS;
			if (glow < 1) arrivals.push({ node: to, glow, depth });
		}
		// Violet when the pinned service and the one pointed at only talk, as their link on the map.
		const pointedColor = this.layout.links.some(
			({ source, target, observed }) =>
				observed &&
				((source === focus && target === pointed) || (source === pointed && target === focus))
		)
			? OBSERVED.color
			: ACTIVE;
		if (focus && pointed) {
			this.line(focus, pointed);
			this.edges.stroke({ width: 3 * line, color: pointedColor, alpha: 1 });
		}
		this.drawTraffic(focus, this.edges.alpha);

		// Points and badges keep their size on screen: zooming spreads them instead of growing them.
		const unzoom = 1 / this.world.scale.x;
		this.placeBadges();
		for (const point of this.points) this.cross(point);
		this.signals.clear();
		for (const point of this.points) {
			const { node, view, badge, delay, placed, halo, core, shell, outline, radius } = point;
			const name = node.service.name;
			// The color says how the service stands; a hollow star, that it runs nothing.
			const condition = conditionOf(this.live, name, node.active);
			const color = this.colorOf(node);
			const hollow = condition !== null && isHollow(this.live, name);
			const alert = condition === 'trouble' || condition === 'waiting';
			core.visible = !hollow;
			shell.visible = hollow;
			core.tint = shell.tint = halo.tint = outline.tint = color;
			outline.alpha = alert ? 0.8 : node.active ? 0.35 : 0.3;
			if (condition) {
				const glow = hollow ? (alert ? FAILED_GLOW : 0) : this.twinkle(node);
				// Busy with traffic, a lit star shines brighter and wider.
				const busy = hollow ? 0 : (this.busy.get(node) ?? 0);
				halo.alpha = point.brightness * glow * (1 + BUSY_GLOW.alpha * busy);
				halo.scale.set(point.haloScale * (1 + BUSY_GLOW.size * busy));
			}
			const { x, y } = this.at(node);
			view.position.set(x, y);
			view.scale.set(unzoom);
			// Lit as its link reaches it, so that active and inactive stay apart: in full for a
			// neighbor, less further down a chain.
			const depth = reached.get(node);
			const lit =
				(!focus && (!this.highlighted || this.highlighted.has(name))) ||
				node === focus ||
				node === pointed ||
				depth === 1 ||
				node.service.name === this.hovered
					? 1
					: depth !== undefined
						? Math.max(LEVEL.lit, LEVEL.fade ** (depth - 1))
						: DIMMED;
			const shown = Math.min(1, Math.max(0, (opened - delay) / POINT_FADE_MS));
			view.alpha = lit * shown;
			if (alert) {
				this.signals
					.circle(x, y, (radius + 4) * unzoom)
					.stroke({ width: 1.5 * unzoom, color, alpha: 0.9 * view.alpha });
			}
			const change = this.changes.get(name);
			const progress = change && (this.now - change.at) / CHANGE_MS;
			if (change && progress !== undefined && progress < 1) {
				const reach = 1 - (1 - progress) ** 3;
				this.signals
					.circle(x, y, (radius + 4 + CHANGE_REACH * reach) * unzoom)
					.stroke({ width: 1.5 * unzoom, color: change.color, alpha: 0.8 * (1 - progress) });
			} else if (change) {
				this.changes.delete(name);
			}
			// The card of the tracked service unfolds from its badge and takes its place.
			badge.visible = !this.tracked.includes(node.service.name) && placed;
		}

		this.selection.clear();
		const selected = find(this.selected);
		if (selected) {
			const { x, y } = this.at(selected);
			this.selection
				.circle(x, y, 11 * unzoom)
				.stroke({ width: 1.5 * unzoom, color: this.colorOf(selected), alpha: 0.9 });
		}
		for (const { node, glow, depth } of arrivals) {
			const { x, y } = this.at(node);
			this.selection.circle(x, y, (6 + 10 * glow) * unzoom).stroke({
				width: 1.5 * unzoom,
				color: ACTIVE,
				alpha: TRACE.alpha * LEVEL.fade ** (depth - 1) * (1 - glow)
			});
		}
		const flared = find(this.flare?.name ?? null);
		const flare = this.flare && (this.now - this.flare.at) / FLARE_MS;
		if (flared && flare !== null && flare < 1) {
			const { x, y } = this.at(flared);
			const color = this.colorOf(flared);
			const reach = 1 - (1 - flare) ** 3;
			const spike = (8 + FLARE_REACH * reach) * unzoom;
			this.selection
				.circle(x, y, (4 + (FLARE_REACH / 2) * reach) * unzoom)
				.fill({ color, alpha: 0.25 * (1 - flare) })
				.moveTo(x - spike, y)
				.lineTo(x + spike, y)
				.moveTo(x, y - spike)
				.lineTo(x, y + spike)
				.stroke({ width: unzoom, color, alpha: 0.8 * (1 - flare) });
		}
		this.pointer.clear();
		if (pointed) {
			const pulse = (14 + 3 * Math.sin(performance.now() / 150)) * unzoom;
			const { x, y } = this.at(pointed);
			this.pointer
				.circle(x, y, pulse)
				.fill({ color: pointedColor, alpha: 0.12 })
				.stroke({ width: 2 * unzoom, color: pointedColor, alpha: 0.95 });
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
		const before = new Map(this.points.map((point) => [point, point.flipped]));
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
		for (const [point, flipped] of before) {
			if (point.flipped !== flipped) point.crossing = { from: point.badge.x, at: this.now };
		}
	}

	/** Moves badges going over to the other side of their point along the way. */
	private cross(point: Point) {
		const to = this.badgeX(point);
		if (!point.crossing) {
			point.badge.x = to;
			return;
		}
		const progress = Math.min(1, (this.now - point.crossing.at) / CROSS_MS);
		const eased = 1 - (1 - progress) ** 3;
		point.badge.x = point.crossing.from + (to - point.crossing.from) * eased;
		if (progress === 1) point.crossing = null;
	}

	/** Puts the badge of `point` on the side of the point it was laid out on, or on the other one. */
	private flip(point: Point, flipped: boolean) {
		point.flipped = flipped;
	}

	/** Where the badge of `point` belongs, from its point: on its side, past the gap. */
	private badgeX(point: Point): number {
		return this.sideOf(point) === 'right' ? BADGE_GAP : -BADGE_GAP - point.size.width;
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
			x: this.world.x + this.at(node).x * scale + this.badgeX(point),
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
