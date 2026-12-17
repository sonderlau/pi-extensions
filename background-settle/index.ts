import { randomUUID } from "node:crypto";
import { Type } from "typebox";
import type {
	BeforeAgentStartEvent,
	ExtensionAPI,
	MessageEndEvent,
	MessageStartEvent,
	ToolExecutionEndEvent,
	TurnEndEvent,
} from "@earendil-works/pi-coding-agent";

import {
	classifyTasks,
	createSettleState,
	decideFinal,
	escalateIgnoredClassifications,
	markNoticeSeen,
	noteClassificationPrompt,
	taskRef,
	upsertTask,
	type FinalDecision,
	type SettleState,
	type TrackedTask,
} from "./state.ts";

const REQUEST_CHANNEL = "pi-background-tasks:request:v1";
const RESPONSE_CHANNEL = "pi-background-tasks:response:v1";
const TERMINAL_CHANNEL = "pi-background-tasks:terminal:v1";
const NOTICE_TYPE = "background-task-notification";
const RESULT_TYPE = "background-settle:result";
const CLASSIFY_TYPE = "background-settle:classify";

interface BgTaskSnapshot {
	id: string;
	name?: string;
	status: string;
	notifyOnCompletion?: boolean;
	triggerOnCompletion?: boolean;
	exitCode?: number;
	error?: string;
	outputPath?: string;
}

interface Intervention {
	decision: FinalDecision;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
	return value !== null && typeof value === "object" ? (value as Record<string, unknown>) : undefined;
}

function messageText(message: unknown): string {
	if (typeof message === "string") return message;
	const record = asRecord(message);
	if (!record) return "";
	if (typeof record.content === "string") return record.content;
	if (!Array.isArray(record.content)) return "";
	return record.content
		.map((part) => {
			const block = asRecord(part);
			return block && typeof block.text === "string" ? block.text : "";
		})
		.join("\n");
}

export function extractAcpResult(result: unknown): { runId?: string; status?: string } {
	const record = asRecord(result);
	const details = asRecord(record?.details);
	const text = messageText(result);
	const runId =
		(typeof details?.runId === "string" && details.runId) ||
		text.match(/\brunId\s*[`=:]\s*["'`]?([A-Za-z0-9_-]+)/i)?.[1] ||
		text.match(/"runId"\s*:\s*"([^"]+)"/)?.[1];
	const status = typeof details?.status === "string" ? details.status : undefined;
	return { runId, status };
}

export function extractAcpRunId(result: unknown): string | undefined {
	return extractAcpResult(result).runId;
}

function isTerminalAcpStatus(status: string | undefined): boolean {
	return status !== undefined && ["completed", "failed", "cancelled", "canceled", "error", "timed_out", "timeout"].includes(status);
}

function isCancelledBgStatus(status: unknown): boolean {
	return status === "killed" || status === "cancelled" || status === "canceled";
}

function markAcpDone(state: SettleState, runId: string): void {
	const task = state.tasks.get(taskRef("acp", runId));
	if (task) {
		task.status = "done";
		task.terminalNoticePending = false;
	}
}

export function extractCompletedAcpRunIds(message: unknown): string[] {
	const text = messageText(message);
	const ids = new Set<string>();
	for (const match of text.matchAll(
		/\[acp_delegate (?:completed|FAILED)[^\]]*\][^\n]*?\brunId\s*[`=:]?\s*["'`]?([A-Za-z0-9_-]+)/gi,
	)) {
		if (match[1]) ids.add(match[1]);
	}
	return [...ids];
}

function extractBgTask(result: unknown): BgTaskSnapshot | undefined {
	const record = asRecord(result);
	if (!record) return undefined;
	const details = asRecord(record.details);
	const direct = asRecord(record.task);
	const nested = asRecord(details?.task);
	const task = direct ?? nested;
	if (!task || typeof task.id !== "string" || typeof task.status !== "string") return undefined;
	return task as unknown as BgTaskSnapshot;
}

export function isFinalAssistantMessage(message: MessageEndEvent["message"]): message is Extract<
	MessageEndEvent["message"],
	{ role: "assistant" }
> {
	if (message.role !== "assistant" || message.stopReason !== "stop") return false;
	return !message.content.some((part) => part.type === "toolCall");
}

function names(tasks: TrackedTask[]): string {
	const visible = tasks.slice(0, 3).map((task) => task.name);
	const suffix = tasks.length > visible.length ? ` 等 ${tasks.length} 项` : "";
	return `${visible.join("、")}${suffix}`;
}

export function interimMessage(decision: FinalDecision): string {
	if (decision.action === "classify") {
		return `已启动 ${decision.unclassified.length} 个后台任务（${names(decision.unclassified)}）；需要先确认哪些结果影响最终结论。`;
	}
	return `仍在等待关键后台任务（${names(decision.waiting)}）；完成后给出最终结论。`;
}

function classifyPrompt(decision: FinalDecision): string {
	const refs = decision.unclassified.map((task) => task.ref).join(", ");
	return [
		"Background work is still unclassified.",
		"Call background_classify before giving the final answer.",
		"Put tasks whose results affect the conclusion in important; put persistent servers/watchers in detached.",
		`Unclassified refs: ${refs}`,
	].join("\n");
}

function resolveRef(state: SettleState, ref: string): string | undefined {
	if (state.tasks.has(ref)) return ref;
	const matches = [...state.tasks.values()].filter((task) => task.id === ref);
	return matches.length === 1 ? matches[0].ref : undefined;
}

export default function backgroundSettle(pi: ExtensionAPI): void {
	let state = createSettleState();
	let intervention: Intervention | undefined;
	let generation = 0;
	let statusInFlight: Promise<void> | undefined;
	const readPaths = new Map<string, string>();
	// shortcut: ACP read suppression uses the standard acp-delegate/<runId>.out path; revisit if ACP changes it.
	function reset(): void {
		generation += 1;
		state = createSettleState();
		intervention = undefined;
		readPaths.clear();
	}

	function requestStatus(): Promise<BgTaskSnapshot[]> {
		return new Promise((resolve) => {
			const requestId = randomUUID();
			let settled = false;
			const finish = (tasks: BgTaskSnapshot[]) => {
				if (settled) return;
				settled = true;
				clearTimeout(timer);
				off();
				resolve(tasks);
			};
			const off = pi.events.on(RESPONSE_CHANNEL, (frame: unknown) => {
				const response = asRecord(frame);
				if (
					response?.schema_version !== "pi-background-tasks.extension-response.v1" ||
					response.request_id !== requestId ||
					response.operation !== "status"
				) {
					return;
				}
				if (response.ok !== true) return finish([]);
				const result = asRecord(response.result);
				const tasks = Array.isArray(result?.tasks) ? (result.tasks as BgTaskSnapshot[]) : [];
				finish(tasks);
			});
			const timer = setTimeout(() => finish([]), 1500);
			pi.events.emit(REQUEST_CHANNEL, {
				schema_version: "pi-background-tasks.extension-request.v1",
				request_id: requestId,
				operation: "status",
				payload: {},
			});
		});
	}

	function syncStatus(): Promise<void> {
		if (statusInFlight) return statusInFlight;
		const currentGeneration = generation;
		statusInFlight = requestStatus()
			.then((tasks) => {
				if (currentGeneration !== generation) return;
				for (const task of tasks) {
					const ref = taskRef("bg", task.id);
					if (task.status !== "running" && !state.tasks.has(ref)) continue;
					if (task.status === "running" && state.tasks.get(ref)?.status === "done") continue;
					const tracked = upsertTask(state, {
						kind: "bg",
						id: task.id,
						name: task.name,
						status: task.status === "running" ? "running" : "done",
						notifyOnCompletion: task.notifyOnCompletion,
						triggerOnCompletion: task.triggerOnCompletion,
					});
					if (isCancelledBgStatus(task.status)) tracked.terminalNoticePending = false;
				}
			})
			.finally(() => {
				statusInFlight = undefined;
			});
		return statusInFlight;
	}

	function observeMessage(message: unknown): void {
		const record = asRecord(message);
		if (record?.role === "custom" && record.customType === NOTICE_TYPE) {
			const details = asRecord(record.details);
			const task = asRecord(details?.task) ?? details;
			if (typeof task?.id === "string") markNoticeSeen(state, taskRef("bg", task.id));
		}
		if (record?.role === "custom" && record.customType === RESULT_TYPE) {
			const details = asRecord(record.details);
			if (typeof details?.ref === "string") markNoticeSeen(state, details.ref);
		}
		for (const runId of extractCompletedAcpRunIds(message)) {
			const task = state.tasks.get(taskRef("acp", runId));
			if (task) {
				task.status = "done";
				task.terminalNoticePending = false;
			}
		}
	}

	pi.events.on(TERMINAL_CHANNEL, (frame: unknown) => {
		const record = asRecord(frame);
		if (record?.schema_version !== "pi-background-tasks.extension-terminal.v1") return;
		const snapshot = asRecord(record.task);
		if (!snapshot || typeof snapshot.id !== "string") return;
		const ref = taskRef("bg", snapshot.id);
		const task = upsertTask(state, {
			kind: "bg",
			id: snapshot.id,
			name: typeof snapshot.name === "string" ? snapshot.name : undefined,
			status: "done",
			notifyOnCompletion: snapshot.notifyOnCompletion !== false,
			triggerOnCompletion: snapshot.triggerOnCompletion !== false,
		});
		if (isCancelledBgStatus(snapshot.status)) {
			task.terminalNoticePending = false;
			return;
		}
		if (task.classification === "detached") return;
		if (task.notifyOnCompletion && task.triggerOnCompletion) return;
		if (task.terminalWakeSent) return;
		task.terminalWakeSent = true;
		task.terminalNoticePending = true;
		pi.sendMessage(
			{
				customType: RESULT_TYPE,
				display: false,
				details: { ref, task: snapshot },
				content: `Background task ${task.name} finished. Use bg_status/bg_logs or bg_result if its output is needed before the final answer.`,
			},
			{ triggerTurn: true, deliverAs: "followUp" },
		);
	});
	pi.on("session_start", () => {
		reset();
		void syncStatus();
	});
	pi.on("session_before_switch", reset);
	pi.on("session_before_fork", reset);
	pi.on("session_tree", reset);


	pi.on("message_start", (event: MessageStartEvent) => observeMessage(event.message));
	pi.on("before_agent_start", (event: BeforeAgentStartEvent) => {
		if (event.messageType === "custom") observeMessage(event.message);
	});
	pi.on("tool_call", (event) => {
		if (event.toolName !== "read") return;
		const input = asRecord(event.input);
		const path = typeof input?.path === "string" ? input.path : "";
		const match = path.match(/acp-delegate\/([A-Za-z0-9_-]+)\.out(?:$|[?#])/);
		if (match?.[1]) readPaths.set(event.toolCallId, match[1]);
	});

	pi.on("tool_execution_end", (event: ToolExecutionEndEvent) => {
		if (event.toolName === "read" && !event.isError) {
			const runId = readPaths.get(event.toolCallId);
			if (runId) markAcpDone(state, runId);
		}
		readPaths.delete(event.toolCallId);
		for (const runId of extractCompletedAcpRunIds(event.result)) markAcpDone(state, runId);
		if (event.toolName.startsWith("acp_delegate")) {
			const { runId, status } = extractAcpResult(event.result);
			if (runId) {
				upsertTask(state, {
					kind: "acp",
					id: runId,
					name: `ACP ${runId}`,
					status: isTerminalAcpStatus(status) ? "done" : "running",
				});
			}
			return;
		}
		if (event.toolName.startsWith("bg_") || event.toolName.startsWith("fusion_")) {
			const snapshot = extractBgTask(event.result);
			if (snapshot) {
				const task = upsertTask(state, {
					kind: "bg",
					id: snapshot.id,
					name: snapshot.name,
					status: snapshot.status === "running" ? "running" : "done",
					notifyOnCompletion: snapshot.notifyOnCompletion,
					triggerOnCompletion: snapshot.triggerOnCompletion,
				});
				// A cancellation result already confirms termination; no duplicate notice is needed.
				if (isCancelledBgStatus(snapshot.status)) task.terminalNoticePending = false;
			}
		}
	});

	pi.registerTool({
		name: "background_classify",
		label: "Classify background tasks",
		description:
			"Classify running background tasks before the final answer. important results must finish before the final summary; detached tasks are persistent and do not block it.",
		promptGuidelines: [
			"Before giving a final answer while background tasks or ACP delegates are running, call background_classify. Mark result-critical tasks important and persistent servers/watchers detached.",
			"If the user asks to stop waiting or cancel a task, stop it with the matching kill/cancel tool and hand the work off before answering; cancellation overrides important classification.",
		],
		parameters: Type.Object({
			important: Type.Optional(Type.Array(Type.String())),
			detached: Type.Optional(Type.Array(Type.String())),
		}),
		async execute(_toolCallId, params, _signal, _onUpdate, _ctx) {
			const important = (params.important ?? []).flatMap((ref) => {
				const resolved = resolveRef(state, ref);
				return resolved ? [resolved] : [];
			});
			const detached = (params.detached ?? []).flatMap((ref) => {
				const resolved = resolveRef(state, ref);
				return resolved ? [resolved] : [];
			});
			const requested = [...(params.important ?? []), ...(params.detached ?? [])];
			const unknown = requested.filter((ref) => !resolveRef(state, ref));
			const result = classifyTasks(state, important, detached);
			return {
				content: [
					{
						type: "text" as const,
						text: `Classified ${important.length} important and ${detached.length} detached task(s).`,
					},
				],
				details: { important, detached, unknown: [...new Set([...unknown, ...result.unknown])] },
			};
		},
	});

	pi.on("message_end", async (event: MessageEndEvent) => {
		intervention = undefined;
		if (!isFinalAssistantMessage(event.message)) return;
		if (state.tasks.size > 0) await syncStatus();
		escalateIgnoredClassifications(state);
		const decision = decideFinal(state);
		if (decision.action === "allow") return;
		intervention = { decision };
		return {
			message: {
				...event.message,
				content: [{ type: "text" as const, text: interimMessage(decision) }],
			},
		};
	});

	pi.on("turn_end", (event: TurnEndEvent) => {
		const pending = intervention;
		intervention = undefined;
		if (!pending || pending.decision.action !== "classify") return;
		for (const task of pending.decision.unclassified) noteClassificationPrompt(state, task);
		return {
			entries: [
				...(event.entries ?? []),
				{
					type: "custom_message" as const,
					customType: CLASSIFY_TYPE,
					display: false,
					content: classifyPrompt(pending.decision),
					details: { refs: pending.decision.unclassified.map((task) => task.ref) },
				},
			],
			continue: true,
		};
	});
}
