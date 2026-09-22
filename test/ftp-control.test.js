'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const {
	FtpControlParser,
	parseCommandLine,
	redactCommandLine
} = require('../lib/ftp-control.js');

test('keeps fragmented commands until CRLF arrives', () => {
	const parser = new FtpControlParser();
	assert.deepEqual(parser.push(Buffer.from('USER ad')), []);
	assert.deepEqual(parser.push(Buffer.from('min\r\n')), ['USER admin']);
});

test('returns every command from one TCP chunk in order', () => {
	const parser = new FtpControlParser();
	assert.deepEqual(
		parser.push(Buffer.from('USER admin\r\nPASS admin\r\nSYST\r\n')),
		['USER admin', 'PASS admin', 'SYST']
	);
});

test('preserves a split UTF-8 sequence', () => {
	const parser = new FtpControlParser();
	const command = Buffer.from('CWD 日本語\r\n');
	assert.deepEqual(parser.push(command.subarray(0, 7)), []);
	assert.deepEqual(parser.push(command.subarray(7)), ['CWD 日本語']);
});

test('enforces line and buffer limits', () => {
	const lineParser = new FtpControlParser({ maxLineBytes: 4 });
	assert.throws(() => lineParser.push('12345\r\n'), { code: 'ERR_FTP_CONTROL_LIMIT' });
	const bufferParser = new FtpControlParser({ maxBufferBytes: 4 });
	assert.throws(() => bufferParser.push('12345'), { code: 'ERR_FTP_CONTROL_LIMIT' });
});

test('parses commands independently from their parameters', () => {
	assert.deepEqual(parseCommandLine('PASS value with spaces'), {
		command: 'pass',
		parameter: 'value with spaces'
	});
	assert.deepEqual(parseCommandLine('PWD'), { command: 'pwd', parameter: '' });
	assert.equal(parseCommandLine('TOOLONG value'), undefined);
});

test('redacts PASS without hiding other commands', () => {
	assert.equal(redactCommandLine('pass very-secret'), 'PASS ********');
	assert.equal(redactCommandLine('USER admin'), 'USER admin');
});
