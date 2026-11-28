import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import type { CDPSession } from "playwright-core";
import type { Box } from "./page.d.ts";
import {
	connect,
	fail,
	leave,
	parseScheme,
	placeFor,
	prepare,
	requireLive,
	runOption,
} from "./run.ts";

type Fence = { language: string; line: number; source: string };

function sequenceFences(note: string): Fence[] {
	const lines = note.split("\n");
	const found: Fence[] = [];
	for (let i = 0; i < lines.length; i++) {
		const open = /^```(fasta|dna|rna|protein)\s*$/.exec(lines[i]);
		if (!open) continue;
		const close = lines.findIndex((l, j) => j > i && /^```\s*$/.test(l));
		if (close < 0) break;
		found.push({
			language: open[1],
			line: i,
			source: lines.slice(i + 1, close).join("\n"),
		});
		i = close;
	}
	return found;
}

function fastaRecords(
	source: string,
): { header: string | null; residues: string }[] {
	const records: { header: string | null; residues: string }[] = [];
	for (const line of source.split("\n")) {
		const text = line.trim();
		if (text.startsWith(">")) records.push({ header: text, residues: "" });
		else if (text === "//" || text.startsWith("ORIGIN")) continue;
		else {
			const residues = text.replace(/[\s\d]+/g, "");
			if (residues === "") continue;
			if (records.length === 0) records.push({ header: null, residues: "" });
			records[records.length - 1].residues += residues;
		}
	}
	return records;
}

function fastaOf(source: string): string {
	return fastaRecords(source)
		.map((r) => (r.header === null ? r.residues : `${r.header}\n${r.residues}`))
		.join("\n");
}

function recordSources(source: string): string[] {
	const lines = source.split("\n");
	const heads = lines.flatMap((l, i) =>
		l.trimStart().startsWith(">") ? [i] : [],
	);
	const lead = lines
		.slice(0, heads[0] ?? lines.length)
		.some(
			(l) => !/^\s*(ORIGIN|\/\/)/.test(l) && l.replace(/[\s\d]+/g, "") !== "",
		);
	const starts = lead ? [0, ...heads] : heads;
	return starts.map((start, k) => {
		const part = lines.slice(start, starts[k + 1] ?? lines.length);
		while (part.length > 0 && part[0].trim() === "") part.shift();
		while (part.length > 0 && (part.at(-1) ?? "").trim() === "") part.pop();
		return part.join("\n");
	});
}

function lengthDigits(source: string): number {
	const lengths = fastaRecords(source).map((r) => r.residues.length);
	return String(Math.max(0, ...lengths)).length;
}

const declared: Record<string, { molecule: string; unit: "nt" | "aa" }> = {
	dna: { molecule: "DNA", unit: "nt" },
	rna: { molecule: "RNA", unit: "nt" },
	protein: { molecule: "Protein", unit: "aa" },
};

function unitOf(fence: Fence, residues: string): "nt" | "aa" | "nt/aa" {
	const own = declared[fence.language];
	if (own) return own.unit;
	const letters = residues.replace(/[-.]/g, "");
	if (/[efijlopqz*]/i.test(letters)) return "aa";
	return /^[acgtun]+$/i.test(letters) ? "nt" : "nt/aa";
}

function unitChars(fence: Fence): number {
	return Math.max(
		0,
		...fastaRecords(fence.source).map((r) => unitOf(fence, r.residues).length),
	);
}

const unitWords = {
	nt: ["nucleotide", "nucleotides"],
	aa: ["amino acid", "amino acids"],
	"nt/aa": [
		"residue, a nucleotide or an amino acid",
		"residues, nucleotides or amino acids",
	],
} as const;

const inferredTail = {
	nt: ", read from the letters. Use a dna or rna block to say which.",
	aa: ", read from the letters. Use a protein block to say so.",
	"nt/aa": ". Use a dna, rna or protein block to say which.",
} as const;

function badgeLabels(fence: Fence): string[] {
	return fastaRecords(fence.source).map(({ residues }) => {
		const unit = unitOf(fence, residues);
		const n = residues.length;
		const count = `${n} ${unitWords[unit][n === 1 ? 0 : 1]}`;
		const own = declared[fence.language];
		return own ? `${own.molecule}, ${count}` : count + inferredTail[unit];
	});
}

function fenceEnd(fence: Fence): number {
	return fence.line + fence.source.split("\n").length + 1;
}

type Check = { pass: boolean; reason: string };

type Control = { name: string; box: Box; objectId: string };

async function elementsOf(
	cdp: CDPSession,
	expression: string,
): Promise<string[]> {
	const { result } = await cdp.send("Runtime.evaluate", { expression });
	if (!result.objectId) return [];
	const { result: props } = await cdp.send("Runtime.getProperties", {
		objectId: result.objectId,
		ownProperties: true,
	});
	return props.flatMap((p) =>
		/^\d+$/.test(p.name) && p.value?.objectId ? [p.value.objectId] : [],
	);
}

const pressEvents = ["click", "mousedown", "pointerdown", "touchstart"];

async function controlsNear(
	cdp: CDPSession,
	area: Box,
	anchor: string,
): Promise<Control[]> {
	const near = await elementsOf(
		cdp,
		`(() => {
			const a = ${JSON.stringify(area)};
			const anchor = ${anchor};
			return [...document.querySelectorAll("body *")].filter((el) => {
				if (!anchor || anchor.contains(el) || el.contains(anchor)) return false;
				const c = el.getBoundingClientRect();
				return c.width > 0 && c.height > 0 &&
					c.right > a.x - 24 && c.x < a.x + a.w + 24 &&
					c.bottom > a.y - 24 && c.y < a.y + a.h + 24;
			});
		})()`,
	);
	const controls: Control[] = [];
	for (const objectId of near) {
		const { listeners } = await cdp.send("DOMDebugger.getEventListeners", {
			objectId,
			depth: 0,
		});
		const { result } = await cdp.send("Runtime.callFunctionOn", {
			objectId,
			returnByValue: true,
			functionDeclaration: `function () {
				const r = this.getBoundingClientRect();
				const pointer = (el) => el !== null && getComputedStyle(el).cursor === "pointer";
				return {
					name: this.tagName.toLowerCase() + [...this.classList].map((k) => "." + k).join(""),
					box: { x: r.x, y: r.y, w: r.width, h: r.height },
					native: this.matches("button, a[href], input, select, textarea, summary"),
					pointer: pointer(this) && !pointer(this.parentElement),
				};
			}`,
		});
		const el = result.value as Omit<Control, "objectId"> & {
			native: boolean;
			pointer: boolean;
		};
		if (
			el.native ||
			el.pointer ||
			listeners.some((l) => pressEvents.includes(l.type))
		)
			controls.push({ name: el.name, box: el.box, objectId });
	}
	return controls;
}

export async function seqcheck(args: string[]): Promise<void> {
	const { values } = parseArgs({
		args,
		options: {
			run: runOption,
			note: { type: "string", default: "sequences" },
			view: { type: "string", default: "reading" },
			scheme: { type: "string", default: "light" },
			size: { type: "string" },
			mobile: { type: "boolean", default: false },
			"hide-right": { type: "boolean", default: false },
		},
	});
	const scheme = parseScheme(values.scheme);
	const { width, height } = placeFor(values.view, values.mobile, values.size);
	const state = requireLive(values.run);
	const { browser, page } = await connect(state);
	const prepared = await prepare(page, {
		width,
		height,
		mobile: values.mobile,
		note: values.note,
		view: values.view,
		scheme,
		open: "none",
		hideRight: values["hide-right"],
	});
	if ("error" in prepared) {
		await browser.close();
		fail(prepared.error);
	}
	await page.evaluate(() => document.fonts.ready);
	await page.emulateMedia({ reducedMotion: "reduce" });
	await page.waitForTimeout(500);
	const cdp = await page.context().newCDPSession(page);
	await cdp.send("DOM.enable");
	await cdp.send("CSS.enable");
	await page.evaluate(() => {
		const w = window;
		w.__seqFind = (view: string, line: number): HTMLElement | null => {
			const v = w.app.workspace.activeLeaf.view;
			if (view === "reading") {
				const s = v.previewMode.renderer.sections.find(
					(s) => s.start.line === line,
				);
				return s?.el.isConnected
					? s.el.querySelector<HTMLElement>(".seq-block")
					: null;
			}
			const cm = v.editor.cm;
			for (const b of cm.contentDOM.querySelectorAll<HTMLElement>(".seq-block"))
				if (cm.state.doc.lineAt(cm.posAtDOM(b)).number - 1 === line) return b;
			return null;
		};
		w.__seqRecord = (fail: boolean) => {
			w.__seqWrites = [];
			w.__seqOwn = Object.getOwnPropertyDescriptor(
				navigator.clipboard,
				"writeText",
			);
			Object.defineProperty(navigator.clipboard, "writeText", {
				configurable: true,
				writable: true,
				value: (text: string) => {
					w.__seqWrites.push(text);
					return fail
						? Promise.reject(
								new DOMException("Write permission denied.", "NotAllowedError"),
							)
						: Promise.resolve();
				},
			});
		};
		w.__seqRestore = (): { writes: string[]; notices: string[] } => {
			if (w.__seqOwn)
				Object.defineProperty(navigator.clipboard, "writeText", w.__seqOwn);
			else Reflect.deleteProperty(navigator.clipboard, "writeText");
			const notices = [...document.querySelectorAll(".notice")];
			for (const n of notices) n.remove();
			return {
				writes: w.__seqWrites,
				notices: notices.map((n) => n.textContent ?? ""),
			};
		};
	});
	const find = (fence: Fence, scroll: boolean) =>
		page
			.waitForFunction(
				({ view, line, scroll }) => {
					const w = window;
					if (scroll) {
						const v = w.app.workspace.activeLeaf.view;
						if (view === "reading") v.previewMode.applyScroll(line);
						else
							v.editor.scrollIntoView(
								{ from: { line, ch: 0 }, to: { line, ch: 0 } },
								true,
							);
					}
					const block = w.__seqFind(view, line);
					if (!block) return null;
					if (scroll) block.scrollIntoView({ block: "center" });
					const r = block.getBoundingClientRect();
					return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
				},
				{ view: values.view, line: fence.line, scroll },
				{ timeout: 10000, polling: 250 },
			)
			.then((h) => h.jsonValue())
			.catch(() => null);

	const stem = `${values.view}-${scheme}-${width}x${height}${values.mobile ? "-mobile" : ""}`;
	const note = readFileSync(join(state.vault, prepared.note), "utf8");
	const fences = sequenceFences(note);
	const blocks: Record<string, unknown>[] = [];
	const edges: {
		index: number;
		ends: number[];
		lines: { full: boolean; residues: number; end: number }[];
	}[] = [];
	const badgeWidths: {
		index: number;
		digits: number;
		unit: number;
		kind: number;
		width: number;
	}[] = [];
	for (const [index, fence] of fences.entries()) {
		const entry: Record<string, unknown> = {
			index,
			language: fence.language,
			line: fence.line + 1,
			header:
				fence.source
					.split("\n")
					.find((l) => l.trim().startsWith(">"))
					?.trim() ?? null,
		};
		blocks.push(entry);
		const checks: Record<string, Check> = {};
		entry.checks = checks;
		if (!(await find(fence, true))) {
			checks.rendered = {
				pass: false,
				reason: "no .seq-block rendered for this fence",
			};
			continue;
		}
		await page.waitForTimeout(400);
		const center = await find(fence, false);
		if (!center) {
			checks.rendered = {
				pass: false,
				reason: "block left the DOM after scrolling to it",
			};
			continue;
		}
		await page.mouse.move(-10, -10);
		await cdp.send("DOM.getDocument", { depth: 0 });
		// CDP forces :hover on one node only; a real pointer hovers each ancestor too.
		const hoverChain = await elementsOf(
			cdp,
			`(() => {
				const chain = [];
				for (let e = __seqFind(${JSON.stringify(values.view)}, ${fence.line}); e; e = e.parentElement) {
					chain.push(e);
					if (e.matches(".cm-scroller, .markdown-preview-view")) break;
				}
				return chain;
			})()`,
		);
		const hovered: number[] = [];
		for (const objectId of hoverChain) {
			const { nodeId } = await cdp.send("DOM.requestNode", { objectId });
			await cdp.send("CSS.forcePseudoState", {
				nodeId,
				forcedPseudoClasses: ["hover"],
			});
			hovered.push(nodeId);
		}
		const m = await page.evaluate(
			({ view, line }) => {
				type Box = { x: number; y: number; w: number; h: number };
				const block = window.__seqFind(view, line) as HTMLElement;
				const r1 = (n: number) => Math.round(n * 10) / 10;
				const box = (r: DOMRect): Box => ({
					x: r1(r.x),
					y: r1(r.y),
					w: r1(r.width),
					h: r1(r.height),
				});
				const inner = (el: Element): Box => {
					const r = el.getBoundingClientRect();
					return {
						x: r1(r.x + el.clientLeft),
						y: r1(r.y + el.clientTop),
						w: el.clientWidth,
						h: el.clientHeight,
					};
				};
				const name = (el: Element) =>
					`${el.tagName.toLowerCase()}${[...el.classList].map((c) => `.${c}`).join("")}`;
				const rect = box(block.getBoundingClientRect());
				const scrollerEl = block.closest(
					".cm-scroller, .markdown-preview-view",
				) as HTMLElement;
				const clippedBy: { el: string; clip: Box }[] = [];
				for (let e = block.parentElement; e; e = e.parentElement) {
					const cs = getComputedStyle(e);
					const c = inner(e);
					if (
						(cs.overflowX !== "visible" || cs.overflowY !== "visible") &&
						(rect.x < c.x - 0.5 || rect.x + rect.w > c.x + c.w + 0.5)
					)
						clippedBy.push({ el: name(e), clip: c });
					if (e === scrollerEl) break;
				}
				const columnEl = block.closest(
					view === "reading" ? ".markdown-preview-sizer" : ".cm-content",
				) as HTMLElement;
				const columnStyle = getComputedStyle(columnEl);
				const columnBox = inner(columnEl);
				const column: Box = {
					...columnBox,
					x: r1(columnBox.x + parseFloat(columnStyle.paddingLeft)),
					w: r1(
						columnBox.w -
							parseFloat(columnStyle.paddingLeft) -
							parseFloat(columnStyle.paddingRight),
					),
				};
				const frameLines: string[] = [];
				for (
					let e = block.parentElement;
					e && e !== columnEl;
					e = e.parentElement
				) {
					const cs = getComputedStyle(e);
					const drawn = [
						cs.boxShadow !== "none" ? `box-shadow ${cs.boxShadow}` : "",
						cs.outlineStyle !== "none" && parseFloat(cs.outlineWidth) > 0
							? `outline ${cs.outlineWidth}`
							: "",
						...["top", "right", "bottom", "left"].map((side) =>
							cs.getPropertyValue(`border-${side}-style`) !== "none" &&
							parseFloat(cs.getPropertyValue(`border-${side}-width`)) > 0
								? `border-${side}`
								: "",
						),
					].filter(Boolean);
					if (drawn.length > 0)
						frameLines.push(`${name(e)}: ${drawn.join(", ")}`);
				}
				const badges = [...block.querySelectorAll(".seq-record")].map((r) => {
					const badge = r.querySelector(":scope > .seq-head > .seq-badge");
					return badge ? box(badge.getBoundingClientRect()) : null;
				});
				const badgeLabels = [...block.querySelectorAll(".seq-record")].map(
					(r) =>
						r
							.querySelector(":scope > .seq-head > .seq-badge")
							?.getAttribute("aria-label") ?? null,
				);
				const kinds = [...block.querySelectorAll(".seq-record")].map((r) => {
					const badge = r.querySelector(":scope > .seq-head > .seq-badge");
					const kind = badge?.querySelector(":scope > .seq-badge-kind");
					if (!badge || !kind) return null;
					const b = badge.getBoundingClientRect();
					const k = kind.getBoundingClientRect();
					const bs = getComputedStyle(badge);
					const ks = getComputedStyle(kind);
					return {
						text: kind.textContent ?? "",
						left: r1(k.x - b.x - parseFloat(bs.borderLeftWidth)),
						top: r1(k.y - b.y - parseFloat(bs.borderTopWidth)),
						bottom: r1(b.bottom - parseFloat(bs.borderBottomWidth) - k.bottom),
						divider: `${ks.borderRightWidth} ${ks.borderRightStyle} ${ks.borderRightColor}`,
						frame: `${bs.borderLeftWidth} ${bs.borderLeftStyle} ${bs.borderLeftColor}`,
						after: r1(
							(kind.nextElementSibling?.getBoundingClientRect().x ?? k.right) -
								k.right,
						),
					};
				});
				const units = [...block.querySelectorAll(".seq-record")].map((r) => {
					const unit = r.querySelector(
						":scope > .seq-head > .seq-badge > .seq-badge-unit",
					);
					if (!unit) return null;
					const range = document.createRange();
					range.selectNodeContents(unit);
					return {
						part: r1(unit.getBoundingClientRect().width),
						text: r1(range.getBoundingClientRect().width),
					};
				});
				const headers = [...block.querySelectorAll(".seq-header")].map((h) => {
					const range = document.createRange();
					range.selectNodeContents(h);
					return {
						text: h.textContent ?? "",
						box: box(range.getBoundingClientRect()),
					};
				});
				const lineEnds = [...block.querySelectorAll(".seq-record")]
					.flatMap((rec) =>
						[...rec.querySelectorAll(":scope > .seq-line")].map(
							(l, i, all) => ({
								l,
								full: i < all.length - 1,
							}),
						),
					)
					.flatMap(({ l, full }) => {
						const groups = [...l.querySelectorAll(":scope > .seq-group")];
						const last = groups.at(-1);
						if (!last) return [];
						const inset = /^inset\(([^)]*)\)/.exec(
							getComputedStyle(last).clipPath,
						);
						const sides = inset ? inset[1].split(/\s+/).map(parseFloat) : [0];
						return [
							{
								full,
								residues: groups.reduce(
									(n, g) => n + (g.textContent ?? "").length,
									0,
								),
								end: r1(
									last.getBoundingClientRect().right - (sides[1] ?? sides[0]),
								),
							},
						];
					});
				const selection = getSelection() as Selection;
				selection.removeAllRanges();
				const range = document.createRange();
				range.selectNodeContents(block);
				selection.addRange(range);
				const data = new DataTransfer();
				block.dispatchEvent(
					new ClipboardEvent("copy", {
						clipboardData: data,
						bubbles: true,
						cancelable: true,
					}),
				);
				selection.removeAllRanges();
				return {
					rect,
					column,
					badges,
					badgeLabels,
					phone: document.body.classList.contains("is-phone"),
					kinds,
					units,
					scroller: inner(scrollerEl),
					clippedBy,
					frameLines,
					cut: parseFloat(getComputedStyle(block).getPropertyValue("--wg-cut")),
					scrollWidth: block.scrollWidth,
					clientWidth: block.clientWidth,
					headers,
					groups: [...block.querySelectorAll(".seq-group")].map((g) =>
						box(g.getBoundingClientRect()),
					),
					records: block.querySelectorAll(".seq-record").length,
					lineEnds,
					selectionText: data.getData("text/plain"),
				};
			},
			{ view: values.view, line: fence.line },
		);
		const { badges } = m;
		const meets = (a: Box, b: Box) =>
			Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > 0.5 &&
			Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > 0.5;
		const hits = (b: Box) => [
			...m.headers
				.filter((h) => meets(b, h.box))
				.map((h) => `header "${h.text}"`),
			...m.groups.flatMap((g, i) => (meets(b, g) ? [`group ${i}`] : [])),
		];
		entry.facts = m;
		const cx = Math.max(0, m.rect.x - 8);
		const cy = Math.max(0, m.rect.y - 8);
		entry.shot = join(state.runDir, "shots", `seqcheck-${stem}-${index}.png`);
		await page.screenshot({
			path: entry.shot as string,
			clip: {
				x: cx,
				y: cy,
				width: Math.min(width, m.rect.x + m.rect.w + 8) - cx,
				height: Math.min(height, m.rect.y + m.rect.h + 8) - cy,
			},
		});
		for (const nodeId of hovered)
			await cdp.send("CSS.forcePseudoState", {
				nodeId,
				forcedPseudoClasses: [],
			});
		const span = (b: Box) => `${b.x}..${Math.round((b.x + b.w) * 10) / 10}`;
		const cut = m.clippedBy.map(
			(c) => `${c.el} (block x ${span(m.rect)}, clip x ${span(c.clip)})`,
		);
		if (m.rect.x < m.scroller.x - 0.5)
			cut.unshift(
				`scroller left edge ${m.scroller.x} (block left ${m.rect.x})`,
			);
		checks["not-clipped"] = {
			pass: cut.length === 0,
			reason:
				cut.length === 0
					? "both edges inside every clipping ancestor"
					: `cut by ${cut.join(", ")}`,
		};
		const corner: Box = {
			x: m.rect.x + m.rect.w - m.cut,
			y: m.rect.y,
			w: m.cut,
			h: m.cut,
		};
		const overCut: string[] = [];
		for (const c of await controlsNear(
			cdp,
			corner,
			`__seqFind(${JSON.stringify(values.view)}, ${fence.line})`,
		)) {
			const { nodeId } = await cdp.send("DOM.requestNode", {
				objectId: c.objectId,
			});
			await cdp.send("CSS.forcePseudoState", {
				nodeId,
				forcedPseudoClasses: ["hover"],
			});
			const { result } = await cdp.send("Runtime.callFunctionOn", {
				objectId: c.objectId,
				returnByValue: true,
				functionDeclaration: `function () {
					const r = this.getBoundingClientRect();
					const bg = getComputedStyle(this).backgroundColor;
					const alpha = bg.startsWith("rgba") ? parseFloat(bg.split(",")[3]) : 1;
					return { x: r.x, y: r.y, right: r.right, bottom: r.bottom, alpha, bg };
				}`,
			});
			await cdp.send("CSS.forcePseudoState", {
				nodeId,
				forcedPseudoClasses: [],
			});
			const b = result.value as {
				x: number;
				y: number;
				right: number;
				bottom: number;
				alpha: number;
				bg: string;
			};
			const into = Math.min(b.right, corner.x + corner.w) - corner.x;
			const below = Math.max(b.y, corner.y) - corner.y;
			if (
				b.alpha > 0 &&
				b.x < corner.x + corner.w &&
				b.bottom > corner.y &&
				into - below > 0.5
			)
				overCut.push(`hovered ${c.name} paints ${b.bg} over the cut`);
		}
		checks["one-cut"] = {
			pass: m.frameLines.length === 0 && overCut.length === 0,
			reason:
				m.frameLines.length + overCut.length === 0
					? "no ancestor draws a line around the frame; no control paints over the cut"
					: [...m.frameLines, ...overCut].join("; "),
		};
		const fits = m.scrollWidth <= m.clientWidth + 1;
		checks.fits = {
			pass: fits,
			reason: `scrollWidth ${m.scrollWidth}, clientWidth ${m.clientWidth}`,
		};
		const left = Math.round((m.rect.x - m.column.x) * 10) / 10;
		const right =
			Math.round((m.column.x + m.column.w - m.rect.x - m.rect.w) * 10) / 10;
		checks["in-column"] = {
			pass: Math.abs(left) <= 1 && Math.abs(right) <= 1,
			reason: `block x ${span(m.rect)}, column x ${span(m.column)}`,
		};
		const badgeHits = badges.flatMap((b, i) =>
			b ? hits(b).map((h) => `badge ${i} covers ${h}`) : [],
		);
		checks["badge-clear"] = {
			pass: badgeHits.length === 0,
			reason:
				badgeHits.join("; ") ||
				`${badges.filter(Boolean).length} badge(s) clear`,
		};
		const wantLabels = badgeLabels(fence).map((l) => `Copy · ${l}`);
		const labelFaults = wantLabels.flatMap((want, i) =>
			m.badgeLabels[i] === want
				? []
				: [
						`badge ${i} ${JSON.stringify(m.badgeLabels[i] ?? null)}, want ${JSON.stringify(want)}`,
					],
		);
		checks["badge-label"] = {
			pass:
				labelFaults.length === 0 && m.badgeLabels.length === wantLabels.length,
			reason:
				labelFaults.join("; ") ||
				(m.badgeLabels.length === wantLabels.length
					? `${wantLabels.length} label(s) as built from the fence`
					: `${m.badgeLabels.length} badge(s) for ${wantLabels.length} record(s)`),
		};
		const shown = badges.filter((b): b is Box => b !== null);
		const round = (n: number) => Math.round(n * 10) / 10;
		const spread = (values: number[]) =>
			round(Math.max(...values) - Math.min(...values));
		const ends = shown.map((b) => round(b.x + b.w));
		checks["badge-column"] = {
			pass:
				shown.length > 0 &&
				spread(shown.map((b) => b.w)) <= 0.5 &&
				spread(ends) <= 0.5,
			reason: `widths ${shown.map((b) => b.w).join(", ")}, right edges ${ends.join(", ")}`,
		};
		const cell = m.groups[0]?.h;
		checks["badge-height"] = {
			pass:
				cell !== undefined &&
				shown.length > 0 &&
				shown.every((b) => Math.abs(b.h - cell - 2) <= 0.5),
			reason: `heights ${shown.map((b) => b.h).join(", ")}, cell ${cell}`,
		};
		edges.push({ index, ends, lines: m.lineEnds });
		const own = declared[fence.language];
		const kindFaults = own
			? m.kinds.flatMap((k, i) => {
					if (!k) return [`badge ${i} has no molecule cell`];
					const faults = [
						k.text === own.molecule
							? ""
							: `text ${JSON.stringify(k.text)}, want ${JSON.stringify(own.molecule)}`,
						Math.abs(k.left) <= 0.5 &&
						Math.abs(k.top) <= 0.5 &&
						Math.abs(k.bottom) <= 0.5
							? ""
							: `${k.left}px from the frame's left, ${k.top}px from its top, ${k.bottom}px from its bottom`,
						k.divider === k.frame
							? ""
							: `divider ${k.divider}, frame ${k.frame}`,
						k.after >= 0 ? "" : `length overlaps the divider by ${-k.after}px`,
					].filter(Boolean);
					return faults.length > 0 ? [`badge ${i}: ${faults.join(", ")}`] : [];
				})
			: m.kinds.flatMap((k, i) =>
					k
						? [`badge ${i} shows ${JSON.stringify(k.text)} in a fasta block`]
						: [],
				);
		checks["badge-kind"] = {
			pass: kindFaults.length === 0 && m.kinds.length === badges.length,
			reason:
				kindFaults.join("; ") ||
				(own
					? `${m.kinds.length} ${own.molecule} cell(s) inside the frame, joined by its line`
					: "no molecule cell"),
		};
		const units = m.units.filter(
			(u): u is { part: number; text: number } => u !== null,
		);
		const widestUnit = Math.max(...units.map((u) => u.text));
		checks["badge-unit"] = {
			pass:
				units.length > 0 &&
				units.every((u) => Math.abs(u.part - widestUnit) <= 0.5),
			reason: `unit parts ${units.map((u) => u.part).join(", ")}, widest unit text ${widestUnit}`,
		};
		if (shown[0])
			badgeWidths.push({
				index,
				digits: lengthDigits(fence.source),
				unit: unitChars(fence),
				kind: declared[fence.language]?.molecule.length ?? 0,
				width: shown[0].w,
			});
		const fasta = fastaOf(fence.source);
		const at = [...fasta].findIndex((c, i) => m.selectionText[i] !== c);
		const near = (t: string) =>
			JSON.stringify(t.slice(Math.max(0, at - 12), at + 24));
		checks["copy-selection"] = {
			pass: m.selectionText === fasta,
			reason:
				m.selectionText === fasta
					? "FASTA text"
					: at < 0
						? `got ${m.selectionText.length - fasta.length} extra char(s) after the FASTA text`
						: `differs at char ${at}: got ${near(m.selectionText)}, want ${near(fasta)}`,
		};
		const live = values.view === "live";
		let proseLine = fence.line - 1;
		while (
			proseLine > 0 &&
			fences.some((f) => f.line <= proseLine && proseLine <= fenceEnd(f))
		)
			proseLine -= 1;
		const records = fastaRecords(fence.source);
		const sources =
			records.length === 1 ? [fence.source] : recordSources(fence.source);
		const copiedLabels = records.map(
			(r) => `Copied ${r.residues.length} ${unitOf(fence, r.residues)}`,
		);
		const targets = await page.evaluate(
			({ view, line }) => {
				const block = window.__seqFind(view, line) as HTMLElement;
				const r1 = (n: number) => Math.round(n * 10) / 10;
				return [...block.querySelectorAll(".seq-record")].map((rec) => {
					const badge = rec.querySelector(":scope > .seq-head > .seq-badge");
					if (!badge) return null;
					const r = badge.getBoundingClientRect();
					const step = 0.5;
					let x0 = Infinity;
					let y0 = Infinity;
					let x1 = -Infinity;
					let y1 = -Infinity;
					for (let x = r.x - 24; x <= r.right + 24; x += step)
						for (let y = r.y - 24; y <= r.bottom + 24; y += step) {
							if (
								document.elementFromPoint(x, y)?.closest(".seq-badge") !== badge
							)
								continue;
							x0 = Math.min(x0, x);
							y0 = Math.min(y0, y);
							x1 = Math.max(x1, x);
							y1 = Math.max(y1, y);
						}
					if (x0 === Infinity) return null;
					return {
						x: r1(x0),
						y: r1(y0),
						w: r1(x1 - x0 + step),
						h: r1(y1 - y0 + step),
					};
				});
			},
			{ view: values.view, line: fence.line },
		);
		const targetFaults = targets.flatMap((t, i) => {
			if (!t) return [`no point around badge ${i} hits it`];
			const faults = [
				t.w >= 24 - 0.5 && t.h >= 24 - 0.5 ? "" : `${t.w}x${t.h}`,
				...hits(t).map((h) => `covers ${h}`),
			].filter(Boolean);
			return faults.length > 0 ? [`badge ${i}: ${faults.join(", ")}`] : [];
		});
		checks["badge-target"] = {
			pass: targetFaults.length === 0 && targets.length === records.length,
			reason:
				targetFaults.join("; ") ||
				`hit areas ${targets.map((t) => (t ? `${t.w}x${t.h}` : "none")).join(", ")}, sampled every 0.5px`,
		};
		const look = (i: number) =>
			page.evaluate(
				({ view, line, i }) => {
					const w = window;
					const block = w.__seqFind(view, line);
					const badge = block
						?.querySelectorAll(".seq-record")
						[i]?.querySelector(":scope > .seq-head > .seq-badge");
					if (!block || !badge) return null;
					const paint = (value: string) => {
						const probe = document.createElement("span");
						probe.style.color = value;
						block.append(probe);
						const color = getComputedStyle(probe).color;
						probe.remove();
						return color;
					};
					const kind = badge.querySelector(":scope > .seq-badge-kind");
					const editor =
						view === "live" ? w.app.workspace.activeLeaf.view.editor : null;
					return {
						copied: badge.classList.contains("is-copied"),
						fill: getComputedStyle(badge).backgroundColor,
						text: getComputedStyle(badge).color,
						divider: kind ? getComputedStyle(kind).borderRightColor : null,
						rule: paint("var(--wg-rule)"),
						paper: paint("var(--wg-paper)"),
						live: [...block.querySelectorAll("[aria-live]")].map(
							(e) => e.textContent ?? "",
						),
						focused: document.activeElement === badge,
						editorFocus: editor ? editor.hasFocus() : null,
						cursor: editor ? editor.getCursor().line : null,
						doc: editor ? editor.getValue() : null,
					};
				},
				{ view: values.view, line: fence.line, i },
			);
		const park = async () => {
			if (!live) return null;
			return page.evaluate((line) => {
				const editor = window.app.workspace.activeLeaf.view.editor;
				editor.focus();
				editor.setCursor({ line, ch: 0 });
				return editor.getValue();
			}, proseLine);
		};
		const unpark = (doc: string | null) =>
			doc === null
				? Promise.resolve()
				: page.evaluate((doc) => {
						const editor = window.app.workspace.activeLeaf.view.editor;
						if (editor.getValue() !== doc) editor.setValue(doc);
					}, doc);
		const press = async (
			i: number,
			how: "click" | "key" | "hold",
			fail = false,
		) => {
			const at = await page.evaluate(
				({ view, line, i }) => {
					const block = window.__seqFind(view, line) as HTMLElement;
					const r = block
						.querySelectorAll(".seq-record")
						[i]?.querySelector(":scope > .seq-head > .seq-badge")
						?.getBoundingClientRect();
					return r ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null;
				},
				{ view: values.view, line: fence.line, i },
			);
			await page.evaluate((fail) => window.__seqRecord(fail), fail);
			let target = "no badge";
			let held: Awaited<ReturnType<typeof look>> = null;
			let recorded: { writes: string[]; notices: string[] };
			try {
				if (at && how === "click") {
					target = await page.evaluate(({ x, y }) => {
						const el = document.elementFromPoint(x, y);
						return el
							? `${el.tagName.toLowerCase()}.${[...el.classList].join(".")}`
							: "none";
					}, at);
					await page.mouse.move(at.x, at.y);
					await page.mouse.click(at.x, at.y);
				} else if (at) {
					target = await page.evaluate(
						({ view, line, i }) => {
							const block = window.__seqFind(view, line) as HTMLElement;
							const badge = block
								.querySelectorAll(".seq-record")
								[i].querySelector(
									":scope > .seq-head > .seq-badge",
								) as HTMLElement;
							badge.focus();
							return document.activeElement === badge
								? "focused"
								: `focus on ${document.activeElement?.className}`;
						},
						{ view: values.view, line: fence.line, i },
					);
					if (how === "hold") {
						for (let n = 0; n < 4; n++) await page.keyboard.down("Enter");
						await page.keyboard.up("Enter");
					} else await page.keyboard.press("Enter");
				}
				await page.waitForTimeout(250);
			} finally {
				held = await look(i);
				recorded = await page.evaluate(() => window.__seqRestore());
			}
			return { target, held, ...recorded };
		};
		const wrote = (i: number, r: { writes: string[]; target: string }) =>
			r.writes.length === 1 && r.writes[0] === sources[i]
				? ""
				: r.writes.length === 0
					? `badge ${i}: writeText not called (${r.target})`
					: `badge ${i}: writeText got ${JSON.stringify(r.writes[0].slice(0, 60))} (${r.writes.length} call(s)), want ${JSON.stringify(sources[i].slice(0, 60))}`;
		await page.mouse.move(-10, -10);
		const failed = await press(0, "click", true);
		const failedAction = values.mobile
			? "choose Copy"
			: `press ${process.platform === "darwin" ? "⌘C" : "Ctrl+C"}`;
		const failedNotice = `Could not copy the sequence. Select the block and ${failedAction}.`;
		const noticed =
			failed.notices.length === 1 && failed.notices[0] === failedNotice;
		const unchanged =
			failed.held !== null &&
			!failed.held.copied &&
			failed.held.live.every((t) => t === "");
		checks["copy-failure"] = {
			pass: failed.writes.length === 1 && noticed && unchanged,
			reason:
				failed.writes.length === 0
					? `writeText not called; click hit ${failed.target}`
					: [
							noticed
								? `notice ${JSON.stringify(failed.notices[0])}`
								: `notices ${JSON.stringify(failed.notices)}`,
							unchanged
								? "badge unchanged"
								: `badge copied ${failed.held?.copied}, live ${JSON.stringify(failed.held?.live)}`,
						].join("; "),
		};
		await page.mouse.move(-10, -10);
		const keyDoc = await park();
		const keyed = await press(0, "key");
		await unpark(keyDoc);
		const keyFaults = [
			keyed.target === "focused" ? "" : keyed.target,
			wrote(0, keyed),
			keyDoc === null || keyed.held?.doc === keyDoc
				? ""
				: "Enter changed the note",
		].filter(Boolean);
		checks["badge-key"] = {
			pass: keyFaults.length === 0,
			reason:
				keyFaults.join("; ") ||
				"Enter on the focused badge copied its record's text",
		};
		await page.waitForTimeout(1100);
		const holdDoc = await park();
		const held = await press(0, "hold");
		await unpark(holdDoc);
		checks["badge-repeat"] = {
			pass:
				held.writes.length === 1 &&
				(holdDoc === null || held.held?.doc === holdDoc),
			reason:
				held.writes.length === 1
					? holdDoc === null || held.held?.doc === holdDoc
						? "Enter held down for three repeats copied once"
						: "the held Enter changed the note"
					: `Enter held down for three repeats called writeText ${held.writes.length} time(s) (${held.target})`,
		};
		await page.waitForTimeout(1100);
		const copyFaults: string[] = [];
		const heldFaults: string[] = [];
		const sourceFaults: string[] = [];
		for (let i = 0; i < records.length; i++) {
			const doc = await park();
			const r = await press(i, "click");
			await unpark(doc);
			copyFaults.push(wrote(i, r));
			const h = r.held;
			const faults = h
				? [
						h.copied ? "" : "no is-copied",
						h.fill === h.rule ? "" : `fill ${h.fill}, want ${h.rule}`,
						h.text === h.paper ? "" : `text ${h.text}, want ${h.paper}`,
						h.divider === null || h.divider === h.paper
							? ""
							: `divider ${h.divider}, want ${h.paper}`,
						h.live.length === 1 && h.live[0] === copiedLabels[i]
							? ""
							: `live regions ${JSON.stringify(h.live)}`,
						r.notices.length === 1 && r.notices[0] === copiedLabels[i]
							? ""
							: `notices ${JSON.stringify(r.notices)}, want ${JSON.stringify(copiedLabels[i])}`,
					]
				: ["badge gone after the click"];
			if (live)
				sourceFaults.push(
					...(h === null
						? [`badge ${i}: the block left the editor after the click`]
						: [
								h.cursor === proseLine
									? ""
									: `badge ${i}: cursor moved from line ${proseLine + 1} to line ${(h.cursor ?? -1) + 1}`,
								h.doc === doc ? "" : `badge ${i}: the note changed`,
								h.editorFocus
									? ""
									: `badge ${i}: the editor lost focus to ${h.focused ? "the badge" : "another element"}`,
							]),
				);
			await page.mouse.move(-10, -10);
			await page.waitForTimeout(1000);
			const back = await look(i);
			faults.push(
				back && !back.copied && back.live.every((t) => t === "")
					? ""
					: `1.25s after the click: is-copied ${back?.copied}, live ${JSON.stringify(back?.live)}`,
			);
			const shown = faults.filter(Boolean);
			if (shown.length > 0) heldFaults.push(`badge ${i}: ${shown.join(", ")}`);
		}
		checks["badge-copy"] = {
			pass: copyFaults.every((f) => f === ""),
			reason:
				copyFaults.filter(Boolean).join("; ") ||
				`${records.length} badge(s) copied ${records.length === 1 ? "the fence's text" : "their records' text"}`,
		};
		checks["badge-held"] = {
			pass: heldFaults.length === 0,
			reason:
				heldFaults.join("; ") ||
				`filled and announced ${copiedLabels.map((l) => JSON.stringify(l)).join(", ")}, then back`,
		};
		if (live)
			checks["live-source"] = {
				pass: sourceFaults.every((f) => f === ""),
				reason:
					sourceFaults.filter(Boolean).join("; ") ||
					`the block stayed rendered, the editor kept focus, and the cursor stayed on line ${proseLine + 1}`,
			};
		if (records.length > 1) {
			const doc = await park();
			await press(0, "click");
			await page.waitForTimeout(350);
			const second = await press(1, "click");
			await page.waitForTimeout(500);
			const later = await look(1);
			const first = await look(0);
			await unpark(doc);
			await page.mouse.move(-10, -10);
			const overlapFaults = [
				second.held?.copied ? "" : "badge 1 not copied after its click",
				later?.copied ? "" : "badge 1 lost is-copied 0.75s after its click",
				later?.live.length === 1 && later.live[0] === copiedLabels[1]
					? ""
					: `0.75s after badge 1's click, 1.35s after badge 0's, live ${JSON.stringify(later?.live)}, want ${JSON.stringify(copiedLabels[1])}`,
				first?.copied ? "badge 0 still has is-copied" : "",
			].filter(Boolean);
			checks["badge-overlap"] = {
				pass: overlapFaults.length === 0,
				reason:
					overlapFaults.join("; ") ||
					`badge 1 clicked 0.6s after badge 0 still announces ${JSON.stringify(copiedLabels[1])} 0.75s later, and badge 0 is back`,
			};
			await page.waitForTimeout(1100);
		}
		if (!live) continue;
		const residueLine =
			fence.line +
			1 +
			fence.source
				.split("\n")
				.findIndex((l) => !/^\s*(>|ORIGIN|\/\/|$)/.test(l));
		const runCommand = async (line: number) => {
			const available: boolean | null = await page.evaluate((line) => {
				const w = window;
				const id = "sequence-blocks:copy-sequence-block";
				w.app.workspace.activeLeaf.view.editor.setCursor({ line, ch: 0 });
				const available = w.app.commands.findCommand(id)?.checkCallback?.(true);
				w.__seqRecord(false);
				w.app.commands.executeCommandById(id);
				return typeof available === "boolean" ? available : null;
			}, line);
			await page.waitForTimeout(250);
			const recorded: { writes: string[]; notices: string[] } =
				await page.evaluate(() => window.__seqRestore());
			return { line: line + 1, available, ...recorded };
		};
		const inside = await runCommand(residueLine);
		const outside = await runCommand(proseLine);
		(entry.facts as Record<string, unknown>).copyCommand = { inside, outside };
		const commandFaults = [
			inside.available === true
				? ""
				: `command unavailable on line ${inside.line}`,
			inside.writes.length === 1 && inside.writes[0] === fence.source
				? ""
				: `writeText got ${JSON.stringify(inside.writes.map((w) => w.slice(0, 40)))}`,
			inside.notices.length === 1 && inside.notices[0].startsWith("Copied ")
				? ""
				: `notices ${JSON.stringify(inside.notices)}`,
			outside.available === false && outside.writes.length === 0
				? ""
				: `on prose line ${outside.line} the command was available ${outside.available} and wrote ${outside.writes.length} time(s)`,
		].filter(Boolean);
		checks["copy-command"] = {
			pass: commandFaults.length === 0,
			reason:
				commandFaults.join("; ") ||
				`line ${inside.line} copied the fence's text, notice ${JSON.stringify(inside.notices[0])}; unavailable on prose line ${outside.line}`,
		};
	}
	await page.keyboard.press("Escape");
	await page.mouse.move(-10, -10);
	const thrown = await leave(state, browser, page);

	const fullLines = edges.flatMap((e) => e.lines.filter((l) => l.full));
	const fullResidues = [...new Set(fullLines.map((l) => l.residues))];
	const fullEnds = fullLines.map((l) => l.end);
	const edge = fullEnds[0];
	const edgeSpread =
		fullEnds.length > 0 ? Math.max(...fullEnds) - Math.min(...fullEnds) : 0;
	const fullFaults = [
		fullLines.length === 0
			? "no record in the note runs past one line, so no line is known to be full"
			: "",
		fullResidues.length > 1
			? `full lines hold ${fullResidues.join(", ")} residues`
			: "",
		edgeSpread > 1
			? `full lines spread ${Math.round(edgeSpread * 10) / 10}px`
			: "",
	].filter(Boolean);
	for (const e of edges) {
		(blocks[e.index].checks as Record<string, Check>)["badge-edge"] = {
			pass:
				edge !== undefined &&
				fullFaults.length === 0 &&
				e.ends.length > 0 &&
				e.ends.every((x) => Math.abs(x - edge) <= 1),
			reason: `badge right edges ${e.ends.join(", ")}; ${fullFaults.length > 0 ? fullFaults.join("; ") : `a full ${fullResidues[0]}-residue line's last cell ends at ${edge}`}`,
		};
	}

	for (const own of badgeWidths) {
		const peer = badgeWidths.find(
			(b) =>
				b.digits === own.digits && b.unit === own.unit && b.kind === own.kind,
		);
		if (!peer || peer === own) continue;
		(blocks[own.index].checks as Record<string, Check>)["badge-width"] = {
			pass: Math.abs(own.width - peer.width) <= 0.5,
			reason: `${own.width}px, block ${peer.index} with ${own.digits}-digit lengths, ${own.unit}-letter units and a ${own.kind}-letter molecule ${peer.width}px`,
		};
	}

	const failures = blocks.flatMap((b) =>
		Object.entries(b.checks as Record<string, Check>)
			.filter(([, c]) => !c.pass)
			.map(([k, c]) => `block ${b.index} ${b.language}: ${k}: ${c.reason}`),
	);
	const report = {
		run: values.run,
		note: prepared.note,
		view: values.view,
		scheme,
		size: `${width}x${height}`,
		mobile: values.mobile,
		blocks,
		failures,
		pageErrors: thrown,
	};
	const out = join(state.runDir, `seqcheck-${stem}.json`);
	writeFileSync(out, JSON.stringify(report, null, 2));
	console.log(JSON.stringify(report, null, 2));
	for (const f of failures) console.log(`FAIL ${f}`);
	console.log(`REPORT ${out}`);
	const failed = failures.length + thrown.length;
	console.log(failed === 0 ? "SEQCHECK ok" : `SEQCHECK fail ${failed}`);
	if (failed > 0) process.exit(1);
}
