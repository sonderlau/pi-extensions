import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { FooterComponent } from '@earendil-works/pi-coding-agent';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { truncateToWidth } from '@earendil-works/pi-tui';

const WORKSPACE_CWD_EVENT = 'pir:workspace-cwd';
const CLEAR_SCREEN = '\x1b[2J\x1b[H';
const FOOTER_PATCH = Symbol.for('pir-shell.footer-host');

type FooterPrototype = {
	render(width: number): string[];
	[FOOTER_PATCH]?: boolean;
};

export function pirFooterLine(width: number, host: string): string {
	return truncateToWidth(`\x1b[2m${host}\x1b[22m`, width, '…');
}
// Pi has no public API for changing only the footer cwd; keep its stats/status renderer intact.

export function installPirFooter(getHost: () => string | undefined = () => process.env.PI_WORKSPACE_HOST): void {
	const proto = FooterComponent.prototype as FooterPrototype;
	if (proto[FOOTER_PATCH]) return;
	const original = proto.render;
	proto.render = function (width: number): string[] {
		const lines = original.call(this, width);
		const host = getHost();
		if (host && lines.length > 0) lines[0] = pirFooterLine(width, host);
		return lines;
	};
	proto[FOOTER_PATCH] = true;
}

type SshResult = {
	output: Buffer;
	error: string;
	exitCode: number;
	signal: NodeJS.Signals | null;
};

type SshRunner = (host: string, command: string, inherit: boolean) => Promise<SshResult>;

type TerminalControl = {
	stop(): void;
	start(): void;
	requestRender(force: boolean): void;
};

export function quoteShell(value: string): string {
	return "'" + value.replaceAll("'", "'\\''") + "'";
}

export function sshArguments(host: string, pty: boolean): string[] {
	return [
		...(pty ? ['-tt'] : ['-T']),
		'-o', 'BatchMode=yes',
		'-o', 'RemoteCommand=none',
		'-o', 'ConnectTimeout=10',
		'-o', 'LogLevel=ERROR',
		'--', host,
	];
}

export function remoteShellScript(cwd: string, stateFile: string): string {
	const rcfile = [
		'if [ -f "$HOME/.bashrc" ]; then . "$HOME/.bashrc"; fi',
		'_pi_shell_sync_cwd() { builtin pwd -P > "$PI_SHELL_CWD_FILE"; }',
		'PROMPT_COMMAND=(_pi_shell_sync_cwd ${PROMPT_COMMAND[@]+"${PROMPT_COMMAND[@]}"})',
		'if [ -z "$(trap -p EXIT)" ]; then trap \'_pi_shell_sync_cwd\' EXIT; fi',
	].join('\n');
	return `set -u
umask 077
state=${quoteShell(stateFile)}
rc=$(mktemp /tmp/pi-shell-rc.XXXXXX) || exit 1
trap 'rm -f -- "$rc"' EXIT
cat > "$rc" <<'PI_SHELL_RC'
${rcfile}
PI_SHELL_RC
cd -- ${quoteShell(cwd)} || exit 1
builtin pwd -P > "$state"
PI_SHELL_CWD_FILE="$state" bash --noprofile --rcfile "$rc" -i
`;
}

export function remoteShellCommand(home: string, cwd: string, stateFile: string): string {
	return `export HOME=${quoteShell(home)}\n${remoteShellScript(cwd, stateFile)}`;
}

export function stateReadCommand(home: string, stateFile: string): string {
	const file = quoteShell(stateFile);
	return `export HOME=${quoteShell(home)}
if [ ! -f ${file} ]; then exit 3; fi
cat -- ${file}
status=$?
rm -f -- ${file}
exit "$status"
`;
}

export function parseRemoteCwd(output: Buffer | string): string | undefined {
	const cwd = output.toString().replace(/\n$/, '');
	return cwd.startsWith('/') && !/[\0\r\n]/.test(cwd) ? cwd : undefined;
}

function runSsh(host: string, command: string, inherit: boolean): Promise<SshResult> {
	return new Promise((resolve, reject) => {
		const args = [...sshArguments(host, inherit), 'bash -c ' + quoteShell(command)];
		const child = inherit
			? spawn('ssh', args, { stdio: 'inherit' })
			: spawn('ssh', args, { stdio: ['ignore', 'pipe', 'pipe'] });
		const output: Buffer[] = [];
		const error: Buffer[] = [];
		if (!inherit) {
			child.stdout?.on('data', (chunk: Buffer) => output.push(chunk));
			child.stderr?.on('data', (chunk: Buffer) => error.push(chunk));
		}
		child.once('error', reject);
		child.once('close', (code, signal) => {
			resolve({
				output: Buffer.concat(output),
				error: Buffer.concat(error).toString('utf8'),
				exitCode: code ?? 1,
				signal,
			});
		});
	});
}

export async function runShellSession(
	host: string,
	home: string,
	cwd: string,
	stateFile: string,
	emit: (cwd: string) => void,
	run: SshRunner = runSsh,
): Promise<void> {
	await run(host, remoteShellCommand(home, cwd, stateFile), true);
	const result = await run(host, stateReadCommand(home, stateFile), false);
	if (result.exitCode !== 0) {
		const detail = result.error.trim();
		throw Error(`Could not sync remote cwd (SSH exit ${result.exitCode})${detail ? `: ${detail}` : ''}`);
	}
	const next = parseRemoteCwd(result.output);
	if (!next) throw Error('Invalid remote cwd after shell exit');
	emit(next);
}

export async function withTerminalControl<T>(tui: TerminalControl, run: () => Promise<T>): Promise<T> {
	tui.stop();
	try {
		return await run();
	} finally {
		tui.start();
		tui.requestRender(true);
	}
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

export default function pirShell(pi: ExtensionAPI): void {
	const host = process.env.PI_WORKSPACE_HOST;
	const home = process.env.PI_WORKSPACE_HOME;
	if (!host || !home?.startsWith('/')) return;
	installPirFooter();
	pi.registerCommand('shell', {
		description: 'Open an interactive remote bash shell (pir only)',
		handler: async (_args, ctx) => {
			if (ctx.mode !== 'tui') {
				ctx.ui.notify('/shell requires the interactive pi terminal', 'error');
				return;
			}

			let failure: unknown;
			try {
				await ctx.waitForIdle();
			} catch (error) {
				failure = error;
			}

			if (failure === undefined) {
				const cwd = process.env.PI_WORKSPACE_CWD || home;
				const stateFile = `/tmp/pi-shell-cwd-${process.pid}-${randomBytes(8).toString('hex')}`;
				try {
					await ctx.ui.custom<void>((tui, _theme, _keybindings, done) => {
						void (async () => {
							try {
								await withTerminalControl(tui, async () => {
									process.stdout.write(CLEAR_SCREEN);
									await runShellSession(host, home, cwd, stateFile, next => {
										pi.events.emit(WORKSPACE_CWD_EVENT, { cwd: next });
									});
								});
							} catch (error) {
								failure = error;
							} finally {
								done();
							}
						})();
						return { render: () => [], invalidate: () => {} };
					});
				} catch (error) {
					failure = error;
				}
			}

			if (failure !== undefined) ctx.ui.notify(`Remote shell: ${errorMessage(failure)}`, 'error');
			else ctx.ui.notify('Returned to pi', 'info');
		},
	});
}
