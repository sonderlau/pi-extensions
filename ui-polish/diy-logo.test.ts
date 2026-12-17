import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
	ART_COLS,
	GREETING,
	ICONS,
	NARROW_AT,
	attachSectionPruner,
	composeHome,
	composeKittyHome,
	compactSidebarLines,
	countSessionFiles,
	logoArt,
	parseGitStatus,
	sectionTitleOf,
	sessionDirFor,
	sidebarLines,
	type HeaderTheme,
	type HomeFacts,
	type ProjectFacts,
	displayCwd,
} from "./diy-logo.ts";
import { LOGO_PNG_B64, SPRITE } from "./diy-logo-art.ts";

const theme: HeaderTheme = {
	fg: (_color, text) => text,
	bold: (text) => text,
	name: "pi-coder-nightfox",
};

const facts: HomeFacts = {
	version: "pi v1.9.0",
	model: "grok-4.7 · high",
	cwd: "~/Dev/pi-agent",
	themeName: "pi-coder-nightfox",
	sessions: "3 runs",
	os: "Darwin 25.0.0",
	shell: "fish",
	term: "ghostty",
	cpu: "Apple M (8)",
	ram: "8.0 / 16.0 GB (50%)",
	up: "1d 2h",
	keys: "ctrl+c interrupt",
};

function plain(line: string): string {
	return line.replace(/\u001b\[[0-9;]*m/g, "");
}

describe("diy logo", () => {
	it("sprite rows are even and ART_COLS wide", () => {
	it("shows the SSH host instead of the local launcher path in pir", () => {
		assert.equal(displayCwd("/Users/x/.pi/remote-launch", { PI_WORKSPACE_HOST: "wingman" }, "/Users/x"), "wingman");
		assert.equal(displayCwd("/Users/x/Dev/pi-agent", {}, "/Users/x"), "~/Dev/pi-agent");
	});
		assert.equal(SPRITE.length % 2, 0);
		for (const row of SPRITE) assert.equal(row.length, ART_COLS);
		const art = logoArt();
		assert.equal(art.length, SPRITE.length / 2);
		for (const line of art) assert.equal(plain(line).length, ART_COLS);
	});

	it("embeds a transparent PNG and a sprite with a transparent corner, so no file is read at runtime", () => {
		const png = Buffer.from(LOGO_PNG_B64, "base64");
		assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
		assert.equal(png[25], 6, "IHDR colour type 6 = RGBA");
		assert.equal(SPRITE[0]?.[0], ".");
	});

	it("wide header joins the sidebar to the right of the art", () => {
		const lines = composeHome(logoArt(), sidebarLines(theme, facts), 80, false);
		assert.match(lines[0], /PI \/\/ HOME/);
		assert.match(lines[0], /▀/);
		assert.ok(lines.some((line) => line.includes("3 runs")));
		assert.ok(lines.some((line) => line.includes("Darwin 25.0.0")));
	});

	it("narrow terminals keep the art and drop the sidebar", () => {
		const lines = composeHome(logoArt(), sidebarLines(theme, facts), NARROW_AT - 1, false);
		assert.ok(lines.some((line) => line.includes("▀")));
		assert.equal(lines.some((line) => line.includes("PI // HOME")), false);
	});

	it("compact sidebar leads with model and dir, then git and project context", () => {
		const project: ProjectFacts = {
			git: { branch: "main", ahead: 1, behind: 0, staged: 2, modified: 18, untracked: 10, conflicts: 0 },
			commit: { hash: "18536c4", subject: "feat(ui-polish): add a request-only step ledger", age: "2 days ago" },
			stack: ["node", "pnpm"],
			context: ["AGENTS.md", "CLAUDE.md"],
		};
		assert.deepEqual(compactSidebarLines(theme, { ...facts, project }).map(plain), [
			`${ICONS.greet}  Greetings, Baitian !`,
			"─".repeat(23),
			`${ICONS.model}  grok-4.7 · high`,
			`${ICONS.dir}  ~/Dev/pi-agent`,
			`${ICONS.branch}  main  +2 ~18 ?10 ↑1`,
			`${ICONS.commit}  18536c4 feat(ui-polish): add a request-only step ledger · 2 days ago`,
			`${ICONS.context}  AGENTS.md · CLAUDE.md`,
			`${ICONS.stack}  node · pnpm`,
			`${ICONS.runs}  3 runs    ${ICONS.theme}  pi-coder-nightfox`,
		]);
		assert.equal(GREETING, "Greetings, Baitian !");
	});

	it("compact sidebar omits git rows outside a repo and marks a clean tree", () => {
		assert.deepEqual(compactSidebarLines(theme, facts).map(plain), [
			`${ICONS.greet}  Greetings, Baitian !`,
			"─".repeat(23),
			`${ICONS.model}  grok-4.7 · high`,
			`${ICONS.dir}  ~/Dev/pi-agent`,
			`${ICONS.runs}  3 runs    ${ICONS.theme}  pi-coder-nightfox`,
		]);
		const clean: ProjectFacts = {
			git: { branch: "main", ahead: 0, behind: 0, staged: 0, modified: 0, untracked: 0, conflicts: 0 },
			stack: [],
			context: [],
		};
		assert.deepEqual(compactSidebarLines(theme, { ...facts, project: clean }).map(plain).slice(4, 5), [`${ICONS.branch}  main  ✓`]);
	});

	it("parses git status porcelain v2", () => {
		const out = [
			"# branch.oid 18536c4aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
			"# branch.head main",
			"# branch.upstream origin/main",
			"# branch.ab +2 -1",
			"1 M. N... 100644 100644 100644 aaa bbb staged.ts",
			"1 .M N... 100644 100644 100644 aaa bbb dirty.ts",
			"1 MM N... 100644 100644 100644 aaa bbb both.ts",
			"2 R. N... 100644 100644 100644 aaa bbb R100 new.ts\told.ts",
			"u UU N... 100644 100644 100644 100644 aaa bbb ccc conflict.ts",
			"? new.txt",
			"? other.txt",
			"! ignored.log",
		].join("\n");
		assert.deepEqual(parseGitStatus(out), {
			branch: "main",
			ahead: 2,
			behind: 1,
			staged: 3,
			modified: 2,
			untracked: 2,
			conflicts: 1,
		});
		assert.equal(parseGitStatus("# branch.oid abcdef0123456\n# branch.head (detached)\n").branch, "detached@abcdef0");
	});

	it("encodes cwd the way pi stores sessions", () => {
		assert.equal(
			sessionDirFor("/Users/sonderlau/Dev/pi-agent", "/Users/sonderlau/.pi/agent"),
			"/Users/sonderlau/.pi/agent/sessions/--Users-sonderlau-Dev-pi-agent--",
		);
		assert.equal(countSessionFiles(["a.jsonl", "notes.txt", "b.jsonl"]), 2);
	});

	it("drops startup resource sections and keeps diagnostics", () => {
		assert.equal(sectionTitleOf("[Skills]"), "Skills");
		assert.equal(sectionTitleOf("[Skill conflicts]"), "Skill conflicts");
		const container = {
			children: [] as unknown[],
			addChild(child: unknown) {
				this.children.push(child);
			},
		};
		attachSectionPruner(container);
		container.addChild({ render: () => ["[Skills]"] });
		container.addChild({ render: () => [""] });
		container.addChild({ render: () => ["[Extension issues]"] });
		assert.equal(container.children.length, 1);
		assert.equal(sectionTitleOf((container.children[0] as { render: () => string[] }).render()[0]), "Extension issues");
	});

	it("keeps the kitty sequence on its own line and pads the sidebar", () => {
		const sequence = "\x1b_Ga=T;AAAA\x1b\\";
		const lines = composeKittyHome({ sequence, columns: 12, rows: 6 }, ["PI // HOME", "ver"], 80, false);
		assert.equal(lines[0], sequence);
		assert.equal(lines[0].includes("PI // HOME"), false);
		assert.equal(lines[1], "");
		assert.match(lines[2], /^ {15}PI \/\/ HOME/);
		assert.equal(lines.length, 6);
	});
});
