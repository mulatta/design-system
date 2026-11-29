import type { EditorView } from "@codemirror/view";
import type {
	App,
	Command,
	DataAdapter,
	Editor,
	MarkdownPreviewView,
	MarkdownView,
	Vault,
	Workspace,
	WorkspaceLeaf,
} from "obsidian";

export type Box = { x: number; y: number; w: number; h: number };
export type Measured = { root: Box; boxes: Record<string, Box | null> };

export type Rgba = [number, number, number, number];

export type JoinKind = "cut" | "mark";
export type Band = { top: number; bottom: number };
export type JoinSite = {
	key: string;
	label: string;
	colour: string;
	join: number;
	before: [number, number];
	after: [number, number];
	top: number;
	bottom: number;
	slope: number;
};

export type PairProbe = {
	at: string;
	more?: string;
	on?: string;
	pseudo?: "::before" | "::after" | "::marker";
};
export type PairRow = {
	id: string;
	probe: PairProbe;
	props: string[];
	nested?: true;
};
export type PairItem = { label: string; values: Record<string, string> };
export type CodeSpan = { to: number; kind: string; style: string };
export type CodeBlock = { language: string; text: string; spans: CodeSpan[] };

interface HarnessEditor extends Editor {
	cm: EditorView;
}

interface HarnessPreview extends MarkdownPreviewView {
	renderer: {
		previewEl: HTMLElement;
		sections: { el: HTMLElement; start: { line: number } }[];
	};
}

interface HarnessMarkdownView extends MarkdownView {
	editor: HarnessEditor;
	previewMode: HarnessPreview;
}

interface HarnessLeaf extends WorkspaceLeaf {
	view: HarnessMarkdownView;
}

interface HarnessWorkspace extends Workspace {
	activeLeaf: HarnessLeaf;
	getLeavesOfType(viewType: "markdown"): HarnessLeaf[];
	getLeavesOfType(viewType: string): WorkspaceLeaf[];
}

interface HarnessVault extends Vault {
	adapter: DataAdapter & { basePath: string };
}

interface HarnessApp extends App {
	workspace: HarnessWorkspace;
	vault: HarnessVault;
	isMobile: boolean;
	emulateMobile(mobile: boolean): void;
	changeTheme?: (id: string) => void;
	customCss: {
		theme: string;
		enabledSnippets: Set<string>;
		styleEl: HTMLStyleElement;
	};
	commands: {
		executeCommandById(id: string): boolean;
		findCommand(id: string): Command | undefined;
	};
	plugins: {
		plugins: Record<string, { _loaded: boolean }>;
		setEnable(enabled: boolean): Promise<void>;
		loadManifests(): Promise<void>;
		disablePlugin(id: string): Promise<void>;
		enablePluginAndSave(id: string): Promise<void>;
	};
}

interface RemoteWindow {
	webContents: { setBackgroundThrottling(allowed: boolean): void };
	setOpacity(opacity: number): void;
	getOpacity(): number;
	setIgnoreMouseEvents(ignore: boolean): void;
	setFocusable(focusable: boolean): void;
	setAlwaysOnTop(flag: boolean, level: "screen-saver"): void;
	setVisibleOnAllWorkspaces(
		visible: boolean,
		options: { visibleOnFullScreen: boolean },
	): void;
	showInactive(): void;
}

interface Remote {
	BrowserWindow: { getAllWindows(): RemoteWindow[] };
	getCurrentWindow(): RemoteWindow;
}

type RingBefore = { ring: string; background: string };

declare global {
	interface Window {
		app: HarnessApp;
		require(id: "@electron/remote"): Remote;
		__wgErrors: string[];
		__wgScrollSettled: number;
		__wgFind(selector: string, last?: boolean): Promise<Element | null>;
		__wgParse(css: string): Rgba;
		__wgOver(top: Rgba, under: Rgba): Rgba;
		__wgGround(el: Element): Rgba;
		__wgJoinNext(
			selector: string,
			kind: JoinKind,
			colour: string,
			seen: string[],
		): Promise<JoinSite | null>;
		__wgJoinBands(
			data: string,
			clip: { x: number; y: number; width: number },
			site: JoinSite,
		): Promise<{ before: Band | null; after: Band | null }>;
		__ring(el: Element): string;
		__before: WeakMap<Element, RingBefore>;
		__wgForeign: number;
		__wgUnwatch?: () => void;
		__embedAt(pos: number): Element | null;
		__seqFind(view: string, line: number): HTMLElement | null;
		__seqRecord(fail: boolean): void;
		__seqWrites: string[];
		__seqOwn: PropertyDescriptor | undefined;
		__seqRestore(): { writes: string[]; notices: string[] };
		__wgPairs(
			view: string,
			rows: readonly PairRow[],
		): Record<string, PairItem[]>;
		__wgCode(view: string): CodeBlock[];
	}
}
