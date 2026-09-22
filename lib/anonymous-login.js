'use strict';

function isAnonymousUser(username) {
	const normalized = String(username || '').toLowerCase();
	return normalized === 'anonymous' || normalized === 'guest';
}

function isValidAnonymousPassword(password) {
	const value = String(password || '');
	return value.length <= 254 &&
		/^[^\s@]+@[^\s@]+$/.test(value);
}

module.exports = {
	isAnonymousUser,
	isValidAnonymousPassword
};
