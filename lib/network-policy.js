'use strict';

const net = require('node:net');

function normalizeAddress(address) {
	const value = String(address || '').toLowerCase();
	return value.startsWith('::ffff:') ? value.slice(7) : value;
}

function isSafeActiveTarget(controlAddress, family, address, port) {
	const numericFamily = Number(family);
	const numericPort = Number(port);
	const targetAddress = normalizeAddress(address);
	const ipVersion = numericFamily === 1 ? 4 : numericFamily === 2 ? 6 : 0;

	return (numericFamily === 1 || numericFamily === 2) &&
		net.isIP(targetAddress) === ipVersion &&
		targetAddress === normalizeAddress(controlAddress) &&
		Number.isInteger(numericPort) &&
		numericPort > 0 && numericPort <= 65535;
}

module.exports = {
	isSafeActiveTarget,
	normalizeAddress
};
