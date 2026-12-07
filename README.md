# TrFtpd

TrFtpd is a small FTP/FTPS server and web administration interface written in
Node.js. It began as a learning project and is currently being modernized.

> **Security warning:** this repository contains the historical `admin/admin`
> development credential. Run the admin setup command before exposing either
> service to another machine.

## Requirements

- Node.js 20 or newer
- OpenSSL (only for generating a local development certificate)

The project currently has no third-party runtime dependencies.

## Development checks

```sh
npm test
npm run check
npm run test:integration
```

The integration suite starts a temporary local FTP server and requires permission
to open loopback sockets. It covers pipelined commands, active and passive data
connections, explicit FTPS, successful and interrupted uploads, and shutdown.

## Local setup

Generate a self-signed certificate for development:

```sh
./mktlskey.sh
```

The generated private key and certificate are written below `etc/` and are
ignored by Git. The certificate is intended for local development only.

Start the FTP server (the default control port is `8021`):

```sh
node trftpd.js
```

Start the web administration interface:

```sh
node ftpwebadm.js
```

Then open `https://localhost:9443`.

Configuration is read from `etc/trftpd.conf`. Relative paths in that file are
resolved from the directory in which the process is started.

Passive data connections use `PassivePortMin` through `PassivePortMax`.
`DataConnectionTimeoutMs` limits passive accept waits, active connection waits,
idle data sockets, and TLS data handshakes. Occupied passive ports are retried
up to ten times within the configured range.

On POSIX systems, `UploadFileMode` sets the final permissions for successful
FTP uploads, including overwrites. It defaults to `0600`. To let a web server
running under a different OS account read the uploaded files, set
`UploadFileMode = 0644` and ensure that account can traverse the parent
directories. Restart trftpd to apply the setting.

Uploads are initially created with mode `0600` subject to the process umask.
After a successful transfer, trftpd applies the configured mode before renaming
the file into place and before calling the upload handler. The final mode is
independent of the process umask. On Windows, file access follows the
filesystem's permissions.

## Administrator setup

The administrator login name is fixed as `admin`. Set its deployment password
interactively before starting the service:

```sh
npm run setup-admin
```

The prompt does not echo the password. New passwords must contain at least 12
characters and are stored using scrypt. Existing historical SHA-256 records can
still be verified during migration.

For non-interactive provisioning, pass the password over standard input rather
than placing it in command-line arguments:

```sh
printf '%s\n' "$TRFTPD_NEW_PASSWORD" | npm run setup-admin -- --password-stdin
```

## Anonymous FTP

Anonymous access is disabled by default. To enable it, change the following
setting in `etc/trftpd.conf`:

```ini
AllowAnonymous = true
```

Both `USER anonymous` and `USER guest` map to the locked `guest` account and
therefore share its home directory, group, and ACL permissions. The supplied
`PASS` value is not authenticated, but it must have an email-address shape such
as `ftp-user@example.com`. The guest password field remains locked and cannot be
used for ordinary password authentication.

## Upload handlers

TrFtpd emits an upload event after the destination file has been fully flushed.
To run trusted application code for each completed upload, set a CommonJS module
in `etc/trftpd.conf`:

```ini
UploadHandler = 'examples/on-upload.js'
```

The module must export an asynchronous or synchronous function:

```js
module.exports = async function onUpload(event) {
	// event: type, user, path, relativePath, bytes, uploadedAt
};
```

See `examples/on-upload.js` for a content-aware JSON example. Handler failures
are logged and do not change the FTP upload result. Handler modules execute with
the same operating-system permissions as the server, so configure only trusted
code.

Uploads are written to a sibling temporary file and atomically moved into place
only after the data stream flushes successfully. Transfer errors, timeouts,
client resets, and server shutdown remove the temporary file without replacing
an existing destination. Upload events are published only after the move.
