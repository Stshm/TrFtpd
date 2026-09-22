'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const { hashPassword } = require('./passwords.js');

function setUserPassword(filename, username, password) {
	const value = String(password);
	if (value.length < 12) {
		throw new Error('Password must contain at least 12 characters');
	}
	if (value.length > 1024 || /[\r\n]/.test(value)) {
		throw new Error('Password is too long or contains a line break');
	}

	const lines = fs.readFileSync(filename, 'utf8').split(/\r?\n/);
	let matches = 0;
	const updatedLines = lines.map(function(line) {
		if (!line) return line;
		const fields = line.split(':');
		if (fields[0] !== username) return line;
		if (fields.length < 7) throw new Error('Malformed account record for ' + username);
		matches++;
		fields[1] = hashPassword(value);
		return fields.join(':');
	});

	if (matches !== 1) {
		throw new Error('Expected exactly one account record for ' + username);
	}

	const temporary = path.join(
		path.dirname(filename),
		'.' + path.basename(filename) + '.' + process.pid + '.' + crypto.randomUUID()
	);
	try {
		fs.writeFileSync(temporary, updatedLines.join('\n'), {
			encoding: 'utf8',
			mode: 0o600,
			flag: 'wx'
		});
		fs.renameSync(temporary, filename);
		fs.chmodSync(filename, 0o600);
	} catch (e) {
		try { fs.unlinkSync(temporary); } catch (cleanupError) {}
		throw e;
	}
}

module.exports = {
	setUserPassword
};
