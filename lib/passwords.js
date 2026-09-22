'use strict';

const crypto = require('node:crypto');

const SCRYPT_KEY_LENGTH = 64;
const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;

function hashPassword(password) {
	const value = String(password);
	const salt = crypto.randomBytes(16);
	const derivedKey = crypto.scryptSync(value, salt, SCRYPT_KEY_LENGTH, {
		N: SCRYPT_N,
		r: SCRYPT_R,
		p: SCRYPT_P
	});

	return [
		'scrypt',
		SCRYPT_N,
		SCRYPT_R,
		SCRYPT_P,
		salt.toString('base64'),
		derivedKey.toString('base64')
	].join('$');
}

function verifyScrypt(password, storedHash) {
	const fields = storedHash.split('$');
	if (fields.length !== 6 || fields[0] !== 'scrypt') return false;

	const N = Number(fields[1]);
	const r = Number(fields[2]);
	const p = Number(fields[3]);
	const salt = Buffer.from(fields[4], 'base64');
	const expected = Buffer.from(fields[5], 'base64');
	if (!Number.isInteger(N) || !Number.isInteger(r) || !Number.isInteger(p) ||
		N < 2 || r < 1 || p < 1 || salt.length < 16 || expected.length < 32) {
		return false;
	}

	const actual = crypto.scryptSync(String(password), salt, expected.length, {
		N,
		r,
		p
	});
	return crypto.timingSafeEqual(actual, expected);
}

function verifyLegacy(password, storedHash, algorithm) {
	const separator = storedHash.indexOf('$');
	if (separator <= 0) return false;

	const salt = storedHash.slice(0, separator);
	const expectedHex = storedHash.slice(separator + 1);
	if (!/^[0-9a-f]+$/i.test(expectedHex) || expectedHex.length % 2 !== 0) {
		return false;
	}

	const actual = crypto.createHash(algorithm || 'sha256')
		.update(salt + String(password), 'utf8')
		.digest();
	const expected = Buffer.from(expectedHex, 'hex');
	return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

function verifyPassword(password, storedHash, legacyAlgorithm) {
	if (!storedHash || storedHash === 'x' || storedHash === '*') return false;
	try {
		if (storedHash.startsWith('scrypt$')) {
			return verifyScrypt(password, storedHash);
		}
		return verifyLegacy(password, storedHash, legacyAlgorithm);
	} catch (e) {
		return false;
	}
}

module.exports = {
	hashPassword,
	verifyPassword
};
