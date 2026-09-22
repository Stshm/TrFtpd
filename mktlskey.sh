#!/bin/sh
set -eu

openssl req \
	-x509 \
	-newkey rsa:2048 \
	-sha256 \
	-nodes \
	-days 365 \
	-subj '/CN=localhost' \
	-config /dev/null \
	-keyout etc/tls-key.pem \
	-out etc/tls-cert.pem

chmod 600 etc/tls-key.pem
printf '%s\n' 'Created etc/tls-key.pem and etc/tls-cert.pem (development only).'
