'use strict';

const { StringDecoder } = require('node:string_decoder');

class FtpControlParser {
	constructor(options) {
		const settings = options || {};
		this.maxLineBytes = settings.maxLineBytes || 8192;
		this.maxBufferBytes = settings.maxBufferBytes || 65536;
		this.buffer = '';
		this.decoder = new StringDecoder('utf8');
	}

	push(chunk) {
		this.buffer += Buffer.isBuffer(chunk)
			? this.decoder.write(chunk)
			: String(chunk);
		if (Buffer.byteLength(this.buffer, 'utf8') > this.maxBufferBytes) {
			throw controlError('FTP control buffer exceeded its limit');
		}

		const lines = [];
		let separator;
		while ((separator = this.buffer.indexOf('\r\n')) !== -1) {
			const line = this.buffer.slice(0, separator);
			this.buffer = this.buffer.slice(separator + 2);
			if (Buffer.byteLength(line, 'utf8') > this.maxLineBytes) {
				throw controlError('FTP command exceeded its line limit');
			}
			lines.push(line);
		}
		return lines;
	}
}

function controlError(message) {
	const error = new Error(message);
	error.code = 'ERR_FTP_CONTROL_LIMIT';
	return error;
}

function parseCommandLine(line) {
	const match = /^([A-Za-z]{3,4})(?:[ \t](.*))?$/.exec(line);
	if (!match) return undefined;
	return {
		command: match[1].toLowerCase(),
		parameter: match[2] === undefined ? '' : match[2]
	};
}

function redactCommandLine(line) {
	return /^PASS(?:[ \t]|$)/i.test(line) ? 'PASS ********' : line;
}

module.exports = {
	FtpControlParser,
	parseCommandLine,
	redactCommandLine
};
