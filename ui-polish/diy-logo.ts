/**
 * Startup header: the DIY plague-doctor logo (transparent background) as a
 * small Kitty image, plus a project-aware info panel. The art is embedded in
 * `diy-logo-art.ts` (regenerate it with `diy-logo.py`), so nothing is read
 * from disk at runtime. Terminals without Kitty graphics fall back to a
 * half-block version of the same art. Herdr's Kitty layer is a black box, so
 * that fallback is the one it should hit.
 *
 * Must exclude `@bachi/pi-coder` `extensions/startup-logo/**` or that package
 * loads later and paints the pi mark over this. `PI_LOGO=off` skips it.
 */
import type { ExtensionAPI, ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import { getAgentDir, InteractiveMode, keyHint, keyText, rawKeyHint, VERSION } from "@earendil-works/pi-coding-agent";
import { allocateImageId, getCapabilities, getCellDimensions, getPngDimensions, renderImage, truncateToWidth } from "@earendil-works/pi-tui";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { LOGO_PNG_B64, SPRITE, SPRITE_RGB } from "./diy-logo-art.ts";

export const ART_COLS = SPRITE[0]?.length ?? 0;
export const NARROW_AT = 64;
export const LOGO_ROWS = 10;
const LOGO_COLS = 36;
const INDENT = " ";
const GAP = 2;
const ANSI = /\u001b\[[0-9;]*m/g;

const CHIPS = ["255;106;213", "255;209;0", "0;229;255", "0;159;232", "230;0;18", "247;247;247"];
const HIDDEN = new Set(["Context", "Skills", "Prompts", "Extensions", "Themes"]);
const SUPPRESS_KEY = Symbol.for("sonderlau.diy-logo.bootSuppress");
const BOOT_SUPPRESSED_KEY = Symbol.for("sonderlau.diy-logo.bootSuppressed");
const PRUNER_KEY = Symbol.for("sonderlau.diy-logo.pruner");

export interface HeaderTheme {
	fg(color: string, text: string): string;
	bold(text: string): string;
	name?: string;
}

export interface HomeFacts {
	version: string;
	model: string;
	cwd: string;
	themeName: string;
	sessions: string;
	os: string;
	shell: string;
	term: string;
	cpu: string;
	ram: string;
	up: string;
	keys?: string;
	project?: ProjectFacts;
}

export const GREETING_NAME = "Baitian";

/**
 * Nerd Font code points, all from the Material Design set (`nf-md-*`) so stroke
 * weight and size match. Mixing Font Awesome / Powerline / devicons looked uneven.
 */
export const ICONS = {
	greet: "\u{F1822}", // nf-md-hand_wave_outline
	model: "\u{F167A}", // nf-md-robot_outline
	dir: "\u{F0DCF}", // nf-md-folder_open_outline
	branch: "\u{F062C}", // nf-md-source_branch
	commit: "\u{F0718}", // nf-md-source_commit
	context: "\u{F09EE}", // nf-md-file_document_outline
	stack: "\u{F01A7}", // nf-md-cube_outline
	runs: "\u{F02DA}", // nf-md-history
	theme: "\u{F0E0C}", // nf-md-palette_outline
};

/** Palette lifted from the plague-doctor art: the red cross eye and the beak's parchment. */
const CROSS_RED = "224;60;60";
const PARCHMENT = "222;212;196";
const tint = (rgb: string, text: string): string => `\x1b[38;2;${rgb}m${text}\x1b[39m`;

export interface GitFacts {
	branch: string;
	ahead: number;
	behind: number;
	staged: number;
	modified: number;
	untracked: number;
	conflicts: number;
}

export interface ProjectFacts {
	git?: GitFacts;
	commit?: { hash: string; subject: string; age: string };
	stack: string[];
	context: string[];
}

const STACK_MARKERS: ReadonlyArray<readonly [file: string, label: string]> = [
	["package.json", "node"],
	["tsconfig.json", "ts"],
	["pnpm-lock.yaml", "pnpm"],
	["yarn.lock", "yarn"],
	["bun.lock", "bun"],
	["package-lock.json", "npm"],
	["pyproject.toml", "python"],
	["uv.lock", "uv"],
	["Cargo.toml", "rust"],
	["go.mod", "go"],
];
const CONTEXT_FILES = ["AGENTS.md", "CLAUDE.md"];
const GIT_FLAGS: ReadonlyArray<readonly [key: Exclude<keyof GitFacts, "branch">, color: string, mark: string]> = [
	["staged", "success", "+"],
	["modified", "warning", "~"],
	["untracked", "muted", "?"],
	["conflicts", "warning", "!"],
	["ahead", "accent", "↑"],
	["behind", "accent", "↓"],
];

interface Prunable {
	children: unknown[];
	addChild(child: unknown): void;
}

interface SuppressRecord {
	release: () => void;
}

const isOff = (name: string): boolean => (process.env[name] ?? "").trim().toLowerCase() === "off";
const logoEnabled = (): boolean => !isOff("PI_LOGO");
const bootSuppressEnabled = (): boolean => !isOff("PI_LOGO_BOOT_SUPPRESS");

export function builtInHeaderSuppressed(): boolean {
	try {
		return (globalThis as { [BOOT_SUPPRESSED_KEY]?: unknown })[BOOT_SUPPRESSED_KEY] === true;
	} catch {
		return false;
	}
}

function paint(top: string, bottom: string): string {
	const upper = SPRITE_RGB[top];
	const lower = SPRITE_RGB[bottom];
	if (!upper && !lower) return " ";
	if (upper && lower) return `\x1b[38;2;${upper};48;2;${lower}m▀\x1b[0m`;
	if (upper) return `\x1b[38;2;${upper}m▀\x1b[0m`;
	return `\x1b[38;2;${lower}m▄\x1b[0m`;
}

export function logoArt(): string[] {
	const lines: string[] = [];
	for (let y = 0; y < SPRITE.length; y += 2) {
		const top = SPRITE[y] ?? "";
		const bottom = SPRITE[y + 1] ?? "";
		let line = "";
		for (let x = 0; x < ART_COLS; x++) line += paint(top[x] ?? ".", bottom[x] ?? ".");
		lines.push(line);
	}
	return lines;
}

export function sessionDirFor(cwd: string, agentDir: string): string {
	const resolved = path.resolve(cwd);
	const safe = `--${resolved.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`;
	return path.join(agentDir, "sessions", safe);
}

export function countSessionFiles(names: readonly string[]): number {
	let n = 0;
	for (const name of names) if (name.endsWith(".jsonl")) n++;
	return n;
}

export function shortenCwd(cwd: string, home = os.homedir()): string {
	if (home && (cwd === home || cwd.startsWith(home + path.sep))) return `~${cwd.slice(home.length)}`;
	return cwd;
}

export function displayCwd(cwd: string, env: NodeJS.ProcessEnv = process.env, home = os.homedir()): string {
	return env.PI_WORKSPACE_HOST || shortenCwd(cwd, home);
}

export function formatUptime(seconds: number): string {
	const s = Math.max(0, Math.floor(seconds));
	const d = Math.floor(s / 86400);
	const h = Math.floor((s % 86400) / 3600);
	const m = Math.floor((s % 3600) / 60);
	if (d > 0) return `${d}d ${h}h`;
	if (h > 0) return `${h}h ${m}m`;
	return `${m}m`;
}

export function formatRam(freeBytes: number, totalBytes: number): string {
	const gb = (n: number) => (n / 1024 ** 3).toFixed(1);
	const used = Math.max(0, totalBytes - freeBytes);
	const pct = totalBytes > 0 ? Math.round((used / totalBytes) * 100) : 0;
	return `${gb(used)} / ${gb(totalBytes)} GB (${pct}%)`;
}

function colorChips(): string {
	return CHIPS.map((rgb) => `\x1b[38;2;${rgb}m█\x1b[0m`).join("");
}

export function sidebarLines(theme: HeaderTheme, facts: HomeFacts): string[] {
	const row = (icon: string, label: string, value: string) =>
		`${theme.fg("accent", icon)} ${theme.fg("dim", label.padEnd(5))} ${value}`;
	const lines = [
		`${theme.fg("accent", "★")} ${theme.bold("PI // HOME")} ${theme.fg("dim", "─".repeat(12))}`,
		row("♥", "VER", facts.version),
		row("◆", "MODEL", facts.model),
		row("▶", "DIR", facts.cwd),
		row("▣", "THEME", facts.themeName),
		row("✦", "SESS", facts.sessions),
		row("◈", "OS", facts.os),
		row("▶", "SHELL", facts.shell),
		row("▣", "TERM", facts.term),
		row("✦", "CPU", facts.cpu),
		row("✦", "RAM", facts.ram),
		row("✦", "UP", facts.up),
	];
	if (facts.keys) lines.push(row("✦", "KEYS", facts.keys));
	lines.push(colorChips());
	return lines;
}

/** Parse `git status --porcelain=v2 --branch`. Unknown lines are skipped so newer git headers stay harmless. */
export function parseGitStatus(out: string): GitFacts {
	const git: GitFacts = { branch: "", ahead: 0, behind: 0, staged: 0, modified: 0, untracked: 0, conflicts: 0 };
	let oid = "";
	for (const line of out.split("\n")) {
		if (line.startsWith("# branch.oid ")) oid = line.slice("# branch.oid ".length);
		else if (line.startsWith("# branch.head ")) git.branch = line.slice("# branch.head ".length);
		else if (line.startsWith("# branch.ab ")) {
			const ab = /^# branch\.ab \+(\d+) -(\d+)$/.exec(line);
			if (ab) {
				git.ahead = Number(ab[1]);
				git.behind = Number(ab[2]);
			}
		} else if (line.startsWith("? ")) git.untracked++;
		else if (line.startsWith("u ")) git.conflicts++;
		else if (line.startsWith("1 ") || line.startsWith("2 ")) {
			const xy = line.split(" ")[1] ?? "..";
			if (xy[0] !== ".") git.staged++;
			if (xy[1] !== ".") git.modified++;
		}
	}
	if (git.branch === "(detached)") git.branch = `detached@${oid.slice(0, 7)}`;
	return git;
}

function runGit(cwd: string, args: string[]): string | undefined {
	try {
		return execFileSync("git", args, {
			cwd,
			encoding: "utf8",
			timeout: 1000,
			stdio: ["ignore", "pipe", "ignore"],
			env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
		});
	} catch {
		// Not a repo, git missing, no commits yet, or slower than 1s: all legitimate, the git rows are just left out.
		return undefined;
	}
}

// ponytail: synchronous startup snapshot (two git calls, 1s cap each). If big repos stall startup, switch to pi.exec + tui.requestRender.
export function readProjectFacts(cwd: string): ProjectFacts {
	const status = runGit(cwd, ["status", "--porcelain=v2", "--branch"]);
	const log = status === undefined ? undefined : runGit(cwd, ["log", "-1", "--format=%h%x1f%s%x1f%cr"]);
	const [hash, subject, age] = log?.trim().split("\x1f") ?? [];
	return {
		git: status === undefined ? undefined : parseGitStatus(status),
		commit: hash && subject && age ? { hash, subject, age } : undefined,
		stack: STACK_MARKERS.filter(([file]) => existsSync(path.join(cwd, file))).map(([, label]) => label),
		context: CONTEXT_FILES.filter((file) => existsSync(path.join(cwd, file))),
	};
}

function gitFlags(theme: HeaderTheme, git: GitFacts): string {
	const flags = GIT_FLAGS.filter(([key]) => git[key] > 0).map(([key, color, mark]) => theme.fg(color, `${mark}${git[key]}`));
	return flags.length > 0 ? flags.join(" ") : theme.fg("success", "✓");
}

export const GREETING = `Greetings, ${GREETING_NAME} !`;

/**
 * Terminal cells have one fixed size, so the title can't use a bigger font:
 * it gets bold, the brand colours and a rule under it instead.
 */
export function compactSidebarLines(theme: HeaderTheme, facts: HomeFacts): string[] {
	// One icon colour for every row; only git flags carry meaning colours.
	const row = (icon: string, value: string) => `${tint(CROSS_RED, icon)}  ${value}`;
	const text = (value: string) => tint(PARCHMENT, value);
	const dot = theme.fg("dim", " · ");
	const { git, commit, stack = [], context = [] } = facts.project ?? {};
	const [modelName = "", ...effort] = facts.model.split(" · ");
	const lines = [
		`${tint(CROSS_RED, ICONS.greet)}  ${theme.bold(tint(PARCHMENT, "Greetings, "))}${theme.bold(tint(CROSS_RED, GREETING_NAME))}${theme.bold(tint(PARCHMENT, " !"))}`,
		theme.fg("dim", "─".repeat(GREETING.length + 3)),
		row(ICONS.model, [theme.bold(text(modelName)), ...effort.map((e) => theme.fg("dim", e))].join(dot)),
		row(ICONS.dir, text(facts.cwd)),
	];
	if (git) lines.push(row(ICONS.branch, `${text(git.branch)}  ${gitFlags(theme, git)}`));
	if (commit) lines.push(row(ICONS.commit, `${theme.fg("dim", commit.hash)} ${text(commit.subject)}${theme.fg("dim", ` · ${commit.age}`)}`));
	// ponytail: context files are looked up in cwd only; pi also reads parent dirs, add the walk if that matters.
	if (context.length > 0) lines.push(row(ICONS.context, context.map(text).join(dot)));
	if (stack.length > 0) lines.push(row(ICONS.stack, stack.map(text).join(dot)));
	lines.push(`${row(ICONS.runs, text(facts.sessions))}    ${tint(CROSS_RED, ICONS.theme)}  ${theme.fg("dim", facts.themeName)}`);
	return lines;
}

export function composeHome(art: readonly string[], sidebar: readonly string[], width: number, leading: boolean): string[] {
	const lines: string[] = [];
	if (leading) lines.push("");
	if (width < NARROW_AT) {
		for (const line of art) lines.push(INDENT + line);
		return lines;
	}
	const sideRoom = Math.max(1, width - INDENT.length - ART_COLS - GAP);
	const rows = Math.max(art.length, sidebar.length);
	for (let i = 0; i < rows; i++) {
		const left = art[i] ?? " ".repeat(ART_COLS);
		const right = sidebar[i] ? truncateToWidth(sidebar[i], sideRoom, "…") : "";
		lines.push(right ? `${INDENT}${left}${" ".repeat(GAP)}${right}` : `${INDENT}${left}`);
	}
	return lines;
}

export interface PlacedImage {
	sequence: string;
	columns: number;
	rows: number;
}

/** Image sequence stays alone on line 0 so the TUI can treat it as an image line. */
export function composeKittyHome(image: PlacedImage, sidebar: readonly string[], width: number, leading: boolean): string[] {
	const lines: string[] = [];
	if (leading) lines.push("");
	lines.push(image.sequence);
	const showSide = width >= image.columns + GAP + 24;
	const sideRoom = Math.max(1, width - INDENT.length - image.columns - GAP);
	const body = image.rows - 1;
	const pad = " ".repeat(INDENT.length + image.columns + GAP);
	const offset = showSide ? Math.max(0, Math.floor((body - sidebar.length) / 2)) : 0;
	for (let i = 0; i < body; i++) {
		const right = showSide ? sidebar[i - offset] : undefined;
		const line = right ? truncateToWidth(right, sideRoom, "…") : "";
		lines.push(line ? pad + line : "");
	}
	return lines;
}

export function sectionTitleOf(line: unknown): string | undefined {
	if (typeof line !== "string") return undefined;
	const title = /^\[([^[\]]+)\]$/.exec(line.replace(ANSI, "").trim())?.[1]?.trim();
	return title || undefined;
}

function firstRenderedLine(component: unknown): unknown {
	try {
		if (component === null || typeof component !== "object") return undefined;
		const render = (component as { render?: unknown }).render;
		if (typeof render !== "function") return undefined;
		const lines = (render as (width: number) => unknown).call(component, 200);
		return Array.isArray(lines) ? lines[0] : undefined;
	} catch {
		return undefined;
	}
}

function isHiddenComponent(component: unknown): boolean {
	const title = sectionTitleOf(firstRenderedLine(component));
	return title !== undefined && HIDDEN.has(title);
}

function isBlankComponent(component: unknown): boolean {
	const line = firstRenderedLine(component);
	return line === "";
}

/** Drop the five startup resource sections. Diagnostic sections stay. */
export function attachSectionPruner(container: Prunable): void {
	const holder = container as Prunable & { [PRUNER_KEY]?: SuppressRecord };
	holder[PRUNER_KEY]?.release();
	const original = container.addChild.bind(container);
	let dropBlank = false;
	const release = (): void => {
		if (holder[PRUNER_KEY]?.release !== release) return;
		container.addChild = original;
		delete holder[PRUNER_KEY];
	};
	// shortcut: does not remove the spacer pi inserts before [Context]; upgrade if that blank line shows
	for (let i = container.children.length - 1; i >= 0; i--) {
		if (!isHiddenComponent(container.children[i])) continue;
		container.children.splice(i, 1);
		if (i < container.children.length && isBlankComponent(container.children[i])) container.children.splice(i, 1);
	}
	container.addChild = (child: unknown) => {
		try {
			if (isHiddenComponent(child)) {
				dropBlank = true;
				return;
			}
			if (dropBlank) {
				dropBlank = false;
				if (isBlankComponent(child)) return;
			}
		} catch {
			// Unreadable child: keep it.
		}
		original(child);
	};
	holder[PRUNER_KEY] = { release };
}

function findParent(root: unknown, target: unknown, depth = 0): { children: unknown[] } | undefined {
	if (depth > 6 || root === null || typeof root !== "object") return undefined;
	const children = (root as { children?: unknown }).children;
	if (!Array.isArray(children)) return undefined;
	if (children.includes(target)) return root as { children: unknown[] };
	for (const child of children) {
		const found = findParent(child, target, depth + 1);
		if (found) return found;
	}
	return undefined;
}

function hideStartupList(root: unknown, header: unknown): void {
	const headerContainer = findParent(root, header);
	if (!headerContainer) return;
	const document = findParent(root, headerContainer);
	if (!document) return;
	const index = document.children.indexOf(headerContainer);
	const resources = document.children[index + 1] as Prunable | undefined;
	if (!resources || typeof resources.addChild !== "function" || !Array.isArray(resources.children)) return;
	attachSectionPruner(resources);
}

function suppressBuiltInHeader(headerClass: unknown): (() => void) | undefined {
	const proto = (headerClass as { prototype?: { shouldShowStartupHeader?: () => boolean } } | undefined)?.prototype;
	if (!proto || typeof proto.shouldShowStartupHeader !== "function") return undefined;
	const holder = proto as { shouldShowStartupHeader: () => boolean; [SUPPRESS_KEY]?: SuppressRecord };
	holder[SUPPRESS_KEY]?.release();
	const original = proto.shouldShowStartupHeader;
	const hadOwn = Object.prototype.hasOwnProperty.call(proto, "shouldShowStartupHeader");
	let released = false;
	const release = (): void => {
		if (released) return;
		released = true;
		try {
			if (holder[SUPPRESS_KEY]?.release === release) delete holder[SUPPRESS_KEY];
			if (hadOwn) proto.shouldShowStartupHeader = original;
			else delete (proto as { shouldShowStartupHeader?: unknown }).shouldShowStartupHeader;
		} catch {
			// Read-only prototype: wrapper passes through once released.
		}
	};
	proto.shouldShowStartupHeader = function (this: { options?: { verbose?: boolean } }): boolean {
		if (released) return original.call(this);
		if (this?.options?.verbose === true) return original.call(this);
		try {
			(globalThis as { [BOOT_SUPPRESSED_KEY]?: unknown })[BOOT_SUPPRESSED_KEY] = true;
		} catch {
			// Frozen global: this process still skips the built-in header.
		}
		return false;
	};
	holder[SUPPRESS_KEY] = { release };
	return release;
}

function keyLine(theme: HeaderTheme): string | undefined {
	try {
		return [
			keyHint("app.interrupt", "interrupt"),
			rawKeyHint(`${keyText("app.clear")}/${keyText("app.exit")}`, "clear/exit"),
			rawKeyHint("/", "commands"),
			rawKeyHint("!", "bash"),
		].join(theme.fg("muted", " · "));
	} catch {
		return undefined;
	}
}

function sessionCount(cwd: string): string {
	// shortcut: ignores --session-dir / sessionDir setting; upgrade if that setting is used
	try {
		return `${countSessionFiles(readdirSync(sessionDirFor(cwd, getAgentDir())))} runs`;
	} catch {
		return "—";
	}
}

function cpuLine(): string {
	const cpus = os.cpus();
	const model = (cpus[0]?.model ?? "unknown").replace(/\s+/g, " ").trim();
	return `${model} (${cpus.length})`;
}

function renderHome(theme: Theme, ctx: ExtensionContext, width: number, project: ProjectFacts): string[] {
	let model = "—";
	let effort = "";
	try {
		model = ctx.model?.id ?? "—";
		effort = ctx.thinkingLevel ? ` · ${ctx.thinkingLevel}` : "";
	} catch {
		model = "—";
		effort = "";
	}
	const facts: HomeFacts = {
		version: `pi v${VERSION}`,
		model: `${model}${effort}`,
		cwd: displayCwd(ctx.cwd),
		themeName: theme.name ?? "—",
		sessions: sessionCount(ctx.cwd),
		os: `${os.type()} ${os.release()}`,
		shell: path.basename(process.env.SHELL || "unknown"),
		term: process.env.TERM_PROGRAM || process.env.TERM || "unknown",
		cpu: cpuLine(),
		ram: formatRam(os.freemem(), os.totalmem()),
		up: formatUptime(os.uptime()),
		keys: keyLine(theme),
		project,
	};
	const sidebar = compactSidebarLines(theme, facts);
	const wide = Math.max(1, width);
	const leading = builtInHeaderSuppressed();
	if (wide >= NARROW_AT) {
		const image = placeFace();
		if (image) return composeKittyHome(image, sidebar, wide, leading);
	}
	return composeHome(logoArt(), sidebar, wide, leading);
}

let placed: { key: string; image: PlacedImage } | undefined;
let faceId: number | undefined;

function placeFace(): PlacedImage | null {
	try {
		if (getCapabilities().images !== "kitty") return null;
		const dims = getPngDimensions(LOGO_PNG_B64);
		if (!dims) return null;
		const cells = getCellDimensions();
		const key = `${cells.widthPx}x${cells.heightPx}`;
		if (placed?.key === key) return placed.image;
		faceId ??= allocateImageId();
		const rendered = renderImage(LOGO_PNG_B64, dims, {
			maxWidthCells: LOGO_COLS,
			maxHeightCells: LOGO_ROWS,
			imageId: faceId,
			moveCursor: false,
		});
		if (!rendered) return null;
		const image = { sequence: rendered.sequence, columns: rendered.columns, rows: rendered.rows };
		placed = { key, image };
		return image;
	} catch {
		return null;
	}
}

export default function diyLogo(pi: ExtensionAPI): void {
	const releaseSuppress = logoEnabled() && bootSuppressEnabled() ? suppressBuiltInHeader(InteractiveMode) : undefined;
	const install = (ctx: ExtensionContext) => {
		if (ctx.mode !== "tui" || !logoEnabled()) {
			releaseSuppress?.();
			return;
		}
		const project = readProjectFacts(ctx.cwd);
		let mounted: { tui: unknown; component: unknown } | undefined;
		ctx.ui.setHeader((tui, theme) => {
			const component = {
				invalidate() {},
				render(width: number) {
					return renderHome(theme, ctx, width, project);
				},
			};
			mounted = { tui, component };
			return component;
		});
		releaseSuppress?.();
		if (mounted) hideStartupList(mounted.tui, mounted.component);
	};
	pi.on("session_start", (_event, ctx) => install(ctx));
	pi.on("session_tree", (_event, ctx) => install(ctx));
}
