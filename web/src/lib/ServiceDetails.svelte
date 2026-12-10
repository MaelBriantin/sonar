<script lang="ts">
	import Check from '@lucide/svelte/icons/check';
	import ChevronRight from '@lucide/svelte/icons/chevron-right';
	import Copy from '@lucide/svelte/icons/copy';
	import Eye from '@lucide/svelte/icons/eye';
	import EyeOff from '@lucide/svelte/icons/eye-off';
	import type { Attachment } from 'svelte/attachments';
	import { SvelteSet } from 'svelte/reactivity';
	import { entryId, fileKind, isOverridden } from './origins';
	import { tooltip } from './tooltip';
	import type { Entry } from './types/Entry';
	import type { Origin } from './types/Origin';
	import type { ServiceDetail } from './types/ServiceDetail';
	import type { Variable } from './types/Variable';

	/** The values of the service and where they come from, in the card grown to show them. */
	let { detail }: { detail: Promise<ServiceDetail> } = $props();

	type Tab = 'overridden' | 'environment' | 'configuration';

	const MASK = '••••••••';
	/** How long the copy button says it copied. */
	const COPIED_MS = 1200;

	/** Picked by the user; until then, the first tab with something in it. */
	let picked = $state<Tab | null>(null);
	let query = $state('');
	const revealed = new SvelteSet<string>();
	/** Rows cut short by an ellipsis, and the ones unfolded to show them in full. */
	const clipped = new SvelteSet<string>();
	const unfolded = new SvelteSet<string>();
	let copied = $state<string | null>(null);
	let copiedTimer: ReturnType<typeof setTimeout> | undefined;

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

<div class="panel">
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
					<h3 class="section">{section}</h3>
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

<style>
	.panel {
		--compose: #7dd3fc;
		--override: #fbbf24;
		--include: #c4b5fd;
		--env: #86efac;

		display: flex;
		flex-direction: column;
		height: 100%;
	}

	nav {
		display: flex;
		align-items: center;
		gap: 4px;
		padding: 0 16px;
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
		padding: 12px 16px 16px;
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

	/* A section of the configuration, as on the card: it stands apart from the rows under it. */
	h3.section {
		margin-top: 22px;
		font-size: 11px;
		letter-spacing: 0.08em;
		text-transform: uppercase;
		color: var(--muted);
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

	/* The name dimmer than its value, so that one reads apart from the other. */
	.key {
		color: #94a3b8;
		overflow-wrap: anywhere;
	}

	.value,
	.raw {
		color: #e2e8f0;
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
