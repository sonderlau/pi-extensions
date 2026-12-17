export type TaskKind = "bg" | "acp";
export type TaskClassification = "unclassified" | "important" | "detached";

export interface TrackedTask {
	ref: string;
	kind: TaskKind;
	id: string;
	name: string;
	classification: TaskClassification;
	status: "running" | "done";
	notifyOnCompletion: boolean;
	triggerOnCompletion: boolean;
	classificationPrompts: number;
	terminalNoticePending: boolean;
	terminalWakeSent: boolean;
}

export interface SettleState {
	tasks: Map<string, TrackedTask>;
}

export interface TaskInput {
	kind: TaskKind;
	id: string;
	name?: string;
	status: "running" | "done";
	notifyOnCompletion?: boolean;
	triggerOnCompletion?: boolean;
}

export type FinalAction = "allow" | "classify" | "wait";

export interface FinalDecision {
	action: FinalAction;
	unclassified: TrackedTask[];
	important: TrackedTask[];
	waiting: TrackedTask[];
}

export function taskRef(kind: TaskKind, id: string): string {
	return `${kind}:${id}`;
}

export function createSettleState(): SettleState {
	return { tasks: new Map() };
}

export function upsertTask(state: SettleState, input: TaskInput): TrackedTask {
	const ref = taskRef(input.kind, input.id);
	const existing = state.tasks.get(ref);
	const wasDone = existing?.status === "done";
	const task: TrackedTask = existing
		? {
				...existing,
				name: input.name || existing.name,
				status: wasDone ? "done" : input.status,
				notifyOnCompletion: input.notifyOnCompletion ?? existing.notifyOnCompletion,
				triggerOnCompletion: input.triggerOnCompletion ?? existing.triggerOnCompletion,
		}
		: {
				ref,
				kind: input.kind,
				id: input.id,
				name: input.name || input.id,
				classification: "unclassified",
				status: input.status,
				notifyOnCompletion: input.notifyOnCompletion !== false,
				triggerOnCompletion: input.triggerOnCompletion !== false,
				classificationPrompts: 0,
				terminalNoticePending: false,
				terminalWakeSent: false,
	};
	if (!wasDone && task.status === "done") {
		task.terminalNoticePending =
			task.kind === "bg" && task.classification !== "detached" && task.notifyOnCompletion;
	}
	state.tasks.set(ref, task);
	return task;
}

export function markNoticeSeen(state: SettleState, ref: string): void {
	const task = state.tasks.get(ref);
	if (task) task.terminalNoticePending = false;
}

export function classifyTasks(
	state: SettleState,
	importantRefs: readonly string[],
	detachedRefs: readonly string[],
): { unknown: string[] } {
	const unknown: string[] = [];
	for (const ref of importantRefs) {
		const task = state.tasks.get(ref);
		if (!task) unknown.push(ref);
		else task.classification = "important";
	}
	for (const ref of detachedRefs) {
		const task = state.tasks.get(ref);
		if (!task) unknown.push(ref);
		else {
			task.classification = "detached";
			task.terminalNoticePending = false;
		}
	}
	return { unknown };
}

export function noteClassificationPrompt(state: SettleState, task: TrackedTask): void {
	task.classificationPrompts += 1;
}

export function escalateIgnoredClassifications(state: SettleState): TrackedTask[] {
	const escalated: TrackedTask[] = [];
	for (const task of state.tasks.values()) {
		if (
			task.status === "running" &&
			task.classification === "unclassified" &&
			task.classificationPrompts >= 2
		) {
			task.classification = "important";
			escalated.push(task);
		}
	}
	return escalated;
}

export function decideFinal(state: SettleState): FinalDecision {
	const tasks = [...state.tasks.values()];
	const unclassified = tasks.filter(
		(task) => task.status === "running" && task.classification === "unclassified",
	);
	const important = tasks.filter(
		(task) => task.status === "running" && task.classification === "important",
	);
	const pendingNotices = tasks.filter((task) => task.terminalNoticePending);
	const waiting = [...new Map([...pendingNotices, ...important].map((task) => [task.ref, task])).values()];

	if (pendingNotices.length > 0) return { action: "wait", unclassified, important, waiting };
	if (unclassified.length > 0) return { action: "classify", unclassified, important, waiting };
	if (important.length > 0) return { action: "wait", unclassified, important, waiting };
	return { action: "allow", unclassified, important, waiting };
}
