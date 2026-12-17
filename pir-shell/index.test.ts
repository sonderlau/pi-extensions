import test from 'node:test';
import assert from 'node:assert/strict';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import pirShell, {
	parseRemoteCwd,
	quoteShell,
	remoteShellCommand,
	remoteShellScript,
	runShellSession,
	sshArguments,
	stateReadCommand,
	withTerminalControl,
	pirFooterLine,
} from './index.ts';

function withWorkspaceEnv(values: Record<string, string | undefined>, run: () => void): void {
	const keys = ['PI_WORKSPACE_HOST', 'PI_WORKSPACE_HOME'] as const;
	const saved = Object.fromEntries(keys.map(key => [key, process.env[key]]));
	for (const key of keys) {
		if (values[key] === undefined) delete process.env[key];
		else process.env[key] = values[key];
	}
	try {
		run();
	} finally {
		for (const key of keys) {
			if (saved[key] === undefined) delete process.env[key];
			else process.env[key] = saved[key];
		}
	}
}

function registeredCommands(): string[] {
	const commands: string[] = [];
	pirShell({ registerCommand: (name: string) => commands.push(name) } as unknown as ExtensionAPI);
	return commands;
}

test('registers /shell only inside a pir workspace', () => {
	withWorkspaceEnv({ PI_WORKSPACE_HOST: undefined, PI_WORKSPACE_HOME: undefined }, () => {
		assert.deepEqual(registeredCommands(), []);
	});
	withWorkspaceEnv({ PI_WORKSPACE_HOST: 'wingman', PI_WORKSPACE_HOME: undefined }, () => {
		assert.deepEqual(registeredCommands(), []);
	});
	withWorkspaceEnv({ PI_WORKSPACE_HOST: 'wingman', PI_WORKSPACE_HOME: '/home/me' }, () => {
		assert.deepEqual(registeredCommands(), ['shell']);
	});
});

test('pir footer replaces the local launcher path with the SSH host', () => {
	const plain = (line: string) => line.replace(/\u001b\[[0-9;]*m/g, '');
	assert.equal(plain(pirFooterLine(80, 'wingman')), 'wingman');
	assert.equal(plain(pirFooterLine(4, 'wingman')), 'win…');
});

test('shell quoting and SSH arguments preserve the workspace contract', () => {
	assert.equal(quoteShell("a'b"), "'a'\\''b'");
	assert.ok(sshArguments('wingman', true).includes('-tt'));
	assert.ok(!sshArguments('wingman', true).includes('-T'));
	assert.ok(sshArguments('wingman', false).includes('-T'));
	assert.ok(!sshArguments('wingman', false).includes('-tt'));
	for (const host of ['wingman', 'ssh://user@example.test:2222']) {
		const args = sshArguments(host, true);
		assert.equal(args.at(-1), host);
		assert.ok(args.includes('RemoteCommand=none'));
	}
});

test('remote shell sources bashrc, preserves prompt commands, and starts in the requested cwd', () => {
	const cwd = "/tmp/a b'c";
	const stateFile = '/tmp/pi state';
	const command = remoteShellCommand("/home/o'brien", cwd, stateFile);
	assert.ok(command.includes(`export HOME=${quoteShell("/home/o'brien")}`));
	assert.ok(command.includes(`cd -- ${quoteShell(cwd)}`));
	assert.ok(command.includes('builtin pwd -P > "$state"'));
	assert.match(command, /\. "\$HOME\/\.bashrc"/);
	assert.match(command, /PROMPT_COMMAND=\(_pi_shell_sync_cwd/);
	assert.match(command, /trap -p EXIT/);
	assert.match(command, /bash --noprofile --rcfile "\$rc" -i/);
	assert.match(remoteShellScript(cwd, stateFile), /mktemp \/tmp\/pi-shell-rc\.XXXXXX/);
});

test('remote cwd parsing accepts one absolute path and rejects noisy output', () => {
	assert.equal(parseRemoteCwd('/tmp/new dir\n'), '/tmp/new dir');
	assert.equal(parseRemoteCwd(Buffer.from('/tmp/new dir')), '/tmp/new dir');
	for (const output of ['', 'relative/path\n', '/tmp/a\n/tmp/b\n', '/tmp/a\r\n']) {
		assert.equal(parseRemoteCwd(output), undefined);
	}
});

test('state read removes the temporary file', () => {
	const command = stateReadCommand('/home/me', '/tmp/pi state');
	assert.ok(command.includes("export HOME='/home/me'"));
	assert.ok(command.includes('cat -- ' + quoteShell('/tmp/pi state')));
	assert.ok(command.includes('rm -f -- ' + quoteShell('/tmp/pi state')));
});

test('shell session reads cwd after exit and emits it', async () => {
	const calls: Array<{ host: string; command: string; inherit: boolean }> = [];
	const emitted: string[] = [];
	const ok = { output: Buffer.alloc(0), error: '', exitCode: 0, signal: null };
	await runShellSession('wingman', '/home/me', '/old', '/tmp/state', cwd => emitted.push(cwd), async (host, command, inherit) => {
		calls.push({ host, command, inherit });
		return inherit ? ok : { ...ok, output: Buffer.from('/new/path\n') };
	});
	assert.deepEqual(emitted, ['/new/path']);
	assert.deepEqual(calls.map(call => call.inherit), [true, false]);
	assert.match(calls[0].command, /cd -- '\/old'/);
	assert.match(calls[1].command, /rm -f -- '\/tmp\/state'/);
});

test('shell session reports synchronization failures without emitting', async () => {
	const ok = { output: Buffer.alloc(0), error: '', exitCode: 0, signal: null };
	let emitted = false;
	await assert.rejects(runShellSession('wingman', '/home/me', '/old', '/tmp/state', () => { emitted = true; }, async (_host, _command, inherit) => {
		return inherit ? ok : { ...ok, exitCode: 1, error: 'boom\n' };
	}), /Could not sync remote cwd \(SSH exit 1\): boom/);
	assert.equal(emitted, false);
	await assert.rejects(runShellSession('wingman', '/home/me', '/old', '/tmp/state', () => { emitted = true; }, async (_host, _command, inherit) => {
		return inherit ? ok : { ...ok, output: Buffer.from('not-absolute\n') };
	}), /Invalid remote cwd/);
	assert.equal(emitted, false);
});

test('terminal control restores pi even when the shell fails', async () => {
	const events: string[] = [];
	const tui = {
		stop() { events.push('stop'); },
		start() { events.push('start'); },
		requestRender(force: boolean) { events.push(`render:${force}`); },
	};
	await assert.rejects(withTerminalControl(tui, async () => { throw Error('shell failed'); }), /shell failed/);
	assert.deepEqual(events, ['stop', 'start', 'render:true']);
	assert.equal(await withTerminalControl(tui, async () => 42), 42);
});
