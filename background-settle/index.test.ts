import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import backgroundSettle, { extractAcpRunId, isFinalAssistantMessage } from "./index.ts";

type Handler = (event: any) => any;

function assistantFinal(text = "final answer") {
	return {
		role: "assistant",
		stopReason: "stop",
		content: [{ type: "text", text }],
	};
}

function createHarness() {
	const handlers = new Map<string, Handler[]>();
	const busHandlers = new Map<string, Array<(frame: unknown) => void>>();
	const tools = new Map<string, any>();
	const sent: Array<{ message: any; options: any }> = [];
	let tasks: any[] = [];

	const on = (name: string, handler: Handler) => {
		const list = handlers.get(name) ?? [];
		list.push(handler);
		handlers.set(name, list);
	};
	const events = {
		on(channel: string, handler: (frame: unknown) => void) {
			const list = busHandlers.get(channel) ?? [];
			list.push(handler);
			busHandlers.set(channel, list);
			return () => {
				const index = list.indexOf(handler);
				if (index >= 0) list.splice(index, 1);
			};
		},
		emit(channel: string, frame: unknown) {
			for (const handler of busHandlers.get(channel) ?? []) handler(frame);
			if (channel === "pi-background-tasks:request:v1") {
				const request = frame as any;
				const responseTasks = tasks;
				queueMicrotask(() => {
					for (const handler of busHandlers.get("pi-background-tasks:response:v1") ?? []) {
						handler({
							schema_version: "pi-background-tasks.extension-response.v1",
							request_id: request.request_id,
							operation: "status",
							ok: true,
							result: { tasks: responseTasks },
						});
					}
				});
			}
		},
	};

	const pi = {
		on,
		events,
		registerTool(tool: any) {
			tools.set(tool.name, tool);
		},
		sendMessage(message: any, options: any) {
			sent.push({ message, options });
		},
	} as unknown as ExtensionAPI;
	backgroundSettle(pi);
	async function run(name: string, event?: any) {
		let result: any;
		for (const handler of handlers.get(name) ?? []) result = await handler(event);
		return result;
	}

	return {
		run,
		setTasks(value: any[]) {
			tasks = value;
		},
		toolCall(toolName: string, input: unknown, toolCallId = "call_1") {
			return run("tool_call", { toolName, input, toolCallId });
		},
		async toolEnd(toolName: string, result: unknown, toolCallId = "call_1", isError = false) {
			return run("tool_execution_end", { toolName, result, toolCallId, isError });
		},
		async terminal(task: any) {
			events.emit("pi-background-tasks:terminal:v1", {
				schema_version: "pi-background-tasks.extension-terminal.v1",
				task,
			});
		},
		classify(important: string[] = [], detached: string[] = []) {
			return tools.get("background_classify").execute("call", { important, detached });
		},
		sent,
	};
}

describe("background-settle extension", () => {
	it("replaces an early final with classification, then waits for important work", async () => {
		const harness = createHarness();
		await harness.run("session_start");
		await harness.toolEnd("bg_run", {
			content: [{ type: "text", text: "started" }],
			details: { task: { id: "build", name: "build", status: "running", triggerOnCompletion: true } },
		});

		const early = await harness.run("message_end", { message: assistantFinal("premature summary") });
		assert.match(early.message.content[0].text, /需要先确认/);
		const turn = await harness.run("turn_end", {
			message: assistantFinal(),
			entries: [{ type: "custom_message", customType: "other-extension", display: false, content: "keep me" }],
		});
		assert.equal(turn.entries[0].customType, "other-extension");
		assert.equal(turn.entries[1].customType, "background-settle:classify");

		await harness.classify(["bg:build"]);
		const waiting = await harness.run("message_end", { message: assistantFinal("still premature") });
		assert.match(waiting.message.content[0].text, /仍在等待关键后台任务/);
		assert.equal(await harness.run("turn_end", { message: assistantFinal() }), undefined);

		await harness.terminal({ id: "build", name: "build", status: "completed", triggerOnCompletion: true });
		await harness.run("message_start", {
			message: {
				role: "custom",
				customType: "background-task-notification",
				details: { id: "build" },
			},
		});
		assert.equal(await harness.run("message_end", { message: assistantFinal("complete answer") }), undefined);
	});

	it("allows final answers while detached persistent servers keep running", async () => {
		const harness = createHarness();
		await harness.run("session_start");
		await harness.toolEnd("bg_run", {
			content: [],
			details: { task: { id: "web", name: "web", status: "running", triggerOnCompletion: true } },
		});
		await harness.run("message_end", { message: assistantFinal() });
		await harness.run("turn_end", { message: assistantFinal() });
		await harness.classify([], ["bg:web"]);

		assert.equal(await harness.run("message_end", { message: assistantFinal("server ready") }), undefined);
	});

	it("allows an immediate handoff answer after bg_kill terminates important work", async () => {
		const harness = createHarness();
		await harness.run("session_start");
		await harness.toolEnd("bg_run", {
			content: [],
			details: { task: { id: "build", name: "build", status: "running", triggerOnCompletion: true } },
		});
		await harness.classify(["bg:build"]);
		assert.match(
			(await harness.run("message_end", { message: assistantFinal("still premature") })).message.content[0].text,
			/仍在等待/,
		);

		await harness.terminal({ id: "build", name: "build", status: "killed", triggerOnCompletion: true });
		await harness.toolEnd("bg_kill", {
			content: [{ type: "text", text: "Killed background task build (build)." }],
			details: { task: { id: "build", name: "build", status: "killed", triggerOnCompletion: true } },
		});
		assert.equal(
			await harness.run("message_end", { message: assistantFinal("Stopped it and moved the work to tmux.") }),
			undefined,
		);
	});

	it("does not synthesize a completion wake for cancelled quiet work", async () => {
		const harness = createHarness();
		await harness.run("session_start");
		await harness.toolEnd("bg_run", {
			content: [],
			details: { task: { id: "quiet", name: "quiet", status: "running", notifyOnCompletion: false, triggerOnCompletion: false } },
		});
		await harness.classify(["bg:quiet"]);

		await harness.terminal({ id: "quiet", name: "quiet", status: "killed", notifyOnCompletion: false, triggerOnCompletion: false });
		assert.equal(harness.sent.length, 0);
		assert.equal(await harness.run("message_end", { message: assistantFinal("Cancelled.") }), undefined);
	});

	it("wakes important tasks that disabled automatic completion turns", async () => {
		const harness = createHarness();
		await harness.run("session_start");
		await harness.toolEnd("bg_run", {
			content: [],
			details: { task: { id: "quiet", name: "quiet", status: "running", triggerOnCompletion: false } },
		});
		await harness.run("message_end", { message: assistantFinal() });
		await harness.run("turn_end", { message: assistantFinal() });
		await harness.classify(["bg:quiet"]);

		await harness.terminal({ id: "quiet", name: "quiet", status: "completed", triggerOnCompletion: false });
		assert.equal(harness.sent.length, 1);
		assert.equal(harness.sent[0].options.triggerTurn, true);
		assert.equal(harness.sent[0].message.customType, "background-settle:result");

		const waiting = await harness.run("message_end", { message: assistantFinal() });
		assert.match(waiting.message.content[0].text, /仍在等待/);
		await harness.run("message_start", { message: { ...harness.sent[0].message, role: "custom" } });
		assert.equal(await harness.run("message_end", { message: assistantFinal("done") }), undefined);
	});

	it("wakes completed tasks when completion notifications are disabled", async () => {
		const harness = createHarness();
		await harness.run("session_start");
		await harness.toolEnd("bg_run", {
			content: [],
			details: {
				task: {
					id: "silent",
					name: "silent",
					status: "running",
					notifyOnCompletion: false,
					triggerOnCompletion: true,
				},
			},
		});
		await harness.run("message_end", { message: assistantFinal() });
		await harness.run("turn_end", { message: assistantFinal() });
		await harness.classify(["bg:silent"]);

		await harness.terminal({
			id: "silent",
			name: "silent",
			status: "failed",
			notifyOnCompletion: false,
			triggerOnCompletion: true,
		});
		assert.equal(harness.sent.length, 1);
		assert.equal(harness.sent[0].options.triggerTurn, true);
		assert.equal(harness.sent[0].message.customType, "background-settle:result");

		await harness.run("message_start", { message: { ...harness.sent[0].message, role: "custom" } });
		assert.equal(await harness.run("message_end", { message: assistantFinal("handled failure") }), undefined);
	});

	it("does not let a stale status response overwrite terminal completion", async () => {
		const harness = createHarness();
		await harness.run("session_start");
		harness.setTasks([
			{ id: "build", name: "build", status: "running", notifyOnCompletion: true, triggerOnCompletion: true },
		]);
		await harness.toolEnd("bg_run", {
			content: [],
			details: { task: { id: "build", name: "build", status: "running" } },
		});
		await harness.run("message_end", { message: assistantFinal() });
		await harness.run("turn_end", { message: assistantFinal() });
		await harness.classify(["bg:build"]);

		const pendingFinal = harness.run("message_end", { message: assistantFinal() });
		await harness.terminal({
			id: "build",
			name: "build",
			status: "completed",
			notifyOnCompletion: true,
			triggerOnCompletion: true,
		});
		assert.match((await pendingFinal).message.content[0].text, /仍在等待/);

		await harness.run("message_start", {
			message: {
				role: "custom",
				customType: "background-task-notification",
				details: { id: "build" },
			},
		});
		assert.equal(await harness.run("message_end", { message: assistantFinal("done") }), undefined);
	});

	it("tracks ACP delegates and accepts their completion notifications", async () => {
		assert.equal(extractAcpRunId('Started delegate (runId `run_123`).'), "run_123");
		const harness = createHarness();
		await harness.run("session_start");
		await harness.toolEnd("acp_delegate", { content: [{ type: "text", text: "runId: run_abc" }] });
		const early = await harness.run("message_end", { message: assistantFinal() });
		assert.match(early.message.content[0].text, /ACP run_abc/);
		await harness.run("turn_end", { message: assistantFinal() });
		await harness.classify(["acp:run_abc"]);

		await harness.run("message_start", {
			message: {
				role: "custom",
				customType: "acp-delegate-completion",
				content: "[acp_delegate completed] reviewer (runId `run_abc`, exit 0)",
			},
		});
		assert.equal(await harness.run("message_end", { message: assistantFinal("delegate reviewed") }), undefined);
	});

	it("does not intercept tool calls or ordinary no-background finals", async () => {
		const harness = createHarness();
		await harness.run("session_start");
		const toolCall = {
			role: "assistant",
			stopReason: "toolUse",
			content: [{ type: "toolCall", id: "x", name: "bash", arguments: {} }],
		};
		assert.equal(isFinalAssistantMessage(toolCall as any), false);
		assert.equal(await harness.run("message_end", { message: toolCall }), undefined);
		assert.equal(await harness.run("message_end", { message: assistantFinal() }), undefined);
	});

	it("accepts direct ACP wait and cancel results without completion notifications", async () => {
		const harness = createHarness();
		await harness.run("session_start");
		await harness.toolEnd("acp_delegate", {
			content: [],
			details: { kind: "delegate", runId: "run_wait", status: "running" },
		});
		await harness.toolEnd("acp_delegate_wait", {
			content: [],
			details: { kind: "delegate", runId: "run_wait", status: "completed" },
		});
		await harness.toolEnd("acp_delegate", {
			content: [],
			details: { kind: "delegate", runId: "run_cancel", status: "running" },
		});
		await harness.toolEnd("acp_delegate_cancel", {
			content: [],
			details: { kind: "delegate", runId: "run_cancel", status: "cancelled" },
		});
		assert.equal(await harness.run("message_end", { message: assistantFinal("done") }), undefined);
	});

	it("does not resurrect a synchronously completed ACP delegate", async () => {
		const harness = createHarness();
		await harness.run("session_start");
		await harness.toolEnd("acp_delegate", {
			content: [],
			details: { kind: "delegate", runId: "run_sync", status: "completed" },
		});
		await harness.toolEnd("acp_delegate", {
			content: [],
			details: { kind: "delegate", runId: "run_sync", status: "running" },
		});
		assert.equal(await harness.run("message_end", { message: assistantFinal("done") }), undefined);
	});

	it("accepts a read-suppressed ACP result file as completion", async () => {
		const harness = createHarness();
		await harness.run("session_start");
		await harness.toolEnd("acp_delegate", {
			content: [],
			details: { kind: "delegate", runId: "run_read", status: "running" },
		});
		await harness.toolCall("read", { path: "/tmp/acp-delegate/run_read.out" }, "call_read");
		await harness.toolEnd("read", { content: [] }, "call_read");
		assert.equal(await harness.run("message_end", { message: assistantFinal("done") }), undefined);
	});

	it("sends the quiet fallback when status completion arrives before the terminal event", async () => {
		const harness = createHarness();
		await harness.run("session_start");
		await harness.toolEnd("bg_run", {
			content: [],
			details: { task: { id: "quiet", name: "quiet", status: "running", triggerOnCompletion: false } },
		});
		await harness.classify(["bg:quiet"]);
		harness.setTasks([{ id: "quiet", name: "quiet", status: "completed", triggerOnCompletion: false }]);
		assert.match((await harness.run("message_end", { message: assistantFinal() })).message.content[0].text, /仍在等待/);
		await harness.terminal({ id: "quiet", name: "quiet", status: "completed", triggerOnCompletion: false });
		assert.equal(harness.sent.length, 1);
		await harness.run("message_start", { message: { ...harness.sent[0].message, role: "custom" } });
		assert.equal(await harness.run("message_end", { message: assistantFinal("done") }), undefined);
	});

	it("does not wake or block on a detached quiet task", async () => {
		const harness = createHarness();
		await harness.run("session_start");
		await harness.toolEnd("bg_run", {
			content: [],
			details: { task: { id: "web", name: "web", status: "running", triggerOnCompletion: false } },
		});
		await harness.classify([], ["bg:web"]);
		await harness.terminal({ id: "web", name: "web", status: "completed", triggerOnCompletion: false });
		assert.equal(harness.sent.length, 0);
		assert.equal(await harness.run("message_end", { message: assistantFinal("server ready") }), undefined);
	});

	it("waits for multiple important completions before the final answer", async () => {
		const harness = createHarness();
		await harness.run("session_start");
		for (const id of ["one", "two"]) {
			await harness.toolEnd("bg_run", {
				content: [],
				details: { task: { id, name: id, status: "running", triggerOnCompletion: false } },
			});
		}
		await harness.classify(["bg:one", "bg:two"]);
		await harness.terminal({ id: "one", name: "one", status: "completed", triggerOnCompletion: false });
		await harness.terminal({ id: "two", name: "two", status: "completed", triggerOnCompletion: false });
		assert.equal(harness.sent.length, 2);
		for (const { message } of harness.sent) {
			await harness.run("message_start", { message: { ...message, role: "custom" } });
		}
		assert.equal(await harness.run("message_end", { message: assistantFinal("both done") }), undefined);
	});
});
