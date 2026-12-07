'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

class UploadTarget {
	constructor(destinationPath) {
		this.destinationPath = path.resolve(destinationPath);
		this.temporaryPath = path.join(
			path.dirname(this.destinationPath),
			'.' + path.basename(this.destinationPath) +
			'.upload-' + process.pid + '-' + crypto.randomUUID() + '.part'
		);
		this.committed = false;
	}

	createWriteStream() {
		return fs.createWriteStream(this.temporaryPath, {
			flags: 'wx',
			mode: 0o600
		});
	}

	commit(mode = 0o600) {
		if (process.platform !== 'win32') {
			fs.chmodSync(this.temporaryPath, mode);
		}
		fs.renameSync(this.temporaryPath, this.destinationPath);
		this.committed = true;
	}

	cleanup() {
		if (this.committed) return;
		try {
			fs.unlinkSync(this.temporaryPath);
		} catch (e) {
			if (e.code !== 'ENOENT') throw e;
		}
	}
}

module.exports = {
	UploadTarget
};
