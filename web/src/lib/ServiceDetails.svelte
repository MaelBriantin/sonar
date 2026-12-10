<script lang="ts">
	import Check from '@lucide/svelte/icons/check';
	import ChevronRight from '@lucide/svelte/icons/chevron-right';
	import Copy from '@lucide/svelte/icons/copy';
	import Eye from '@lucide/svelte/icons/eye';
	import EyeOff from '@lucide/svelte/icons/eye-off';
	import Minus from '@lucide/svelte/icons/minus';
	import { flushSync, onMount } from 'svelte';
	import type { Attachment } from 'svelte/attachments';
	import { SvelteSet } from 'svelte/reactivity';
	import { serviceDetail } from './api';
	import { entryId, fileKind, isOverridden } from './origins';
	import { BADGE_GAP } from './sonar/layout';
	import type { Rect } from './sonar/placement';
	import type { BadgeBox } from './sonar/scene';
	import { isActive } from './stack';
	import { ROLE_COLOR, techIcon, techRole } from './tech';
	import TechIcon from './TechIcon.svelte';
	import { tooltip } from './tooltip';
	import type { Entry } from './types/Entry';
	import type { Origin } from './types/Origin';
	import type { Service } from './types/Service';
	import type { Variable } from './types/Variable';

	let {
		service,
		from,
		badge,
		onclose,
		ondismiss
	}: {
		service: Service;
		/** Where the card of the service is: the details grow out of it and fold back into it. */
		from: Rect | null;
		/** The badge of the service, under the card: the details grow away from its point. */
		badge: BadgeBox | null;
		/** The details folded back into the card. */
		onclose: () => void;
		/** The card closed too, once the details folded back into it. */
		ondismiss: () => void;
	} = $props();

	type Tab = 'overridden' | 'environment' | 'configuration';

	const MASK = '••••••••';
	/** How long the copy button says it copied. */
	const COPIED_MS = 1200;
	const MORPH_MS = 220;
	/** Room kept between the details and the edges of the window. */
	const MARGIN = 24;
	/** The size of the details at most, as in the middle of the window. */
	const SIZE = { width: 960, height: 700, share: 0.8 };

	let dialog: HTMLDialogElement;
	/** Picked by the user; until then, the first tab with something in it. */
	let picked = $state<Tab | null>(null);
	let query = $state('');
	const revealed = new SvelteSet<string>();
	/** Rows cut short by an ellipsis, and the ones unfolded to show them in full. */
	const clipped = new SvelteSet<string>();
	const unfolded = new SvelteSet<string>();
	let copied = $state<string | null>(null);
	let copiedTimer: ReturnType<typeof setTimeout> | undefined;

	const detail = $derived(serviceDetail(service.name));
	const icon = $derived(techIcon(service.tech));

	let closing = $state(false);
	/** Where the details sit when they grow out of the card, rather than in the middle. */
	let place = $state<Rect | null>(null);

	onMount(() => {
		dialog.showModal();
		place = anchor();
		// The growing measures the details where they now are.
		flushSync();
		morph('normal');
	});

	/**
	 * Puts the details where the card is: down from its top, so that the header stays where it was,
	 * and sideways away from the point of the service, so that the point stays in sight. Narrower or
	 * shorter where the window leaves less room.
	 */
	function anchor(): Rect | null {
		if (!from || !badge) return null;
		const point = badge.side === 'right' ? badge.x - BADGE_GAP : badge.x + badge.width + BADGE_GAP;
		const right = from.x + from.width / 2 >= point;
		const room = {
			width: right ? innerWidth - MARGIN - from.x : from.x + from.width - MARGIN,
			height: innerHeight - MARGIN - from.y
		};
		const width = Math.max(from.width, Math.min(SIZE.width, room.width));
		const height = Math.max(
			from.height,
			Math.min(SIZE.height, SIZE.share * innerHeight, room.height)
		);
		return {
			x: right ? from.x : from.x + from.width - width,
			y: from.y,
			width,
			height
		};
	}

	/**
	 * Grows the details out of the card, or folds them back into it: the dialog keeps its size and
	 * shows only the part where the card is, the way the card unfolds from its badge. The content
	 * fades in once there is room for it.
	 */
	function morph(direction: PlaybackDirection): Animation | null {
		if (!from) return null;
		const box = dialog.getBoundingClientRect();
		// The card may stick out of the dialog: the growing starts from the part they share.
		const inset = [
			from.y - box.top,
			box.right - (from.x + from.width),
			box.bottom - (from.y + from.height),
			from.x - box.left
		].map((side) => `${Math.max(0, side)}px`);
		const options: KeyframeAnimationOptions = {
			duration: MORPH_MS,
			easing: 'cubic-bezier(0.33, 1, 0.68, 1)',
			direction,
			fill: 'both'
		};
		for (const child of dialog.children) {
			child.animate([{ opacity: 0 }, { opacity: 0, offset: 0.5 }, { opacity: 1 }], options);
		}
		return dialog.animate(
			[{ clipPath: `inset(${inset.join(' ')} round 10px)` }, { clipPath: 'inset(0 round 10px)' }],
			options
		);
	}

	/** Folds the details back into the card, then closes the card as well. */
	async function dismiss() {
		await close();
		ondismiss();
	}

	/** Folds the details back into the card, and only then closes them. */
	async function close() {
		if (closing) return;
		closing = true;
		await morph('reverse')?.finished;
		dialog.close();
	}

	function hidden(entry: Entry): boolean {
		return entry.secret && !revealed.has(entryId(entry));
	}

	function toggle(entry: Entry) {
		const id = entryId(entry);
		if (revealed.has(id)) revealed.delete(id);
		else revealed.add(id);
	}

	function fold(entry: Entry) {
		const id = entryId(entry);
		if (unfolded.has(id)) unfolded.delete(id);
		else unfolded.add(id);
	}

	function foldable(entry: Entry): boolean {
		return clipped.has(entryId(entry)) || unfolded.has(entryId(entry));
	}

	/** A click on a row cut short folds it too, unless it was meant for a button or picked text. */
	function clickRow(event: MouseEvent, entry: Entry) {
		if (!foldable(entry)) return;
		if ((event.target as Element).closest('button')) return;
		if (window.getSelection()?.toString()) return;
		fold(entry);
	}

	/**
	 * Tells whether the row of `entry` is cut short, again whenever it resizes. Revealing a secret
	 * changes its text but not its size: `shown` makes the row measure itself again then.
	 */
	function clip(entry: Entry, shown: boolean): Attachment<HTMLElement> {
		return (row) => {
			const id = entryId(entry);
			const measure = () => {
				// An unfolded row overflows nothing, yet stays foldable.
				if (unfolded.has(id)) return;
				const cut = [...row.querySelectorAll<HTMLElement>('.clip')].some(
					(cell) => cell.scrollWidth > cell.clientWidth
				);
				if (cut) clipped.add(id);
				else clipped.delete(id);
			};
			void shown;
			const observer = new ResizeObserver(measure);
			observer.observe(row);
			return () => observer.disconnect();
		};
	}

	/** Copies the value itself, a hidden secret included: copying is asking for it. */
	async function copy(entry: Entry) {
		if (entry.value === null) return;
		await navigator.clipboard.writeText(entry.value);
		const id = entryId(entry);
		copied = id;
		clearTimeout(copiedTimer);
		copiedTimer = setTimeout(() => (copied = copied === id ? null : copied), COPIED_MS);
	}

	function label(entry: Entry): string {
		return entry.key === null ? entry.section : `${entry.section} · ${entry.key}`;
	}

	function last(entry: Entry): Origin | undefined {
		return entry.origins.at(-1);
	}

	function groupBy<T>(items: T[], key: (item: T) => string): [string, T[]][] {
		const groups = new Map<string, T[]>();
		for (const item of items) groups.set(key(item), [...(groups.get(key(item)) ?? []), item]);
		return [...groups];
	}

	/** On the name, and on the value unless it is a hidden secret: searching must not reveal it. */
	function matches(entry: Entry, query: string): boolean {
		const words = query.trim().toLowerCase();
		if (!words) return true;
		const value = hidden(entry) ? '' : (entry.value ?? '');
		return `${entry.key ?? ''} ${value}`.toLowerCase().includes(words);
	}

	/** Clicks on the backdrop land on the dialog itself, its content covering the rest. */
	function clickOutside(event: MouseEvent) {
		if (event.target === dialog) close();
	}
</script>

{#snippet file(path: string, line: number | null = null, via: number | null = null)}
	<span class="file {fileKind(path)}">
		{path}{#if line !== null}:{line}{/if}{#if via !== null}<span class="via">via :{via}</span>{/if}
	</span>
{/snippet}

{#snippet value(entry: Entry)}
	{#if entry.value === null}
		<span class="muted">removed</span>
	{:else if hidden(entry)}
		<span class="masked">{MASK}</span>
	{:else}
		<span class="value">{entry.value}</span>
	{/if}
{/snippet}

<!-- Each row starts with it, or with its empty slot, so that keys line up. -->
{#snippet chevron(entry: Entry)}
	{#if foldable(entry)}
		{@const open = unfolded.has(entryId(entry))}
		<button
			class="fold"
			class:open
			onclick={() => fold(entry)}
			aria-expanded={open}
			aria-label={open ? 'Fold' : 'Unfold'}
			{@attach tooltip(open ? 'Fold' : 'Unfold')}
		>
			<ChevronRight size={14} />
		</button>
	{:else}
		<span></span>
	{/if}
{/snippet}

{#snippet actions(entry: Entry)}
	<span class="actions">
		{#if entry.value !== null}
			<button class="copy" onclick={() => copy(entry)} aria-label="Copy" {@attach tooltip('Copy')}>
				{#if copied === entryId(entry)}<Check size={15} />{:else}<Copy size={15} />{/if}
			</button>
		{/if}
		{#if entry.secret}
			<button
				class="reveal"
				onclick={() => toggle(entry)}
				aria-label={hidden(entry) ? 'Show' : 'Hide'}
				{@attach tooltip(hidden(entry) ? 'Show' : 'Hide')}
			>
				{#if hidden(entry)}<Eye size={15} />{:else}<EyeOff size={15} />{/if}
			</button>
		{/if}
	</span>
{/snippet}

{#snippet setting(entry: Entry, name: string)}
	{@const origin = last(entry)}
	<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
	<!-- The chevron folds it from the keyboard. -->
	<div
		class="row"
		class:open={unfolded.has(entryId(entry))}
		class:foldable={foldable(entry)}
		onclick={(event) => clickRow(event, entry)}
		{@attach clip(entry, !hidden(entry))}
	>
		{@render chevron(entry)}
		<span class="key clip">{name}</span>
		<div class="clip">
			<!-- An env_file or a dependency says it all through its key. -->
			{#if entry.key === null || entry.value !== null}{@render value(entry)}{/if}
			{@render variables(origin?.variables ?? [])}
		</div>
		{@render actions(entry)}
		{#if origin}{@render file(origin.file, origin.line, origin.via_line)}{/if}
	</div>
{/snippet}

{#snippet variables(list: Variable[])}
	{#if list.length > 0}
		<ul class="variables">
			{#each list as variable (variable.name)}
				<li>
					<span class="muted">${variable.name} ←</span>
					{#if variable.source.kind === 'file'}
						{@render file(variable.source.file, variable.source.line)}
					{:else if variable.source.kind === 'unset'}
						<span class="warning">unset</span>
					{:else}
						<span class="muted">{variable.source.kind}</span>
					{/if}
				</li>
			{/each}
		</ul>
	{/if}
{/snippet}

<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
<!-- The keyboard closes it through Escape, which the dialog handles itself. -->
<dialog
	bind:this={dialog}
	class:anchored={place !== null}
	style:left={place && `${place.x}px`}
	style:top={place && `${place.y}px`}
	style:width={place && `${place.width}px`}
	style:height={place && `${place.height}px`}
	{onclose}
	oncancel={(event) => {
		event.preventDefault();
		close();
	}}
	onclick={clickOutside}
	aria-label="{service.name} details"
>
	<div class="panel">
		<header>
			<span
				class="dot"
				class:off={!isActive(service)}
				style:--star={ROLE_COLOR[techRole(service.tech)]}
			></span>
			{#if icon}<TechIcon {icon} size={17} />{/if}
			<h2>{service.name}</h2>
			<!-- An enabled service says so by the color of its dot alone. -->
			{#if service.profiles.length > 0}
				<span class="muted">profile {service.profiles.join(', ')}</span>
			{:else if service.replicas === 0}
				<span class="muted">disabled</span>
			{/if}
			<span class="muted image">
				{#if service.image}image {service.image}{:else if service.build}build {service.build}{/if}
			</span>
			<!-- In the place of "see more" on the card: going from one to the other is one click. -->
			<button class="less" onclick={close} aria-label="See less" {@attach tooltip('See less')}>
				<Minus size={16} />
			</button>
			<button class="close" onclick={dismiss} aria-label="Close">×</button>
		</header>

		{#await detail}
			<p class="muted body">reading files…</p>
		{:then detail}
			{@const overridden = detail.entries.filter(isOverridden)}
			{@const environment = detail.entries.filter((entry) => entry.section === 'environment')}
			{@const configuration = detail.entries.filter((entry) => entry.section !== 'environment')}
			{@const tab =
				picked ??
				(overridden.length > 0
					? 'overridden'
					: environment.length > 0
						? 'environment'
						: 'configuration')}
			{@const whole = configuration.filter((entry) => entry.key === null)}
			{@const keyed = configuration.filter((entry) => entry.key !== null)}

			<nav>
				{#each [['overridden', overridden], ['environment', environment], ['configuration', configuration]] as const as [name, entries] (name)}
					<button class:current={tab === name} onclick={() => (picked = name)}>
						{name} <span class="muted">{entries.length}</span>
					</button>
				{/each}
				{#if tab === 'environment'}
					<input class="search" type="search" placeholder="search" bind:value={query} />
				{/if}
			</nav>

			<div class="body">
				{#if tab === 'overridden'}
					{#each overridden as entry (entryId(entry))}
						{@const final = entry.origins.length - 1}
						<section class="entry">
							<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
							<!-- The chevron folds it from the keyboard. -->
							<div
								class="row"
								class:open={unfolded.has(entryId(entry))}
								class:foldable={foldable(entry)}
								onclick={(event) => clickRow(event, entry)}
								{@attach clip(entry, !hidden(entry))}
							>
								{@render chevron(entry)}
								<span class="key clip">{label(entry)}</span>
								<div class="clip">{@render value(entry)}</div>
								{@render actions(entry)}
							</div>
							<ol class="history">
								{#each entry.origins as origin, i (i)}
									<li class:past={i < final}>
										{@render file(origin.file, origin.line, origin.via_line)}
										{#if origin.reset}<span class="tag">!reset</span>{/if}
										<span class="raw">{hidden(entry) ? MASK : (origin.raw ?? '')}</span>
									</li>
								{/each}
							</ol>
						</section>
					{:else}
						<p class="muted">Every value comes from a single place.</p>
					{/each}
				{:else if tab === 'environment'}
					{@const found = environment.filter((entry) => matches(entry, query))}
					{#each groupBy(found, (entry) => last(entry)?.file ?? '') as [path, entries] (path)}
						<h3>{@render file(path)} <span class="muted">{entries.length}</span></h3>
						{#each entries as entry (entryId(entry))}
							<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
							<!-- The chevron folds it from the keyboard. -->
							<div
								class="row"
								class:open={unfolded.has(entryId(entry))}
								class:foldable={foldable(entry)}
								onclick={(event) => clickRow(event, entry)}
								{@attach clip(entry, !hidden(entry))}
							>
								{@render chevron(entry)}
								<span class="key clip">{entry.key}</span>
								<div class="clip">
									{@render value(entry)}
									{@render variables(last(entry)?.variables ?? [])}
								</div>
								{@render actions(entry)}
								<span class="muted line">
									:{last(entry)?.line}
									{#if entry.origins.length > 1}<span {@attach tooltip('overridden')}>↺</span>{/if}
								</span>
							</div>
						{/each}
					{:else}
						<p class="muted">No variable{query ? ` matching “${query}”` : ''}.</p>
					{/each}
				{:else}
					{#each whole as entry (entryId(entry))}
						{@render setting(entry, entry.section)}
					{/each}
					{#each groupBy(keyed, (entry) => entry.section) as [section, entries] (section)}
						<h3>{section}</h3>
						{#each entries as entry (entryId(entry))}
							{@render setting(entry, entry.key ?? '')}
						{/each}
					{/each}
				{/if}
			</div>
		{:catch error}
			<p class="warning body">{error.message}</p>
		{/await}
	</div>
</dialog>

<style>
	dialog {
		--compose: #7dd3fc;
		--override: #fbbf24;
		--include: #c4b5fd;
		--env: #86efac;

		width: min(960px, calc(100vw - 64px));
		/* One size whatever the service or the tab: the content scrolls inside. */
		height: min(700px, 80vh);
		/* The card, seen in more detail: it looks the same. */
		padding: 0;
		border: 1px solid rgb(125 211 252 / 0.3);
		border-radius: 10px;
		background: rgb(8 12 22 / 0.82);
		backdrop-filter: blur(8px);
		box-shadow: 0 12px 40px rgb(0 0 0 / 0.55);
		color: inherit;
		font-size: 13px;
	}

	dialog[open] {
		animation: open 160ms ease-out;
	}

	/* Light, so that the map shows through the dialog. */
	/* Where the card is, instead of in the middle of the window. */
	dialog.anchored {
		inset: auto;
		margin: 0;
	}
	/* The map stays as it is behind the details. */
	dialog::backdrop {
		background: none;
	}

	@keyframes open {
		from {
			opacity: 0;
			transform: translateY(8px) scale(0.98);
		}
	}

	.panel {
		display: flex;
		flex-direction: column;
		height: 100%;
	}

	/* Text lines up on its baseline, which would lift the icon: it centers itself instead. */
	header > :global(svg),
	header > .dot {
		align-self: center;
		/* On the lowercase letters of the name, which sit below the middle of its line. */
		translate: 0 1px;
	}

	header {
		display: flex;
		align-items: baseline;
		gap: 10px;
		padding: 16px 20px 12px;
	}

	.dot {
		align-self: center;
		width: 7px;
		height: 7px;
		border-radius: 50%;
		background: var(--star);
		box-shadow: 0 0 8px var(--star);
	}

	.dot.off {
		background: var(--muted);
		box-shadow: none;
	}

	h2 {
		margin: 0;
		font-size: 17px;
		color: var(--accent);
	}

	.image {
		flex: 1;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.less {
		display: flex;
		align-self: center;
		color: var(--muted);
	}
	.less:hover {
		color: var(--accent);
	}
	.close {
		font-size: 20px;
		line-height: 1;
		color: var(--muted);
	}

	.close:hover {
		color: inherit;
	}

	nav {
		display: flex;
		align-items: center;
		gap: 4px;
		padding: 0 20px;
		border-bottom: 1px solid rgb(255 255 255 / 0.06);
	}

	nav button {
		padding: 8px 10px;
		border-bottom: 2px solid transparent;
		color: var(--muted);
	}

	nav button.current {
		border-color: var(--accent);
		color: inherit;
	}

	.search {
		margin-left: auto;
		width: 200px;
		padding: 4px 8px;
		border: 1px solid var(--line);
		border-radius: 6px;
		background: transparent;
		color: inherit;
		font: inherit;
	}

	/* One grid for the whole tab, which rows share through subgrid: columns line up across rows. */
	.body {
		flex: 1;
		min-height: 0;
		overflow-y: auto;
		padding: 12px 20px 20px;
		display: grid;
		grid-template-columns: 14px fit-content(40%) minmax(0, 1fr) auto auto;
		column-gap: 12px;
		align-content: start;
	}
	.body > * {
		grid-column: 1 / -1;
	}

	/* Past the chevrons' column, in line with the keys. */
	.body > h3 {
		grid-column: 2 / -1;
	}

	h3 {
		margin: 16px 0 6px;
		font-size: 12px;
		font-weight: 400;
	}

	h3:first-child {
		margin-top: 4px;
	}

	.row {
		display: grid;
		grid-template-columns: subgrid;
		padding: 4px 0;
		border-bottom: 1px solid rgb(255 255 255 / 0.03);
	}

	.entry .row {
		grid-column: 1 / -1;
		border: 0;
	}

	.entry {
		display: grid;
		grid-template-columns: subgrid;
		padding: 8px 0;
		border-bottom: 1px solid rgb(255 255 255 / 0.05);
	}

	.key {
		color: #c8d3e6;
		overflow-wrap: anywhere;
	}

	.value,
	.raw {
		overflow-wrap: anywhere;
	}

	.masked {
		letter-spacing: 0.1em;
		color: var(--muted);
	}

	/* Same place on every row, whatever the value: copy, then show or hide a secret. */

	/* Each action keeps its own slot, so an icon stays in place whether the others show or not. */
	.actions {
		display: grid;
		grid-template-columns: repeat(2, 15px);
		gap: 6px;
		align-items: start;
		padding-top: 1px;
	}
	.copy {
		grid-column: 1;
	}
	.reveal {
		grid-column: 2;
	}
	/* The whole height of its row takes the click, not only the icon. */
	.fold {
		align-self: stretch;
		display: flex;
		align-items: flex-start;
		padding-top: 2px;
		color: var(--muted);
	}
	/* The icon turns, not the button: that one is as tall as its row, and would swing away. */
	.fold :global(svg) {
		transition: transform 120ms;
	}
	.fold:hover,
	.foldable:hover .fold {
		color: var(--accent);
	}
	.foldable {
		cursor: pointer;
	}
	.fold.open :global(svg) {
		transform: rotate(90deg);
	}
	.actions button {
		color: var(--muted);
	}
	/* One line per row until unfolded. */
	.row:not(.open) .clip {
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.actions button:hover {
		color: var(--accent);
	}

	.history {
		grid-column: 3 / -1;
		margin: 6px 0 0;
		padding-left: 0;
		list-style: none;
	}

	.history li {
		display: flex;
		gap: 10px;
		padding: 2px 0;
	}

	.history li.past .raw {
		color: var(--muted);
		text-decoration: line-through;
	}

	.tag {
		color: var(--danger);
	}

	.variables {
		margin: 2px 0 0;
		padding: 0;
		list-style: none;
		font-size: 12px;
	}

	.line {
		white-space: nowrap;
	}

	.file {
		white-space: nowrap;
	}

	.via {
		margin-left: 6px;
		color: var(--muted);
	}

	.file::before {
		content: '';
		display: inline-block;
		width: 6px;
		height: 6px;
		margin-right: 6px;
		border-radius: 50%;
		background: currentcolor;
		vertical-align: 1px;
	}

	.file.compose {
		color: var(--compose);
	}

	.file.override {
		color: var(--override);
	}

	.file.include {
		color: var(--include);
	}

	.file.env {
		color: var(--env);
	}

	.muted {
		color: var(--muted);
	}

	.warning {
		color: var(--danger);
	}
</style>
