'use strict';

const assert = require('node:assert/strict');
const { execFileSync, spawn } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const tls = require('node:tls');
const test = require('node:test');

const repository = path.resolve(__dirname, '..');
let runtime;
let serverProcess;
let controlPort;

function timeout(promise, label, milliseconds = 3000) {
	return new Promise((resolve, reject) => {
		const timer = setTimeout(
			() => reject(new Error(label + ' timed out')),
			milliseconds
		);
		Promise.resolve(promise).then(value => {
			clearTimeout(timer);
			resolve(value);
		}, error => {
			clearTimeout(timer);
			reject(error);
		});
	});
}

function reservePort() {
	return new Promise((resolve, reject) => {
		const server = net.createServer();
		server.once('error', reject);
		server.listen(0, '127.0.0.1', () => {
			const port = server.address().port;
			server.close(error => error ? reject(error) : resolve(port));
		});
	});
}

function createLineReader(socket) {
	let buffer = '';
	const queued = [];
	const waiting = [];
	socket.setEncoding('utf8');
	socket.on('data', chunk => {
		buffer += chunk;
		while (buffer.includes('\r\n')) {
			const separator = buffer.indexOf('\r\n');
			const line = buffer.slice(0, separator);
			buffer = buffer.slice(separator + 2);
			const resolve = waiting.shift();
			if (resolve) resolve(line); else queued.push(line);
		}
	});
	return {
		next() {
			return queued.length
				? Promise.resolve(queued.shift())
				: new Promise(resolve => waiting.push(resolve));
		}
	};
}

async function connectControl() {
	for (let attempt = 0; attempt < 30; attempt++) {
		try {
			const socket = await new Promise((resolve, reject) => {
				const candidate = net.connect(controlPort, '127.0.0.1');
				candidate.once('connect', () => resolve(candidate));
				candidate.once('error', reject);
			});
			const lines = createLineReader(socket);
			assert.match(await timeout(lines.next(), 'FTP greeting'), /^220 /);
			return { socket, lines };
		} catch (error) {
			await new Promise(resolve => setTimeout(resolve, 50));
		}
	}
	throw new Error('FTP server did not start');
}

async function login(client) {
	client.socket.write('USER admin\r\n');
	assert.match(await timeout(client.lines.next(), 'USER reply'), /^331 /);
	client.socket.write('PASS admin\r\n');
	assert.match(await timeout(client.lines.next(), 'PASS reply'), /^230 /);
}

function passivePort(reply) {
	const match = /\|\|\|(\d+)\|/.exec(reply);
	assert.ok(match, 'EPSV reply contains a port');
	return Number(match[1]);
}

function openData(port) {
	const socket = net.connect(port, '127.0.0.1');
	const chunks = [];
	const connected = new Promise((resolve, reject) => {
		socket.once('connect', resolve);
		socket.once('error', reject);
	});
	const completed = new Promise((resolve, reject) => {
		socket.on('data', chunk => chunks.push(chunk));
		socket.once('end', () => resolve(Buffer.concat(chunks)));
		socket.once('error', reject);
	});
	return { socket, connected, completed };
}

function openTlsData(port) {
	const rawSocket = net.connect(port, '127.0.0.1');
	const socket = tls.connect({
		socket: rawSocket,
		servername: 'localhost',
		rejectUnauthorized: false
	});
	const chunks = [];
	const connected = new Promise((resolve, reject) => {
		socket.once('secureConnect', resolve);
		socket.once('error', reject);
	});
	const completed = new Promise((resolve, reject) => {
		socket.on('data', chunk => chunks.push(chunk));
		socket.once('end', () => resolve(Buffer.concat(chunks)));
		socket.once('error', reject);
	});
	return { socket, connected, completed };
}

async function upgradeControlToTls(client) {
	client.socket.write('AUTH TLS\r\n');
	assert.match(await timeout(client.lines.next(), 'AUTH TLS reply'), /^234 /);
	client.socket.removeAllListeners('data');
	const socket = tls.connect({
		socket: client.socket,
		servername: 'localhost',
		rejectUnauthorized: false
	});
	await timeout(new Promise((resolve, reject) => {
		socket.once('secureConnect', resolve);
		socket.once('error', reject);
	}), 'control TLS handshake');
	return { socket, lines: createLineReader(socket) };
}

test.before(async () => {
	runtime = fs.mkdtempSync(path.join(os.tmpdir(), 'trftpd-integration-'));
	fs.mkdirSync(path.join(runtime, 'etc'));
	fs.mkdirSync(path.join(runtime, 'logs'));
	fs.cpSync(path.join(repository, 'files'), path.join(runtime, 'files'), {
		recursive: true
	});
	fs.copyFileSync(path.join(repository, 'etc/passwd'), path.join(runtime, 'etc/passwd'));
	fs.copyFileSync(path.join(repository, 'etc/group'), path.join(runtime, 'etc/group'));
	controlPort = await reservePort();

	const key = path.join(runtime, 'etc/tls-key.pem');
	const cert = path.join(runtime, 'etc/tls-cert.pem');
	execFileSync('openssl', [
		'req', '-x509', '-newkey', 'rsa:2048', '-sha256', '-nodes', '-days', '1',
		'-subj', '/CN=localhost', '-config', '/dev/null', '-keyout', key, '-out', cert
	], { stdio: 'ignore' });

	fs.writeFileSync(path.join(runtime, 'etc/trftpd.conf'), [
		'CtrlPort = ' + controlPort,
		'PassivePortMin = 30001',
		'PassivePortMax = 39999',
		'DataConnectionTimeoutMs = 3000',
		'UploadFileMode = 0644',
		"HashAlgo = 'sha256'",
		"PathPasswd = 'etc/passwd'",
		"PathGroup = 'etc/group'",
		"DirPathFiles = 'files'",
		"DirPathUsers = '/users'",
		"FileTlsKey = 'etc/tls-key.pem'",
		"FileTlsCert = 'etc/tls-cert.pem'",
		"PathLog = 'logs/trftpd.log'",
		"LogFormat = '[%t] - %a - %u - %p'",
		'LogLevel = 3',
		'Debug = false',
		"SystemType = 'UNIX Type: L8'",
		'AllowAnonymous = false',
		''
	].join('\n'));

	serverProcess = spawn(process.execPath, [path.join(repository, 'trftpd.js')], {
		cwd: runtime,
		stdio: ['ignore', 'pipe', 'pipe']
	});
	serverProcess.stdout.pipe(process.stdout);
	serverProcess.stderr.pipe(process.stderr);
	const probe = await connectControl();
	probe.socket.destroy();
});

test.after(() => {
	if (serverProcess && !serverProcess.killed) serverProcess.kill('SIGTERM');
	if (runtime) fs.rmSync(runtime, { recursive: true, force: true });
});

test('processes multiple control commands delivered in one packet', async () => {
	const client = await connectControl();
	client.socket.write('USER admin\r\nPASS admin\r\nSYST\r\n');
	assert.match(await timeout(client.lines.next(), 'USER reply'), /^331 /);
	assert.match(await timeout(client.lines.next(), 'PASS reply'), /^230 /);
	assert.match(await timeout(client.lines.next(), 'SYST reply'), /^215 /);
	client.socket.end('QUIT\r\n');
});

test('supports CWD .. without escaping the FTP root', async () => {
	const client = await connectControl();
	await login(client);
	client.socket.write('CWD users\r\n');
	assert.match(await timeout(client.lines.next(), 'CWD reply'), /^200 /);
	client.socket.write('CWD ..\r\n');
	assert.match(await timeout(client.lines.next(), 'parent CWD reply'), /"\/"/);
	client.socket.write('CWD ..\r\n');
	assert.match(await timeout(client.lines.next(), 'root CWD reply'), /^550 /);
	client.socket.end('QUIT\r\n');
});

test('handles file-specific LIST probes used for overwrite checks', async () => {
	const client = await connectControl();
	await login(client);
	const existingName = 'overwrite-check-existing.txt';
	fs.writeFileSync(path.join(runtime, 'files/public', existingName), 'existing');

	client.socket.write('EPSV\r\n');
	let port = passivePort(await timeout(client.lines.next(), 'existing-file EPSV reply'));
	let data = openData(port);
	await timeout(data.connected, 'existing-file data connection');
	client.socket.write('LIST /public/' + existingName + '\r\n');
	assert.match(await timeout(client.lines.next(), 'existing-file LIST reply'), /^125 /);
	assert.match((await timeout(data.completed, 'existing-file LIST data')).toString(),
		new RegExp(existingName + '\\r\\n$'));
	assert.match(await timeout(client.lines.next(), 'existing-file LIST completion'), /^226 /);

	client.socket.write('EPSV\r\n');
	port = passivePort(await timeout(client.lines.next(), 'missing-file EPSV reply'));
	client.socket.write('LIST /public/overwrite-check-new.txt\r\n');
	assert.match(await timeout(client.lines.next(), 'missing-file LIST reply'), /^550 /);

	client.socket.write('EPSV\r\n');
	port = passivePort(await timeout(client.lines.next(), 'upload EPSV reply'));
	client.socket.write('STOR /public/overwrite-check-new.txt\r\n');
	assert.match(await timeout(client.lines.next(), 'upload preliminary reply'), /^150 /);
	data = openData(port);
	await timeout(data.connected, 'upload data connection');
	data.socket.end('new contents');
	await timeout(data.completed, 'upload data completion');
	assert.match(await timeout(client.lines.next(), 'upload completion'), /^226 /);
	assert.equal(
		fs.readFileSync(path.join(runtime, 'files/public/overwrite-check-new.txt'), 'utf8'),
		'new contents'
	);
	client.socket.end('QUIT\r\n');
});

test('supports PASV command-before-data and data-before-command orderings', async () => {
	const client = await connectControl();
	await login(client);

	client.socket.write('EPSV\r\n');
	let port = passivePort(await timeout(client.lines.next(), 'first EPSV reply'));
	client.socket.write('LIST\r\n');
	assert.match(await timeout(client.lines.next(), 'LIST preliminary reply'), /^150 /);
	let data = openData(port);
	await timeout(data.connected, 'first data connection');
	assert.ok((await timeout(data.completed, 'first LIST data')).length > 0);
	assert.match(await timeout(client.lines.next(), 'first LIST completion'), /^226 /);

	client.socket.write('EPSV\r\n');
	port = passivePort(await timeout(client.lines.next(), 'second EPSV reply'));
	data = openData(port);
	await timeout(data.connected, 'second data connection');
	client.socket.write('LIST\r\n');
	assert.match(await timeout(client.lines.next(), 'LIST open reply'), /^125 /);
	assert.ok((await timeout(data.completed, 'second LIST data')).length > 0);
	assert.match(await timeout(client.lines.next(), 'second LIST completion'), /^226 /);
	client.socket.end('QUIT\r\n');
});

test('completes an active-mode RETR after the data socket flushes', async () => {
	const filename = 'active-retr-integration.txt';
	const contents = 'active RETR payload';
	fs.writeFileSync(path.join(runtime, 'files', filename), contents);
	const client = await connectControl();
	await login(client);
	const listener = net.createServer();
	await new Promise((resolve, reject) => {
		listener.once('error', reject);
		listener.listen(0, '127.0.0.1', resolve);
	});
	const data = new Promise((resolve, reject) => {
		listener.once('connection', socket => {
			const chunks = [];
			socket.on('data', chunk => chunks.push(chunk));
			socket.once('end', () => resolve(Buffer.concat(chunks)));
			socket.once('error', reject);
		});
	});
	const port = listener.address().port;
	client.socket.write('PORT 127,0,0,1,' + Math.floor(port / 256) + ',' +
		(port % 256) + '\r\n');
	assert.match(await timeout(client.lines.next(), 'PORT reply'), /^200 /);
	client.socket.write('RETR /' + filename + '\r\n');
	assert.match(await timeout(client.lines.next(), 'RETR preliminary reply'), /^150 /);
	assert.equal(
		(await timeout(data, 'active RETR data')).toString('utf8'),
		contents
	);
	assert.match(await timeout(client.lines.next(), 'RETR completion'), /^226 /);
	listener.close();
	client.socket.end('QUIT\r\n');
});

test('supports explicit TLS on control and passive data connections', async () => {
	let client = await connectControl();
	client = await upgradeControlToTls(client);
	await login(client);
	client.socket.write('PBSZ 0\r\n');
	assert.match(await timeout(client.lines.next(), 'PBSZ reply'), /^200 /);
	client.socket.write('PROT P\r\n');
	assert.match(await timeout(client.lines.next(), 'PROT reply'), /^200 /);
	client.socket.write('EPSV\r\n');
	const port = passivePort(await timeout(client.lines.next(), 'TLS EPSV reply'));
	client.socket.write('LIST\r\n');
	assert.match(await timeout(client.lines.next(), 'TLS LIST preliminary reply'), /^150 /);
	const data = openTlsData(port);
	await timeout(data.connected, 'TLS data handshake');
	assert.ok((await timeout(data.completed, 'TLS LIST data')).length > 0);
	assert.match(await timeout(client.lines.next(), 'TLS LIST completion'), /^226 /);
	client.socket.end('QUIT\r\n');
});

test('commits a successful STOR without leaving a partial file', async () => {
	const client = await connectControl();
	await login(client);
	client.socket.write('EPSV\r\n');
	const port = passivePort(await timeout(client.lines.next(), 'EPSV reply'));
	client.socket.write('STOR /upload-integration.txt\r\n');
	assert.match(await timeout(client.lines.next(), 'STOR preliminary reply'), /^150 /);
	const data = openData(port);
	await timeout(data.connected, 'upload data connection');
	data.socket.end('complete upload');
	await timeout(data.completed, 'upload data completion');
	assert.match(await timeout(client.lines.next(), 'STOR completion'), /^226 /);
	const destination = path.join(runtime, 'files/upload-integration.txt');
	assert.equal(fs.readFileSync(destination, 'utf8'), 'complete upload');
	if (process.platform !== 'win32') {
		assert.equal(fs.statSync(destination).mode & 0o777, 0o644);
	}
	assert.deepEqual(
		fs.readdirSync(path.join(runtime, 'files')).filter(name => name.endsWith('.part')),
		[]
	);
	client.socket.end('QUIT\r\n');
});

test('deletes a failed STOR temporary file and preserves the destination', async () => {
	const destination = path.join(runtime, 'files/interrupted-upload.txt');
	fs.writeFileSync(destination, 'original contents');
	const client = await connectControl();
	await login(client);
	client.socket.write('EPSV\r\n');
	const port = passivePort(await timeout(client.lines.next(), 'EPSV reply'));
	client.socket.write('STOR /interrupted-upload.txt\r\n');
	assert.match(await timeout(client.lines.next(), 'STOR preliminary reply'), /^150 /);
	const data = openData(port);
	data.completed.catch(() => {});
	await timeout(data.connected, 'interrupted data connection');
	data.socket.write('partial contents');
	data.socket.resetAndDestroy();
	// Leave enough room for the server's data-idle deadline when an RST is not
	// delivered immediately by the host TCP stack.
	assert.match(
		await timeout(client.lines.next(), 'failed STOR reply', 7000),
		/^(425|426) /
	);
	assert.equal(fs.readFileSync(destination, 'utf8'), 'original contents');
	assert.deepEqual(
		fs.readdirSync(path.join(runtime, 'files')).filter(name => name.endsWith('.part')),
		[]
	);
	client.socket.end('QUIT\r\n');
});

test('deletes an in-progress STOR temporary file during server shutdown', async () => {
	const destination = path.join(runtime, 'files/shutdown-upload.txt');
	fs.writeFileSync(destination, 'original before shutdown');
	const client = await connectControl();
	await login(client);
	client.socket.write('EPSV\r\n');
	const port = passivePort(await timeout(client.lines.next(), 'EPSV reply'));
	client.socket.write('STOR /shutdown-upload.txt\r\n');
	assert.match(await timeout(client.lines.next(), 'STOR preliminary reply'), /^150 /);
	const data = openData(port);
	data.completed.catch(() => {});
	await timeout(data.connected, 'shutdown data connection');
	data.socket.write('incomplete data');

	await timeout((async () => {
		while (!fs.readdirSync(path.join(runtime, 'files'))
			.some(name => name.endsWith('.part'))) {
			await new Promise(resolve => setTimeout(resolve, 10));
		}
	})(), 'temporary upload creation');
	const exited = new Promise(resolve => serverProcess.once('exit', resolve));
	serverProcess.kill('SIGTERM');
	await timeout(exited, 'server shutdown');

	assert.equal(fs.readFileSync(destination, 'utf8'), 'original before shutdown');
	assert.deepEqual(
		fs.readdirSync(path.join(runtime, 'files')).filter(name => name.endsWith('.part')),
		[]
	);
});
