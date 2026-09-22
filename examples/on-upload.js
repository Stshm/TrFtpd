'use strict';

const fs = require('node:fs/promises');

module.exports = async function onUpload(event) {
	if (!event.relativePath.endsWith('.json')) return;

	const contents = await fs.readFile(event.path, 'utf8');
	const document = JSON.parse(contents);
	console.log('Processed uploaded JSON:', {
		user: event.user,
		path: event.relativePath,
		bytes: event.bytes,
		keys: Object.keys(document)
	});
};
