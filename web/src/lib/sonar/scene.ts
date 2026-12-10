import { Application, Container, Graphics, Sprite, Text, Texture } from 'pixi.js';
import type { Stack } from '../types/Stack';
import { createLayout, ringRadius, type Layout, type Node } from './layout';

const BACKGROUND = 0x05070d;
const GRID = 0x5b7fa6;
const ACTIVE = 0x7dd3fc;
const INACTIVE = 0x64748b;
const LABEL = 0xc8d3e6;
const LABEL_MARGIN = 120;

interface Point {
	node: Node;
	view: Container;
	label: Text;
}

export class SonarScene {
	private readonly world = new Container();
	private readonly grid = new Graphics();
	private readonly edges = new Graphics();
	private readonly pointLayer = new Container();
	private readonly glow = createGlowTexture();
	private layout?: Layout;
	private points: Point[] = [];

	private constructor(private readonly app: Application) {
		this.world.addChild(this.grid, this.edges, this.pointLayer);
		app.stage.addChild(this.world);
		app.renderer.on('resize', () => this.fit());
		app.ticker.add(() => this.draw());
	}

	static async create(host: HTMLElement): Promise<SonarScene> {
		const app = new Application();
		await app.init({
			resizeTo: host,
			background: BACKGROUND,
			antialias: true,
			resolution: window.devicePixelRatio,
			autoDensity: true
		});
		host.appendChild(app.canvas);
		return new SonarScene(app);
	}

	show(stack: Stack) {
		this.layout?.simulation.stop();
		this.pointLayer.removeChildren().forEach((child) => child.destroy({ children: true }));

		this.layout = createLayout(stack);
		this.points = this.layout.nodes.map((node) => this.createPoint(node));
		this.drawGrid();
		this.fit();
	}

	destroy() {
		this.layout?.simulation.stop();
		this.glow.destroy(true);
		this.app.destroy(true, { children: true });
	}

	private createPoint(node: Node): Point {
		const color = node.active ? ACTIVE : INACTIVE;
		const view = new Container();

		const halo = new Sprite({ texture: this.glow, anchor: 0.5, tint: color });
		halo.width = halo.height = node.active ? 44 : 28;
		halo.alpha = node.active ? 0.55 : 0.3;
		const core = new Graphics().circle(0, 0, node.active ? 3.5 : 2.5).fill({ color, alpha: 1 });
		const label = new Text({
			text: node.service.name,
			style: { fontFamily: 'system-ui, sans-serif', fontSize: 12, fill: LABEL },
			resolution: window.devicePixelRatio * 2
		});
		label.alpha = node.active ? 0.85 : 0.4;

		view.addChild(halo, core, label);
		this.pointLayer.addChild(view);
		return { node, view, label };
	}

	private drawGrid() {
		this.grid.clear();
		const rings = this.layout?.rings ?? 1;
		const outer = ringRadius(rings - 1);
		for (let ring = 0; ring < rings; ring++) {
			this.grid.circle(0, 0, ringRadius(ring)).stroke({ width: 1, color: GRID, alpha: 0.12 });
		}
		for (let i = 0; i < 12; i++) {
			const angle = (i / 12) * 2 * Math.PI;
			this.grid
				.moveTo(0, 0)
				.lineTo(Math.cos(angle) * outer, Math.sin(angle) * outer)
				.stroke({ width: 1, color: GRID, alpha: 0.05 });
		}
	}

	private fit() {
		const { width, height } = this.app.screen;
		const radius = ringRadius((this.layout?.rings ?? 1) - 1) + LABEL_MARGIN;
		this.world.position.set(width / 2, height / 2);
		this.world.scale.set(Math.min(width, height) / (2 * radius));
	}

	private draw() {
		if (!this.layout) return;

		this.edges.clear();
		for (const { source, target } of this.layout.links) {
			this.edges.moveTo(source.x ?? 0, source.y ?? 0).lineTo(target.x ?? 0, target.y ?? 0);
		}
		this.edges.stroke({ width: 1, color: ACTIVE, alpha: 0.18 });

		for (const { node, view, label } of this.points) {
			const x = node.x ?? 0;
			view.position.set(x, node.y ?? 0);
			// Labels point away from the center so they never cover the inner rings.
			const left = x < 0;
			label.anchor.set(left ? 1 : 0, 0.5);
			label.x = left ? -9 : 9;
		}
	}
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
