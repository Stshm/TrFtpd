#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const conf = require('../conf.js');
const { setUserPassword } = require('../lib/account-store.js');

function parseArguments(argv) {
	const result = { config: 'etc/trftpd.conf', passwordStdin: false };
	for (let i = 0; i < argv.length; i++) {
		if (argv[i] === '--password-stdin') {
			result.passwordStdin = true;
		} else if (argv[i] === '--config' && argv[i + 1]) {
			result.config = argv[++i];
		} else {
			throw new Error('Usage: npm run setup-admin -- [--password-stdin] [--config FILE]');
		}
	}
	return result;
}

function readHidden(prompt) {
	return new Promise(function(resolve, reject) {
		if (!process.stdin.isTTY || !process.stdin.setRawMode) {
			reject(new Error('Interactive input requires a TTY; use --password-stdin'));
			return;
		}

		let value = '';
		process.stdout.write(prompt);
		process.stdin.setRawMode(true);
		process.stdin.setEncoding('utf8');
		process.stdin.resume();

		function cleanup() {
			process.stdin.removeListener('data', onData);
			process.stdin.setRawMode(false);
			process.stdin.pause();
		}

		function onData(chunk) {
			for (const character of chunk) {
				if (character === '\u0003') {
					cleanup();
					process.stdout.write('\n');
					reject(new Error('Cancelled'));
					return;
				}
				if (character === '\r' || character === '\n') {
					cleanup();
					process.stdout.write('\n');
					resolve(value);
					return;
				}
				if (character === '\u007f' || character === '\b') {
					if (value) {
						value = value.slice(0, -1);
						process.stdout.write('\b \b');
					}
					continue;
				}
				if (character >= ' ') {
					value += character;
					process.stdout.write('*');
				}
			}
		}

		process.stdin.on('data', onData);
	});
}

async function getPassword(passwordStdin) {
	if (passwordStdin) {
		return fs.readFileSync(0, 'utf8').replace(/[\r\n]+$/, '');
	}

	const first = await readHidden('New admin password: ');
	const second = await readHidden('Confirm admin password: ');
	if (first !== second) throw new Error('Passwords do not match');
	return first;
}

async function main() {
	const options = parseArguments(process.argv.slice(2));
	const configPath = path.resolve(options.config);
	const config = conf.readConfig(configPath);
	if (!config.PathPasswd) throw new Error('PathPasswd is missing from ' + configPath);
	const passwordFile = path.isAbsolute(config.PathPasswd)
		? config.PathPasswd
		: path.resolve(process.cwd(), config.PathPasswd);
	const password = await getPassword(options.passwordStdin);

	setUserPassword(passwordFile, 'admin', password);
	console.log('Updated the admin password in ' + passwordFile);
}

main().catch(function(e) {
	console.error('Failed to update the admin password: ' + e.message);
	process.exitCode = 1;
});
