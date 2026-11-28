import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { errors, type Page } from "playwright-core";
import type { Rgba } from "./page.d.ts";
import {
	conceal,
	connect,
	everywhere,
	fail,
	hex,
	installPaint,
	type Layout,
	leaf,
	leave,
	linear,
	mobileOnly,
	oklchL,
	type Panel,
	parseScheme,
	prepare,
	requireLive,
	restoreVault,
	runOption,
	runsOn,
	screenFor,
	settingsPage,
	type View,
	vaultFiles,
} from "./run.ts";

function contrast(a: Rgba, b: Rgba): number {
	const luminance = ([r, g, b]: Rgba) =>
		0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
	const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
	return (hi + 0.05) / (lo + 0.05);
}

type Outcome = {
	pass: boolean;
	reason: string;
	facts: Record<string, unknown>;
};

type EditCheck = {
	id: string;
	view: View;
	on?: Layout[];
	open?: Panel;
	shot: string;
	run: (page: Page) => Promise<Outcome>;
};

const drawsOutline = (o: { style: string; width: number }) =>
	o.style !== "none" && o.width > 0;

const installRing = (page: Page) =>
	page.evaluate(() => {
		const w = window;
		w.__ring = (el: Element) => {
			const cs = getComputedStyle(el);
			const outline =
				cs.outlineStyle !== "none" && Number.parseFloat(cs.outlineWidth) > 0
					? `outline ${cs.outlineWidth} ${cs.outlineColor}`
					: "";
			const shadow = /(^|[\s(,])(0?\.\d*[1-9]|[1-9][\d.]*)px/.test(cs.boxShadow)
				? `box-shadow ${cs.boxShadow}`
				: "";
			return [outline, shadow].filter(Boolean).join(", ");
		};
	});

const selectRows = async (page: Page): Promise<Outcome> => {
	await installRing(page);
	const rows = await page.evaluate(() => {
		const rows = [
			...document.querySelectorAll(
				".workspace-leaf.mod-active .metadata-property",
			),
		].filter((el) => el.checkVisibility());
		for (const [i, el] of rows.entries())
			el.setAttribute("data-ring-target", String(i));
		return rows.length;
	});
	const problems: string[] = [];
	const facts: Record<string, unknown>[] = [];
	for (let i = 0; i < rows; i++) {
		await page.evaluate(() => (document.activeElement as HTMLElement)?.blur());
		await page.mouse.move(-10, -10);
		await page.waitForTimeout(150);
		const row = page.locator(`[data-ring-target="${i}"]`);
		const rest = await row.evaluate((el) => {
			const w = window;
			const value = el.querySelector(".metadata-property-value");
			if (!value) return null;
			el.scrollIntoView({ block: "center" });
			const r = value.getBoundingClientRect();
			const y = r.y + r.height / 2;
			for (let x = r.right - 6; x > r.x; x -= 12) {
				const hit = document.elementFromPoint(x, y);
				if (hit === value || hit === el) {
					const label = el.querySelector(".metadata-property-key");
					if (!label) return null;
					const k = label.getBoundingClientRect();
					return {
						key: el.getAttribute("data-property-key"),
						x,
						y,
						labelX: k.x + k.width * 0.6,
						labelY: k.y + k.height / 2,
						ring: w.__ring(el),
						background: getComputedStyle(el).backgroundColor,
						labelBackground: getComputedStyle(label).backgroundColor,
					};
				}
			}
			return null;
		});
		if (!rest) continue;
		const state = () =>
			row.evaluate((el) => ({
				ring: window.__ring(el),
				background: getComputedStyle(el).backgroundColor,
				labelBackground: getComputedStyle(
					el.querySelector(".metadata-property-key") ?? el,
				).backgroundColor,
				selected: document.activeElement === el,
			}));
		const unchanged = (s: Awaited<ReturnType<typeof state>>) =>
			s.ring === rest.ring &&
			s.background === rest.background &&
			s.labelBackground === rest.labelBackground;
		const reaches = async (pseudo: ":hover" | ":active") =>
			row.evaluate(
				(el, pseudo) =>
					new Promise<boolean>((done) => {
						const start = performance.now();
						const poll = () =>
							el.matches(pseudo)
								? done(true)
								: performance.now() - start > 2000
									? done(false)
									: setTimeout(poll, 25);
						poll();
					}),
				pseudo,
			);
		const points = [
			[-10, -10],
			[rest.labelX, rest.labelY],
			[rest.x, rest.y],
			[rest.labelX + 1, rest.labelY],
			[rest.x + 1, rest.y],
		];
		let measured: { fact: Record<string, unknown>; found: string[] } | null =
			null;
		for (let attempt = 0; attempt < 5 && !measured; attempt++) {
			await page.evaluate(() =>
				(document.activeElement as HTMLElement)?.blur(),
			);
			await page.mouse.move(-10, -10);
			await page.waitForTimeout(150);
			await page.evaluate((points) => {
				const w = window;
				w.__wgUnwatch?.();
				w.__wgForeign = 0;
				const own = (e: MouseEvent) =>
					points.some(
						([x, y]) =>
							Math.abs(e.clientX - x) < 3 && Math.abs(e.clientY - y) < 3,
					);
				const count = (e: Event) => {
					if (!own(e as MouseEvent)) w.__wgForeign += 1;
				};
				const types = ["mousemove", "mouseover", "mouseout"];
				for (const t of types) document.addEventListener(t, count, true);
				w.__wgUnwatch = () => {
					for (const t of types) document.removeEventListener(t, count, true);
				};
			}, points);
			await page.evaluate(async () => {
				const w = window;
				const start = performance.now();
				do {
					w.__wgForeign = 0;
					await new Promise((r) => setTimeout(r, 600));
				} while (w.__wgForeign > 0 && performance.now() - start < 10000);
				w.__wgForeign = 0;
			});
			const found: string[] = [];
			const hovers: Record<string, Awaited<ReturnType<typeof state>>> = {};
			for (const [part, x, y] of [
				["name", rest.labelX, rest.labelY],
				["value", rest.x, rest.y],
			] as const) {
				await page.mouse.move(x, y);
				if (!(await reaches(":hover"))) {
					await page.mouse.move(x + 1, y);
					if (!(await reaches(":hover"))) {
						found.push(
							`the window never marked ${rest.key}'s ${part} as hovered, so nothing was measured`,
						);
						continue;
					}
				}
				await page.waitForTimeout(250);
				hovers[part] = await state();
				if (!unchanged(hovers[part]))
					found.push(
						`hovering ${rest.key}'s ${part} changes the row: ${JSON.stringify(hovers[part])}`,
					);
			}
			await page.mouse.down();
			if (!(await reaches(":active")))
				found.push(
					`the window never marked ${rest.key}'s row as pressed, so the press was not measured`,
				);
			await page.waitForTimeout(150);
			const pressed = await state();
			await page.mouse.up();
			await page.mouse.move(-10, -10);
			await page.waitForTimeout(250);
			const chosen = await state();
			if (pressed.background !== rest.background)
				found.push(
					`pressing beside ${rest.key}'s value tints the row before release: ${pressed.background}`,
				);
			if (!chosen.selected)
				found.push(
					`clicking beside ${rest.key}'s value did not select the row`,
				);
			else if (chosen.ring !== rest.ring)
				found.push(`selecting ${rest.key} rings it: ${chosen.ring}`);
			else if (chosen.background === rest.background)
				found.push(
					`selecting ${rest.key} leaves its background ${rest.background}`,
				);
			const foreign = await page.evaluate(() => {
				const w = window;
				w.__wgUnwatch?.();
				return w.__wgForeign;
			});
			if (foreign === 0)
				measured = {
					fact: { ...rest, hovers, pressed, chosen, attempts: attempt + 1 },
					found,
				};
		}
		if (!measured) {
			problems.push(
				`the real pointer moved over the window in each of 5 tries on ${rest.key}, so it was not measured`,
			);
			continue;
		}
		facts.push(measured.fact);
		problems.push(...measured.found);
	}
	await page.evaluate(() => {
		for (const el of document.querySelectorAll("[data-ring-target]"))
			el.removeAttribute("data-ring-target");
	});
	if (facts.length === 0)
		return {
			pass: false,
			reason: "no property row with an empty value area",
			facts: {},
		};
	return {
		pass: problems.length === 0,
		reason:
			problems.length === 0
				? `hovering, pressing, and selecting ${facts.map((f) => f.key).join(", ")} draw no ring; only a released selection tints the row`
				: problems.join(" | "),
		facts: { rows: facts },
	};
};

const ringsOnClick = async (page: Page, selector: string): Promise<Outcome> => {
	const clicked: {
		focused: string;
		editable: boolean;
		rings: string[];
		fills: string[];
	}[] = [];
	let left = 0;
	let covered = 0;
	page.setDefaultTimeout(2000);
	const count = await page.evaluate((selector) => {
		const targets = [...document.querySelectorAll(selector)].filter(
			(el) => el.checkVisibility() && !el.parentElement?.matches(":read-write"),
		);
		for (const [i, el] of targets.entries())
			el.setAttribute("data-ring-target", String(i));
		return targets.length;
	}, selector);
	for (let i = 0; i < count; i++) {
		const target = page.locator(`[data-ring-target="${i}"]`);
		if ((await target.count()) === 0) {
			left++;
			continue;
		}
		try {
			await page.evaluate(() =>
				(document.activeElement as HTMLElement)?.blur(),
			);
			await installRing(page);
			await target.evaluate((el) => {
				const w = window;
				w.__before = new WeakMap();
				for (let e: Element | null = el; e; e = e.parentElement)
					w.__before.set(e, {
						ring: w.__ring(e),
						background: getComputedStyle(e).backgroundColor,
					});
			});
			await target.evaluate((el) =>
				el.scrollIntoView({
					block:
						el.getBoundingClientRect().height > innerHeight / 2
							? "start"
							: "center",
				}),
			);
			const point = await target.evaluate((el) => {
				const r = el.getBoundingClientRect();
				const y = r.y + Math.min(12, r.height / 2);
				for (const x of [r.x + 4, r.right - 4, r.x + r.width / 2]) {
					const hit = document.elementFromPoint(x, y);
					let plain = hit !== null && el.contains(hit);
					for (let e = hit; plain && e && e !== el; e = e.parentElement)
						if (
							e.matches(
								"a, button, input, .cm-underline, [contenteditable=false]",
							)
						)
							plain = false;
					if (plain) return { x, y };
				}
				return null;
			});
			if (!point) {
				covered++;
				continue;
			}
			await page.mouse.click(point.x, point.y);
			await page.mouse.move(-10, -10);
			await page.waitForTimeout(250);
			clicked.push(
				await page.evaluate(() => {
					const w = window;
					const active = document.activeElement as HTMLElement | null;
					const label = (e: Element) =>
						`${e.tagName.toLowerCase()}.${[...e.classList].slice(0, 2).join(".")}`;
					const rings: string[] = [];
					const fills: string[] = [];
					for (
						let e: Element | null = active;
						e && e !== document.body;
						e = e.parentElement
					) {
						const before = w.__before.get(e) ?? { ring: "", background: "" };
						const ring = w.__ring(e);
						if (ring && ring !== before.ring)
							rings.push(`${label(e)}: ${ring}`);
						const background = getComputedStyle(e).backgroundColor;
						if (before.background && background !== before.background)
							fills.push(`${label(e)}: ${before.background} to ${background}`);
					}
					return {
						focused: active ? label(active) : "none",
						editable: active?.matches(":read-write") ?? false,
						rings,
						fills,
					};
				}),
			);
		} catch (error) {
			if (!(error instanceof errors.TimeoutError)) throw error;
			left++;
		}
	}
	page.setDefaultTimeout(30000);
	await page.evaluate(() => {
		for (const el of document.querySelectorAll("[data-ring-target]"))
			el.removeAttribute("data-ring-target");
	});
	const problems = clicked.flatMap((c) => [
		...(c.editable ? [] : [`clicking reached ${c.focused}, not editable text`]),
		...c.rings.map((r) => `clicking ${c.focused} rings ${r}`),
		...c.fills.map((f) => `clicking ${c.focused} fills ${f}`),
	]);
	if (clicked.length === 0)
		return { pass: false, reason: `no visible ${selector}`, facts: {} };
	return {
		pass: problems.length === 0,
		reason:
			problems.length === 0
				? `no ring or fill around ${clicked.map((c) => c.focused).join(", ")}${left ? `; ${left} left the DOM before their click` : ""}${covered ? `; ${covered} covered by another element` : ""}`
				: problems.join(" | "),
		facts: { clicked, left, covered },
	};
};

const tableFits = async (page: Page, table: string, column: string) => {
	const m = await page.evaluate(
		async ({ table, column }) => {
			const scroller = [
				...document.querySelectorAll<HTMLElement>(
					".workspace-leaf.mod-active .markdown-preview-view, .workspace-leaf.mod-active .cm-scroller",
				),
			].find((e) => e.checkVisibility());
			if (!scroller) return null;
			const round = (n: number) => Math.round(n * 10) / 10;
			const seen = new Map<string, Record<string, number | string>>();
			let col = 0;
			const measure = () => {
				const c = document.querySelector(column);
				if (c) col = round(c.getBoundingClientRect().width);
				if (!col) return;
				for (const t of document.querySelectorAll<HTMLElement>(table)) {
					if (!t.checkVisibility()) continue;
					const id = (t.querySelector("th")?.textContent ?? "").trim();
					if (seen.has(id)) continue;
					const sized = (width: string) => {
						const copy = t.cloneNode(true) as HTMLElement;
						copy.style.cssText = `position:absolute;visibility:hidden;max-width:none;width:${width}`;
						t.parentElement?.append(copy);
						const w = copy.getBoundingClientRect().width;
						copy.remove();
						return round(w);
					};
					let box: HTMLElement | null = t.parentElement;
					while (
						box &&
						!["auto", "scroll"].includes(getComputedStyle(box).overflowX)
					)
						box = box.parentElement;
					const pad = box
						? Number.parseFloat(getComputedStyle(box).paddingLeft) +
							Number.parseFloat(getComputedStyle(box).paddingRight)
						: 0;
					seen.set(id, {
						table: id,
						width: round(t.getBoundingClientRect().width),
						content: sized("max-content"),
						least: sized("min-content"),
						column: col,
						box: box ? round(box.clientWidth - pad) : -1,
					});
				}
			};
			for (let y = 0; ; y += scroller.clientHeight * 0.7) {
				scroller.scrollTop = y;
				await new Promise((r) => setTimeout(r, 200));
				measure();
				if (y >= scroller.scrollHeight - scroller.clientHeight) break;
			}
			await new Promise((r) => setTimeout(r, 600));
			measure();
			const first = document.querySelector<HTMLElement>(table);
			if (first)
				scroller.scrollTop +=
					first.getBoundingClientRect().top -
					scroller.getBoundingClientRect().top -
					scroller.clientHeight / 3;
			return [...seen.values()];
		},
		{ table, column },
	);
	if (!m || m.length === 0)
		return { pass: false, reason: `no ${table} in the note`, facts: {} };
	const problems: string[] = [];
	const lines = m.map((t) => {
		const width = Number(t.width);
		const content = Number(t.content);
		const least = Number(t.least);
		const column = Number(t.column);
		const box = Number(t.box);
		const expected = Math.max(Math.min(content, column), least);
		if (Math.abs(width - expected) > 1)
			problems.push(
				`"${t.table}" table ${width}px, content ${content}px, column ${column}px, expected ${expected}px`,
			);
		if (width > column + 1 && (box < 0 || box > column + 1))
			problems.push(
				`"${t.table}" is ${width}px in a ${column}px column and does not scroll in a box of its own`,
			);
		return `"${t.table}" ${width}/${column}px`;
	});
	return {
		pass: problems.length === 0,
		reason:
			problems.length === 0
				? `${m.length} tables sized to their content within the column: ${lines.join(", ")}`
				: problems.join(" | "),
		facts: { tables: m },
	};
};

const columnEdges = async (page: Page, view: View): Promise<Outcome> => {
	const frame = await page.evaluate((view) => {
		const leaf = ".workspace-leaf.mod-active";
		const root = document.querySelector(
			view === "live"
				? `${leaf} .markdown-source-view.is-live-preview`
				: `${leaf} .markdown-reading-view`,
		);
		const column = root?.querySelector<HTMLElement>(
			view === "live" ? ".cm-sizer" : ".markdown-preview-sizer",
		);
		const scroller = root?.querySelector<HTMLElement>(
			view === "live" ? ".cm-scroller" : ".markdown-preview-view",
		);
		if (!column || !scroller) return null;
		const token = (name: string) => {
			const probe = document.createElement("i");
			probe.style.color = `var(--wg-${name})`;
			document.body.append(probe);
			const rgb = (getComputedStyle(probe).color.match(/[\d.]+/g) ?? [])
				.slice(0, 3)
				.map(Number);
			probe.remove();
			return rgb;
		};
		const box = scroller.getBoundingClientRect();
		const col = column.getBoundingClientRect();
		return {
			x: box.left,
			y: box.top,
			width: scroller.clientWidth,
			height: scroller.clientHeight,
			left: col.left,
			right: col.right,
			cell: Number.parseFloat(
				getComputedStyle(document.body).getPropertyValue("--wg-cell"),
			),
			sideways: scroller.scrollWidth - scroller.clientWidth,
			pale: token("pale"),
			paper: token("paper"),
		};
	}, view);
	if (!frame)
		return { pass: false, reason: "no note column is open", facts: {} };
	const clip = {
		x: frame.x,
		y: frame.y,
		width: frame.width,
		height: frame.height,
		scale: 2,
	};
	const cdp = await page.context().newCDPSession(page);
	const { data } = (await cdp.send("Page.captureScreenshot", {
		format: "png",
		clip,
	})) as { data: string };
	await cdp.detach();
	const lines = await page.evaluate(
		async ([data, f]) => {
			const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
			const bitmap = await createImageBitmap(
				new Blob([bytes], { type: "image/png" }),
			);
			const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
			const ctx = canvas.getContext("2d") as OffscreenCanvasRenderingContext2D;
			ctx.drawImage(bitmap, 0, 0);
			const scale = bitmap.width / f.width;
			const {
				data: px,
				width,
				height,
			} = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
			const rows = [0.1, 0.5, 0.9].map((t) => Math.floor(height * t));
			const far = (c: number, r: number, from: number[]) =>
				Math.hypot(
					...[0, 1, 2].map((k) => px[(r * width + c) * 4 + k] - from[k]),
				);
			const found: { x: number; width: number; pale: boolean }[] = [];
			let start = -1;
			for (let c = 0; c <= width; c++) {
				const x = f.x + c / scale;
				const beside = x < f.left - 1 || x > f.right + 1;
				const drawn =
					c < width && beside && rows.every((r) => far(c, r, f.paper) > 8);
				if (drawn && start < 0) start = c;
				if (!drawn && start >= 0) {
					found.push({
						x: f.x + start / scale,
						width: (c - start) / scale,
						pale: rows.every((r) => far(start, r, f.pale) <= 12),
					});
					start = -1;
				}
			}
			return found;
		},
		[data, frame] as const,
	);
	const out = 3 * frame.cell;
	const room =
		frame.left - frame.x >= out && frame.x + frame.width - frame.right >= out;
	const want = room ? [frame.left - out, frame.right + out - 1] : [];
	const said = lines
		.map(
			(l) =>
				`x ${l.x.toFixed(1)} ${l.width.toFixed(1)}px${l.pale ? "" : " not pale"}`,
		)
		.join(", ");
	const placed =
		lines.length === want.length &&
		lines.every(
			(l, i) => l.pale && l.width <= 1.5 && Math.abs(l.x - want[i]) <= 1,
		);
	const pass = placed && frame.sideways === 0;
	return {
		pass,
		reason: pass
			? room
				? `a pale line stands ${out}px, three cells, outside each edge of the column`
				: "the pane has no room for three cells beside the column, and no line is drawn"
			: frame.sideways !== 0
				? `the note scrolls ${frame.sideways}px sideways`
				: `expected ${want.length ? `lines at x ${want.map((x) => x.toFixed(1)).join(" and ")}` : "no line beside the column"}, found ${said || "none"}`,
		facts: { frame: { ...frame }, lines },
	};
};

const insideColumn = async (page: Page, view: View): Promise<Outcome> => {
	const m = await page.evaluate(async (view) => {
		const leaf = ".workspace-leaf.mod-active";
		const root = document.querySelector(
			view === "live"
				? `${leaf} .markdown-source-view.is-live-preview`
				: `${leaf} .markdown-reading-view`,
		);
		const column = root?.querySelector<HTMLElement>(
			view === "live" ? ".cm-sizer" : ".markdown-preview-sizer",
		);
		const scroller = root?.querySelector<HTMLElement>(
			view === "live" ? ".cm-scroller" : ".markdown-preview-view",
		);
		if (!column || !scroller) return null;
		for (const el of document.querySelectorAll("[data-column-shot]"))
			el.removeAttribute("data-column-shot");
		const clear = (c: string) => c === "transparent" || /, 0\)$/.test(c);
		const paints = (el: Element, cs: CSSStyleDeclaration) =>
			el.matches("input, img, svg, canvas, video, iframe, hr") ||
			cs.boxShadow !== "none" ||
			cs.backgroundImage !== "none" ||
			!clear(cs.backgroundColor) ||
			(["top", "right", "bottom", "left"] as const).some(
				(s) =>
					Number.parseFloat(cs.getPropertyValue(`border-${s}-width`)) > 0 &&
					!["none", "hidden"].includes(
						cs.getPropertyValue(`border-${s}-style`),
					) &&
					!clear(cs.getPropertyValue(`border-${s}-color`)),
			);
		const name = (el: Element) =>
			el.tagName.toLowerCase() +
			[...el.classList]
				.slice(0, 2)
				.map((c) => `.${c}`)
				.join("");
		const out = new Map<string, { dx: number; els: Set<Element> }>();
		const checked = new Set<Element>();
		const boxes = new Set<Element>();
		const measure = () => {
			const cs = getComputedStyle(column);
			const edge =
				column.getBoundingClientRect().left +
				Number.parseFloat(cs.borderLeftWidth) +
				Number.parseFloat(cs.paddingLeft);
			const note = (what: string, el: Element, left: number) => {
				checked.add(el);
				const dx = Math.round((left - edge) * 10) / 10;
				if (dx >= -0.5) return;
				const key = `${what} ${dx}`;
				const seen = out.get(key) ?? { dx, els: new Set<Element>() };
				out.set(key, { dx, els: seen.els.add(el) });
			};
			const walk = (el: Element, clip: number) => {
				const cs = getComputedStyle(el);
				if (cs.display === "none" || cs.visibility === "hidden") return;
				if (Number.parseFloat(cs.opacity) === 0) return;
				if (el.matches(".collapse-indicator")) return;
				const r = el.getBoundingClientRect();
				if (el.matches(".task-list-item-checkbox")) boxes.add(el);
				if (r.width > 0 && r.height > 0 && paints(el, cs))
					note(name(el), el, Math.max(r.left, clip));
				const inner =
					cs.overflowX === "visible"
						? clip
						: Math.max(clip, r.left + el.clientLeft);
				for (const n of el.childNodes) {
					if (n.nodeType === Node.ELEMENT_NODE) walk(n as Element, inner);
					else if (n.nodeType === Node.TEXT_NODE && n.textContent?.trim()) {
						const range = document.createRange();
						range.selectNodeContents(n);
						for (const t of range.getClientRects())
							if (t.width > 0)
								note(`${name(el)} text`, el, Math.max(t.left, inner));
					}
				}
			};
			walk(column, Number.NEGATIVE_INFINITY);
		};
		for (let y = 0; ; y += scroller.clientHeight * 0.7) {
			scroller.scrollTop = y;
			await new Promise((r) => setTimeout(r, 200));
			measure();
			if (y >= scroller.scrollHeight - scroller.clientHeight) break;
		}
		const worst = [...out.entries()].sort((a, b) => a[1].dx - b[1].dx);
		const shot =
			worst[0]?.[1].els.values().next().value ??
			column.querySelector(".task-list-item-checkbox");
		shot?.setAttribute("data-column-shot", "");
		shot?.scrollIntoView({ block: "center" });
		return {
			checked: checked.size,
			boxes: boxes.size,
			outside: worst.map(
				([what, o]) =>
					`${what.replace(/ -?[\d.]+$/, "")} ${o.dx}px${o.els.size > 1 ? ` (x${o.els.size})` : ""}`,
			),
		};
	}, view);
	if (!m)
		return { pass: false, reason: `no note column in ${view}`, facts: {} };
	return {
		pass: m.outside.length === 0,
		reason:
			m.outside.length === 0
				? `${m.checked} painted elements, ${m.boxes} task boxes among them, start at or right of the column edge`
				: `left of the column edge: ${m.outside.join(", ")}`,
		facts: m,
	};
};

const floatingHeaderLines = async (page: Page): Promise<Outcome> => {
	const headers = await page.evaluate(() =>
		[...document.querySelectorAll(".view-header")]
			.filter(
				(el) =>
					el.checkVisibility() && getComputedStyle(el).position === "fixed",
			)
			.map((el) => {
				const lines = [null, "::before", "::after"].flatMap((pseudo) => {
					const cs = getComputedStyle(el, pseudo);
					if (pseudo && cs.content === "none") return [];
					const at = pseudo ?? "";
					const sides = (["top", "right", "bottom", "left"] as const).flatMap(
						(s) => {
							const width = Number.parseFloat(
								cs.getPropertyValue(`border-${s}-width`),
							);
							const style = cs.getPropertyValue(`border-${s}-style`);
							const color = cs.getPropertyValue(`border-${s}-color`);
							return width > 0 &&
								style !== "none" &&
								style !== "hidden" &&
								color !== "transparent" &&
								!/, 0\)$/.test(color)
								? [`${at} border-${s} ${width}px ${color}`]
								: [];
						},
					);
					return cs.boxShadow === "none"
						? sides
						: [...sides, `${at} box-shadow ${cs.boxShadow}`];
				});
				return {
					header: el.closest(".workspace-leaf.mod-active")
						? "active view header"
						: "view header",
					lines: lines.map((l) => l.trim()),
				};
			}),
	);
	if (headers.length === 0)
		return { pass: false, reason: "no floating view header", facts: {} };
	const drawn = headers.filter((h) => h.lines.length > 0);
	return {
		pass: drawn.length === 0,
		reason:
			drawn.length === 0
				? `${headers.length} floating view header(s) draw no border or shadow`
				: drawn.map((h) => `${h.header}: ${h.lines.join(", ")}`).join(" | "),
		facts: { headers },
	};
};

const paneRuleSlack = 4;

const paneRules = async (page: Page): Promise<Outcome> => {
	const rules = await page.evaluate(async () => {
		const right = document.querySelector<HTMLElement>(
			".workspace-split.mod-right-split",
		);
		const hidden = right?.style.display ?? "";
		if (right) right.style.display = "";
		await new Promise((r) =>
			requestAnimationFrame(() => requestAnimationFrame(r)),
		);
		const drawn = (colour: string) =>
			colour !== "transparent" && !/, 0\)$/.test(colour);
		const found = [
			...document.querySelectorAll<HTMLElement>(".workspace-tabs"),
		].flatMap((pane, index) => {
			const frame = pane.getBoundingClientRect();
			const side = pane.closest(".mod-left-split")
				? "left sidebar"
				: pane.closest(".mod-right-split")
					? "right sidebar"
					: "note pane";
			const all = [...pane.querySelectorAll<HTMLElement>("*")];
			const scrollers = all.filter((el) =>
				/auto|scroll/.test(getComputedStyle(el).overflowY),
			);
			return all.flatMap((el) => {
				const box = el.getBoundingClientRect();
				if (
					!el.checkVisibility() ||
					box.width < frame.width * 0.9 ||
					scrollers.some((s) => s !== el && s.contains(el))
				)
					return [];
				const cs = getComputedStyle(el);
				const ys: number[] = [];
				const top = Number.parseFloat(cs.borderTopWidth);
				if (top > 0 && cs.borderTopStyle !== "none" && drawn(cs.borderTopColor))
					ys.push(box.top + top);
				if (
					Number.parseFloat(cs.borderBottomWidth) > 0 &&
					cs.borderBottomStyle !== "none" &&
					drawn(cs.borderBottomColor)
				)
					ys.push(box.bottom);
				for (const shadow of cs.boxShadow.split(/,(?![^(]*\))/)) {
					const m = shadow.match(
						/^\s*(.+?)\s+(-?[\d.]+)px (-?[\d.]+)px ([\d.]+)px ([\d.]+)px( inset)?\s*$/,
					);
					if (!m || !drawn(m[1]) || Number(m[4]) > 0 || Number(m[5]) > 0)
						continue;
					const dy = Number(m[3]);
					if (dy === 0) continue;
					if (m[6]) ys.push(dy < 0 ? box.bottom : box.top + dy);
					else ys.push(dy > 0 ? box.bottom + dy : box.top);
				}
				const name = `${side} ${el.tagName.toLowerCase()}.${[...el.classList].slice(0, 2).join(".")}`;
				return ys.map((y) => ({ pane: index, name, y }));
			});
		});
		if (right) right.style.display = hidden;
		return found;
	});
	const panes = new Set(rules.map((r) => r.pane)).size;
	if (panes < 2)
		return {
			pass: false,
			reason: `${panes} pane(s) draw a horizontal rule, so there is no pair to compare`,
			facts: { rules },
		};
	const pairs = rules.flatMap((a, i) =>
		rules
			.slice(i + 1)
			.filter((b) => b.pane !== a.pane && Math.abs(a.y - b.y) < paneRuleSlack)
			.map((b) => ({ a, b, apart: Math.abs(a.y - b.y) })),
	);
	const missed = pairs.filter((p) => p.apart >= 0.1);
	return {
		pass: missed.length === 0,
		reason:
			missed.length === 0
				? `${rules.length} rules in ${panes} panes; the ${pairs.length} pair(s) within ${paneRuleSlack}px share a line`
				: missed
						.map(
							(p) =>
								`${p.a.name} ends at y ${p.a.y.toFixed(2)}, ${p.b.name} at y ${p.b.y.toFixed(2)}, ${p.apart.toFixed(2)}px apart`,
						)
						.join(" | "),
		facts: { rules, pairs },
	};
};

const toggleStep = 0.1;
const thumbContrast = 3;

const toggleStates = async (page: Page): Promise<Outcome> => {
	await installPaint(page);
	const toggles = await page.evaluate(() => {
		const w = window;
		return [
			...document.querySelectorAll(
				".mod-settings .checkbox-container:not(.is-disabled)",
			),
		]
			.filter((el) => el.checkVisibility())
			.map((el) => {
				const state = (on: boolean) => {
					const copy = el.cloneNode(true) as Element;
					copy.classList.toggle("is-enabled", on);
					el.after(copy);
					const track = w.__wgGround(copy);
					const thumb = w.__wgOver(
						w.__wgParse(getComputedStyle(copy, "::after").backgroundColor),
						track,
					);
					copy.remove();
					return { track, thumb };
				};
				return { off: state(false), on: state(true) };
			});
	});
	if (toggles.length === 0)
		return {
			pass: false,
			reason: "no toggle in the settings window",
			facts: {},
		};
	const gap = (a: Rgba, b: Rgba) => Math.abs(oklchL(a) - oklchL(b));
	const measured = toggles.map((t) => ({
		on: hex(t.on.track),
		off: hex(t.off.track),
		thumb: hex(t.on.thumb),
		track: gap(t.on.track, t.off.track),
		thumbOn: contrast(t.on.thumb, t.on.track),
		thumbOff: gap(t.off.thumb, t.off.track),
	}));
	const worst = (key: "track" | "thumbOn" | "thumbOff") =>
		measured.reduce((a, b) => (b[key] < a[key] ? b : a));
	const track = worst("track");
	const thumbOn = worst("thumbOn");
	const thumbOff = worst("thumbOff");
	const problems = [
		track.track < toggleStep &&
			`track on ${track.on} and off ${track.off} differ by ${track.track.toFixed(3)} OKLCH L, below ${toggleStep}`,
		thumbOn.thumbOn < thumbContrast &&
			`thumb ${thumbOn.thumb} on the on track ${thumbOn.on} is ${thumbOn.thumbOn.toFixed(2)}:1, below ${thumbContrast}:1`,
		thumbOff.thumbOff < toggleStep &&
			`thumb on the off track ${thumbOff.off} differs by ${thumbOff.thumbOff.toFixed(3)} OKLCH L, below ${toggleStep}`,
	].filter(Boolean);
	return {
		pass: problems.length === 0,
		reason:
			problems.length === 0
				? `${measured.length} toggles: track on ${track.on} and off ${track.off} differ by ${track.track.toFixed(3)} OKLCH L, thumb ${thumbOn.thumb} is ${thumbOn.thumbOn.toFixed(2)}:1 on the on track and ${thumbOff.thumbOff.toFixed(3)} from the off track`
				: problems.join(" | "),
		facts: { measured },
	};
};

const embedHover = async (page: Page): Promise<Outcome> => {
	await installRing(page);
	const cdp = await page.context().newCDPSession(page);
	await cdp.send("DOM.enable");
	await cdp.send("CSS.enable");
	await page.evaluate(() => {
		const w = window;
		w.__embedAt = (pos: number) =>
			[
				...document.querySelectorAll(
					".workspace-leaf.mod-active .cm-content > .cm-embed-block",
				),
			].find(
				(el) => w.app.workspace.activeLeaf.view.editor.cm.posAtDOM(el) === pos,
			) ?? null;
	});
	const hover = async (expression: string, on: boolean) => {
		const { result } = await cdp.send("Runtime.evaluate", { expression });
		if (!result.objectId) return;
		const { nodeId } = await cdp.send("DOM.requestNode", {
			objectId: result.objectId,
		});
		await cdp.send("CSS.forcePseudoState", {
			nodeId,
			forcedPseudoClasses: on ? ["hover"] : [],
		});
	};
	const hoverAll = async (pos: number, on: boolean) => {
		await cdp.send("DOM.getDocument", { depth: 0 });
		await hover(`__embedAt(${pos})`, on);
		await hover(`__embedAt(${pos})?.querySelector(".embed-action")`, on);
	};
	const measure = (pos: number) =>
		page.evaluate(async (pos) => {
			const w = window;
			const el = w.__embedAt(pos);
			if (!el) return null;
			const r1 = (n: number) => Math.round(n * 10) / 10;
			const name = (e: Element) =>
				e.tagName.toLowerCase() +
				[...e.classList]
					.slice(0, 2)
					.map((c) => `.${c}`)
					.join("");
			const clear = (c: string) => c === "transparent" || /, 0\)$/.test(c);
			const paints = (e: Element) => {
				const s = getComputedStyle(e);
				return (
					s.backgroundImage !== "none" ||
					!clear(s.backgroundColor) ||
					(Number.parseFloat(s.borderTopWidth) > 0 &&
						s.borderTopStyle !== "none" &&
						!clear(s.borderTopColor))
				);
			};
			const frame =
				[el, ...el.querySelectorAll("*")].find(
					(e) => !e.closest(".embed-actions") && paints(e),
				) ?? el;
			const chain: Element[] = [];
			for (
				let e: Element | null = frame;
				e && e !== el.parentElement;
				e = e.parentElement
			)
				chain.push(e);
			const rings = chain
				.map((e) => [name(e), w.__ring(e)])
				.filter(([, ring]) => ring)
				.map(([e, ring]) => `${e} ${ring}`);
			const f = frame.getBoundingClientRect();
			const fs = getComputedStyle(frame);
			const rule =
				fs.borderTopStyle === "none" ? 0 : Number.parseFloat(fs.borderTopWidth);
			const cut =
				fs.clipPath === "none"
					? 0
					: Number.parseFloat(fs.getPropertyValue("--wg-cut")) || 0;
			const action = el.querySelector(".embed-action");
			const t = action?.getBoundingClientRect();
			const tile =
				t && t.width > 0
					? {
							top: r1(t.top - f.top),
							right: r1(f.right - t.right),
							bottom: r1(f.bottom - t.bottom),
							left: r1(t.left - f.left),
						}
					: null;
			const cm = w.app.workspace.activeLeaf.view.editor.cm;
			return {
				line: cm.state.doc.lineAt(pos).number,
				kind: [...el.classList].filter((c) => c !== "cm-embed-block").join("."),
				frame: name(frame),
				rule,
				cut,
				rings,
				tile,
			};
		}, pos);
	const seen = new Set<number>();
	const found: (NonNullable<Awaited<ReturnType<typeof measure>>> & {
		pos: number;
	})[] = [];
	const problems: string[] = [];
	const failed = new Set<number>();
	for (let y = 0; ; ) {
		const view = await page.evaluate(async (y) => {
			const w = window;
			const sc = document.querySelector(
				".workspace-leaf.mod-active .cm-scroller",
			) as HTMLElement;
			sc.scrollTop = y;
			await new Promise((r) => setTimeout(r, 250));
			const box = sc.getBoundingClientRect();
			const cm = w.app.workspace.activeLeaf.view.editor.cm;
			return {
				shown: [
					...document.querySelectorAll(
						".workspace-leaf.mod-active .cm-content > .cm-embed-block",
					),
				]
					.filter((el) => {
						const r = el.getBoundingClientRect();
						return r.height > 0 && r.bottom > box.top && r.top < box.bottom;
					})
					.map((el) => cm.posAtDOM(el)),
				next: y + sc.clientHeight * 0.7,
				end: y >= sc.scrollHeight - sc.clientHeight,
			};
		}, y);
		for (const pos of view.shown) {
			if (seen.has(pos)) continue;
			seen.add(pos);
			await page.evaluate(async (pos) => {
				window.__embedAt(pos)?.scrollIntoView({ block: "center" });
				await new Promise((r) => setTimeout(r, 250));
			}, pos);
			await hoverAll(pos, true);
			await page.waitForTimeout(150);
			const m = await measure(pos);
			await hoverAll(pos, false);
			if (!m) continue;
			found.push({ ...m, pos });
			const at = `${m.kind} at line ${m.line}`;
			const wrong = m.rings.map((ring) => `hover draws ${ring}`);
			if (m.tile) {
				const { top, right, bottom, left } = m.tile;
				if (left < -0.5 || right < -0.5 || bottom < -0.5)
					wrong.push(`edit button leaves ${m.frame}`);
				if (top < m.rule - 0.5)
					wrong.push(
						`edit button top ${top}px from ${m.frame}'s top, over its ${m.rule}px top rule`,
					);
				if (m.cut > 0 && top + right < m.cut - 0.5)
					wrong.push(
						`edit button ${right}px from the right and ${top}px from the top reaches into the ${m.cut}px cut`,
					);
			}
			if (wrong.length > 0) failed.add(pos);
			for (const w of wrong) problems.push(`${at}: ${w}`);
		}
		if (view.end) break;
		y = view.next;
	}
	const shotPos = (
		found.find((m) => failed.has(m.pos)) ??
		found.find((m) => m.tile) ??
		found[0]
	)?.pos;
	if (shotPos !== undefined) {
		await page.evaluate(async (pos) => {
			for (const el of document.querySelectorAll("[data-embed-hover-shot]"))
				el.removeAttribute("data-embed-hover-shot");
			const el = window.__embedAt(pos);
			el?.setAttribute("data-embed-hover-shot", "");
			el?.scrollIntoView({ block: "center" });
			await new Promise((r) => setTimeout(r, 250));
		}, shotPos);
		await hoverAll(shotPos, true);
	}
	const kinds = [...new Set(found.map((m) => m.kind))];
	const buttons = found.filter((m) => m.tile).length;
	if (found.length === 0)
		return {
			pass: false,
			reason: "no Live Preview embed widget in the note",
			facts: {},
		};
	return {
		pass: problems.length === 0,
		reason:
			problems.length === 0
				? `${found.length} hovered widgets (${kinds.join(", ")}) draw no ring, and ${buttons} edit buttons sit inside their frame, below its top rule and clear of its cut`
				: problems.join(" | "),
		facts: { widgets: found },
	};
};

const editChecks: EditCheck[] = [
	{
		id: "text-focus",
		view: "live",
		on: everywhere,
		open: "search",
		shot: ":focus",
		run: (page) => ringsOnClick(page, ":read-write"),
	},
	{
		id: "note-text-focus",
		view: "live",
		on: mobileOnly,
		shot: ":focus",
		run: (page) => ringsOnClick(page, ":read-write"),
	},
	{
		id: "pane-rules",
		view: "reading",
		shot: `.mod-root ${leaf} .view-header`,
		run: paneRules,
	},
	{
		id: "property-select",
		view: "live",
		on: everywhere,
		shot: `${leaf} .metadata-container`,
		run: selectRows,
	},
	{
		id: "raised-surfaces",
		view: "live",
		on: everywhere,
		open: "palette",
		shot: ".prompt",
		run: async (page) => {
			const found = await page.evaluate(() => {
				const probe = document.createElement("div");
				probe.style.cssText =
					"position:absolute;visibility:hidden;background:var(--wg-paper);box-shadow:var(--wg-shadow);border:1px solid var(--wg-rule)";
				document.body.append(probe);
				const want = getComputedStyle(probe);
				const expected = {
					background: want.backgroundColor,
					shadow: want.boxShadow,
					border: `${want.borderTopWidth} ${want.borderTopColor}`,
				};
				const surfaces = [
					...document.querySelectorAll(
						".prompt, .modal, .menu, .suggestion-container, .popover",
					),
				]
					.filter((el) => el.checkVisibility())
					.map((el) => {
						const cs = getComputedStyle(el);
						const round = [el, ...el.querySelectorAll("*")]
							.filter((e) => {
								const s = getComputedStyle(e);
								const drawn =
									s.borderTopStyle !== "none" ||
									!/, 0\)$|transparent/.test(s.backgroundColor);
								return (
									e.checkVisibility() &&
									drawn &&
									[
										s.borderTopLeftRadius,
										s.borderTopRightRadius,
										s.borderBottomLeftRadius,
										s.borderBottomRightRadius,
									].some((r) => Number.parseFloat(r) > 0)
								);
							})
							.map(
								(e) =>
									`${e.tagName.toLowerCase()}.${[...e.classList].slice(0, 2).join(".")} ${getComputedStyle(e).borderRadius}`,
							);
						return {
							el: `${el.tagName.toLowerCase()}.${[...el.classList].slice(0, 2).join(".")}`,
							background: cs.backgroundColor,
							shadow: cs.boxShadow,
							border: `${cs.borderTopWidth} ${cs.borderTopColor}`,
							round,
						};
					});
				probe.remove();
				return { expected, surfaces };
			});
			const problems = found.surfaces.flatMap((s) => [
				...(["background", "shadow", "border"] as const)
					.filter((k) => s[k] !== found.expected[k])
					.map((k) => `${s.el} ${k} ${s[k]}, theme ${found.expected[k]}`),
				...s.round.map((r) => `${s.el} has a rounded corner: ${r}`),
			]);
			if (found.surfaces.length === 0)
				return {
					pass: false,
					reason: "no raised surface on screen",
					facts: found,
				};
			return {
				pass: problems.length === 0,
				reason:
					problems.length === 0
						? `${found.surfaces.map((s) => s.el).join(", ")} paint the theme's paper, shadow, and rule, with square corners`
						: problems.join(" | "),
				facts: found,
			};
		},
	},
	{
		id: "control-focus",
		view: "live",
		shot: ":focus",
		run: async (page) => {
			await page.evaluate(() =>
				(document.activeElement as HTMLElement)?.blur(),
			);
			for (let i = 0; i < 60; i++) {
				await page.keyboard.press("Tab");
				const hit = await page.evaluate(() => {
					const el = document.activeElement as HTMLElement | null;
					if (!el || el === document.body || el.isContentEditable) return null;
					if (el.matches("input, textarea, select")) return null;
					const cs = getComputedStyle(el);
					return {
						element: `${el.tagName.toLowerCase()}.${[...el.classList].join(".")}`,
						focusVisible: el.matches(":focus-visible"),
						style: cs.outlineStyle,
						width: Number.parseFloat(cs.outlineWidth),
					};
				});
				if (hit)
					return {
						pass: drawsOutline(hit),
						reason: drawsOutline(hit)
							? `${hit.element} reached by Tab shows a ${hit.width}px outline`
							: `${hit.element} reached by Tab shows no outline`,
						facts: { ...hit, tabs: i + 1 },
					};
			}
			return {
				pass: false,
				reason: "Tab reached no control in 60 presses",
				facts: {},
			};
		},
	},
	{
		id: "reading-table",
		view: "reading",
		on: everywhere,
		shot: ".markdown-reading-view table",
		run: (page) =>
			tableFits(
				page,
				".markdown-reading-view table",
				".markdown-reading-view .markdown-preview-sizer > div > p",
			),
	},
	{
		id: "live-table",
		view: "live",
		on: everywhere,
		shot: ".cm-content .cm-table-widget table",
		run: (page) =>
			tableFits(
				page,
				".cm-content .cm-table-widget table",
				".cm-content > .cm-line",
			),
	},
	{
		id: "reading-column",
		view: "reading",
		on: everywhere,
		shot: "[data-column-shot]",
		run: (page) => insideColumn(page, "reading"),
	},
	{
		id: "live-column",
		view: "live",
		on: everywhere,
		shot: "[data-column-shot]",
		run: (page) => insideColumn(page, "live"),
	},
	{
		id: "reading-edges",
		view: "reading",
		on: everywhere,
		shot: `${leaf} .markdown-reading-view`,
		run: (page) => columnEdges(page, "reading"),
	},
	{
		id: "live-edges",
		view: "live",
		on: everywhere,
		shot: `${leaf} .markdown-source-view`,
		run: (page) => columnEdges(page, "live"),
	},
	{
		id: "floating-header",
		view: "reading",
		on: mobileOnly,
		shot: `${leaf} .view-header`,
		run: floatingHeaderLines,
	},
	{
		id: "toggle-states",
		view: "reading",
		open: "settings",
		shot: ".mod-settings .checkbox-container",
		run: toggleStates,
	},
	{
		id: "code-active-line",
		view: "live",
		on: everywhere,
		shot: ".cm-line.cm-active",
		run: async (page) => {
			const m = await page.evaluate(async () => {
				const editor = window.app.workspace.activeLeaf.view.editor;
				const lines: string[] = editor.getValue().split("\n");
				const fence = lines.findIndex((l) => /^```\S/.test(l));
				if (fence < 0) return null;
				editor.setCursor({ line: fence + 1, ch: 0 });
				editor.focus();
				await new Promise((r) => setTimeout(r, 400));
				const active = document.querySelector(
					".cm-line.cm-active",
				) as HTMLElement | null;
				const other = document.querySelector(
					".cm-line.HyperMD-codeblock-bg:not(.cm-active)",
				);
				if (!active || !other) return null;
				active.scrollIntoView({ block: "center" });
				return {
					line: fence + 2,
					active: getComputedStyle(active).backgroundColor,
					other: getComputedStyle(other).backgroundColor,
				};
			});
			if (!m)
				return {
					pass: false,
					reason: "no code block line to put the cursor on",
					facts: {},
				};
			return {
				pass: m.active === m.other,
				reason:
					m.active === m.other
						? `the active code line keeps the block's ${m.other}`
						: `the active code line is ${m.active}, the block's other lines ${m.other}`,
				facts: m,
			};
		},
	},
	{
		id: "embed-hover",
		view: "live",
		on: everywhere,
		shot: "[data-embed-hover-shot]",
		run: embedHover,
	},
];

export async function editcheck(args: string[]): Promise<void> {
	const { values } = parseArgs({
		args,
		options: {
			run: runOption,
			scheme: { type: "string", default: "light" },
			note: { type: "string", default: "lab-note-ko" },
			mobile: { type: "boolean", default: false },
		},
	});
	const scheme = parseScheme(values.scheme);
	const { layout, mobile, width, height } = screenFor(values.mobile);
	const suffix = mobile ? `${scheme}-mobile` : scheme;
	const state = requireLive(values.run);
	const before = vaultFiles(state.vault);
	const { browser, page } = await connect(state);
	const cdp = await page.context().newCDPSession(page);
	const report: Record<string, Outcome & { shot?: string }> = {};
	let undone: string[] = [];
	try {
		for (const check of editChecks.filter((c) => runsOn(c, layout))) {
			const prepared = await prepare(page, {
				width,
				height,
				mobile,
				note: values.note,
				view: check.view,
				scheme,
				hideRight: true,
				open: check.open ?? "none",
			});
			if ("error" in prepared) fail(prepared.error);
			const target =
				check.open === "settings" ? await settingsPage(browser, page) : page;
			if (!target) fail("settings window did not open");
			if (target !== page) {
				if (state.hidden) await conceal(page);
				await target.setViewportSize({ width, height });
			}
			await target.waitForTimeout(600);
			const outcome = await check.run(target);
			await target.waitForTimeout(200);
			const box = await target.evaluate((s) => {
				const el = document.querySelector(s);
				if (!el) return null;
				const r = el.getBoundingClientRect();
				return { x: r.x, y: r.y, width: r.width, height: r.height };
			}, check.shot);
			const entry: Outcome & { shot?: string } = outcome;
			if (box && box.width > 0) {
				const pad = 24;
				const shot = join(
					state.runDir,
					"shots",
					`editcheck-${suffix}-${check.id}.png`,
				);
				const session =
					target === page ? cdp : await target.context().newCDPSession(target);
				const { data } = await session.send("Page.captureScreenshot", {
					format: "png",
					clip: {
						x: Math.max(0, box.x - pad),
						y: Math.max(0, box.y - pad),
						width: box.width + 2 * pad,
						height: box.height + 2 * pad,
						scale: 2,
					},
				});
				mkdirSync(dirname(shot), { recursive: true });
				writeFileSync(shot, Buffer.from(data, "base64"));
				entry.shot = shot;
			}
			report[check.id] = entry;
			if (target !== page) await target.close();
			await page.evaluate(() =>
				(document.activeElement as HTMLElement)?.blur(),
			);
		}
	} finally {
		undone = await restoreVault(page, state.vault, before);
	}
	await page.keyboard.press("Escape");
	const thrown = await leave(state, browser, page);
	for (const line of undone) console.log(`VAULT ${line}`);
	const path = join(state.runDir, `editcheck-${suffix}.json`);
	writeFileSync(path, JSON.stringify(report, null, 2));
	const failed =
		Object.values(report).filter((o) => !o.pass).length + thrown.length;
	for (const [id, o] of Object.entries(report))
		console.log(`${o.pass ? "ok  " : "FAIL"} ${id}: ${o.reason}`);
	console.log(`REPORT ${path}`);
	console.log(failed === 0 ? "EDITCHECK ok" : `EDITCHECK fail ${failed}`);
	if (failed > 0) process.exit(1);
}
