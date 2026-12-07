/*
 *   TrFtp: ftp server application
 *   version: 0.9b
 *
 *
 */

var net = require('net');
var tls = require('tls');
var crypto = require('crypto');
var fs = require('fs');
var util = require('util');
var path = require('path');
var os   = require('os');
var emitter = require('events').EventEmitter;
var pipeline = require('stream').pipeline;

var acl = require('./acl.js');
var conf = require('./conf.js');
var safePath = require('./lib/safe-path.js');
var networkPolicy = require('./lib/network-policy.js');
var uploadEvents = require('./lib/upload-events.js');
var ftpControl = require('./lib/ftp-control.js');
var UploadTarget = require('./lib/upload-target.js').UploadTarget;

/* set up global variable */
var pathConf 	 = undefined;
pathConf     = path.join(process.cwd(), 'etc/trftpd.conf');

/* set up parameters */
var debug 		 = true;
var ctrlPort 	 = 0;
var pathPasswd 	 = undefined;
var pathGroup 	 = undefined;
var dirPathFiles = undefined;
/* log files */
var pathLog		 = undefined;
var logFormat 	 = undefined;
var logLevel     = 0;
/* TLS keys */
var tlsKey       = undefined;
var tlsCert		 = undefined;
/* reply for SYST */
var sysType      = os.type();
var config = conf.readConfig(pathConf);
var allowAnonymous = config['AllowAnonymous'] === 'true';
var uploadFileMode = config['UploadFileMode'] ?? '0600';
if(!/^0?[0-7]{3}$/.test(uploadFileMode))
	throw new Error('UploadFileMode must be an octal file mode such as 0600 or 0644');
uploadFileMode = Number.parseInt(uploadFileMode, 8);
var dataConnectionTimeoutMs = Number(config['DataConnectionTimeoutMs']) || 30000;
var passivePortMin = Number(config['PassivePortMin']) || 30001;
var passivePortMax = Number(config['PassivePortMax']) || 39999;
if(dataConnectionTimeoutMs < 1000 || dataConnectionTimeoutMs > 3600000)
	throw new Error('DataConnectionTimeoutMs must be between 1000 and 3600000');
if(passivePortMin < 1 || passivePortMax > 65535 || passivePortMin > passivePortMax)
	throw new Error('Invalid passive port range');

/* program path */
var pathProg = process.cwd();
/* control port */
ctrlPort 	 = Number(config['CtrlPort']);
/* passwd file for this service */
if(config['PathPasswd'].match(/^\//))
	acl.pathPasswd = config['PathPasswd'];
else
	acl.pathPasswd = path.join(pathProg, config['PathPasswd']);
/* group file */
if(config['PathGroup'].match(/^\//))
	acl.pathGroup = config['PathGroup'];
else
	acl.pathGroup = path.join(pathProg,config['PathGroup']);
/* ftp root path */
if(config['DirPathFiles'].match(/^\//))
	acl.dirPathFiles = config['DirPathFiles'];
else
	acl.dirPathFiles = path.join(pathProg,config['DirPathFiles']);

/* stored hashed password algol */
acl.hashAlgo = config['HashAlgo']
var uploadEventBus = new uploadEvents.UploadEventBus(acl.dirPathFiles);
uploadEventBus.on('error', function(e) {
	console.error('Upload handler failed: ' + e.stack);
});
if(config['UploadHandler']) {
	var configuredUploadHandler = uploadEvents.loadUploadHandler(
		config['UploadHandler'], pathProg
	);
	uploadEventBus.addHandler(configuredUploadHandler.handler);
}
/* path of log file */
if(config['PathLog'].match(/^\//))
	pathLog	= config['PathLog'];
else
	pathLog = path.join(pathProg, config['PathLog']);
/* log format eg. [%t] - %a - %u - %p */
logFormat	 = config['LogFormat']; 
/* log level */
logLevel     = config['LogLevel']; 
/* tls key file */
if(config['FileTlsKey'].match(/^\//))
	tlsKey = config['FileTlsKey'];
else
	tlsKey = path.join(pathProg, config['FileTlsKey']);
/* tls cert file */
if(config['FileTlsCert'].match(/^\//))
	tlsCert = config['FileTlsCert'];
else
	tlsCert = path.join(pathProg, config['FileTlsCert']);
/* string for syst */
if(config['SystemType'])
	sysType = config['SystemType'];
/* for debug */
if(config['Debug'] === 'true')
	debug = true;
else
	debug = false;

/* debug log */
debugLog('Server parameters');
debugLog('  Configuration file = ' + pathConf);
debugLog('  Passwd file        = ' + acl.pathPasswd);
debugLog('  Group  file        = ' + acl.pathGroup);
debugLog('  Ftp root directory = ' + acl.dirPathFiles);
debugLog('  Ftp user directory = ' + acl.dirPathUsers);
debugLog('  Log file           = ' + pathLog);
debugLog('  Log level          = ' + logLevel);
debugLog('  Log format         = ' + logFormat);
debugLog('  TLS key file       = ' + tlsKey);
debugLog('  TLS cert file      = ' + tlsCert);

/* set up parameters for ftp session object */
var optGlobal = { 'pathRoot': acl.dirPathFiles,
				  'pathLog': pathLog,
				  'logLevel': logLevel,
				  'logFormat': logFormat,
				  'encoding' : 'utf8',
				  'sysType'  : sysType,
				  'allowAnonymous': allowAnonymous,
				  'dataConnectionTimeoutMs': dataConnectionTimeoutMs,
				  'passivePortRange': {min: passivePortMin, max: passivePortMax}
};

/* for AUTH TLS */
var cred = tls.createSecureContext({key:  fs.readFileSync(tlsKey),  
					  			    cert: fs.readFileSync(tlsCert) 
						           });
var optTls = { secureContext: cred,
			   isServer: true,
			   requestCert: false			
};

/* class constants */
const DEFAULT_CTRL_PORT = 21;
const DEFAULT_DATA_PORT = 20;
const ALT_CTRL_PORT = 8021;

const REPLY_CODES = {
	110: 'Restart marker reply.',
	120: 'Service ready in %d minutes.',
	125: 'Data connection already open; transfer starting.',
	150: 'File status okay; about to open data connection.',
	200: 'Command okay.',
		20001: 'PORT command succcessful.',
		20002: 'EPRT command succcessful.',
		20003: 'EPSV ALL accepted.',
		20004: 'Directory changed to %s' ,
	202: 'Command not implemented, superfluous at this site.',
	211: 'System status, or system help reply.',
		21101: 'Extensions supported\r\n' + 
			   ' AUTH TLS\r\n PBSZ\r\n PROT\r\n OPTS UTF8 ON\r\n',
	212: 'Directory status.',
	213: 'File status.',
	214: 'Help message.',
	215: '%s.',
	220: 'Service ready for new user.',
	221: 'Service closing control connection.',
	225: 'Data connection open; no transfer in progress.',
	226: 'Closing data connection.',
	227: 'Entering Passive Mode (%d,%d,%d,%d,%d,%d).',
	229: 'Entering Passive Mode (|||%d|).',
	230: 'User logged in, proceed.',
	234: 'Acceped %s security mechanism.',
	250: 'Requested file action okay, completed.',
	257: '%s created.', /* %s = path name */
		25701: 'Current directory is %s',
	331: 'User name okay, need password.',
	332: 'Need account for login.',
	350: 'Requested file action pending further information.', 
	421: 'Service not available, closing control connection.',
	425: 'Cannot open data connection.',
	426: 'Connection closed; transfer aborted.',
	450: 'Requested file action not taken. File unavailable',
	451: 'Requested action aborted: local error in processing.',
	452: 'Requested action not taken.', /* disk full */
	500: 'Syntax error, command unrecognized.',
	501: 'Syntax error in parameters or arguments.',
	502: 'Command not implemented.',
	503: 'Bad sequence of commands.',
		50301: 'EPSV ALL received - command not allowed after EPSV ALL.',
		50302: 'User already logged in.',
		50303: 'Tls negotiation failed.',
	504: 'Command not implemented for that parameter.',
	521: 'Requested action not taken: Cannot create file.',
		52101: 'Requested action not taken: No such directory, or unavailable.',
	522: 'Network protocol not supported, use (%s).', /* %s = 1,2 or 1 or 2 */
		52201: 'Cannot bind to IPv4 address, try EPSV (%s).',
	530: 'Not logged in.',
	532: 'Need account for storing files.',
	550: 'Requested action not taken: File unavailable',
		55001: 'Requested action not taken: No such file, or unavailable.',
		55002: 'Requested action not taken: Permission denied.',
	551: 'Requested action aborted: page type unknown.',
	552: 'Requested file action aborted: Exceeded storage allocation',
	553: 'Requested action not taken.'
};


const S_IFMT  = parseInt("0170000",8); /* file type mask*/
const S_IFREG = parseInt("0100000",8); /* file */
const S_IFDIR = parseInt("0040000",8); /* directory */

function debugLog(msg){ 
	if(debug) 
		console.log('Debug: ' + msg);
}

/* %t = time 
 * %a = ip address
 * %u = user name 
 * %p = processing
 **/
class Logger {
	constructor(emitter, writer, level, format){
		this.logFormat = '[%t] - %a - %u - %p';
		this.logWriter = writer;
		this.logLevel  = level;

		if(format) 
			this.logFormat = format;

		var self = this;
		this.logWriter.on('error',function(e) {
			debugLog('Error: Cannot open log file -> ' + e.message);
		});
		emitter.on('log',function(level, proc, host, user){
			if(self.logLevel >= level)
				self.log(proc, host, user);
		});
	}
	log(proc, host, user){
		if(this.logWriter.destroyed || this.logWriter.writableEnded) return;
		var logStr = this.logFormat;

		logStr = logStr.replace(/\%t/, (new Date()).toString());
		logStr = logStr.replace(/\%a/, host);
		logStr = logStr.replace(/\%u/, user);
		logStr = logStr.replace(/\%p/, 
					proc.replace(/^pass (.+)$/i, 'PASS ********'));
		this.logWriter.write(logStr + '\r\n');
	}
	close(){
		if(this.logWriter && !this.logWriter.destroyed){
			this.logWriter.end();
		}
	}
}

function formatDate(d){
	var strDate = '';
	var monEN = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug',
		         'Sep','Oct','Nov','Dec'];
	var y  = ' ' + d.getFullYear();
	var mon = monEN[d.getMonth()];
	var dd  = (' ' + d.getDate()).slice(-2);
	var hh  = ('0' + d.getHours()).slice(-2);
	var mm  = ('0' + d.getMinutes()).slice(-2);
	
	if((new Date()).getFullYear() === d.getFullYear())
		return mon + ' ' + dd + ' ' + hh + ':' + mm;

	return mon + ' ' + dd + ' ' + y;
}

/* format string of drirectory listing 
 *  XXX it's not good enough clean....
**/
function getDirectoryListSync(dir, fAcl){
	var files;
	try {
		files = fs.readdirSync(dir);
	}catch(e){
		debugLog('Cannot read directory: ' + e.message);
		throw(e);
	}
	
	var i = 0;
	var lines = {};
	for(i in files){
		lines[i] = getDirectoryLineSync(dir, files[i], fAcl);
	}
	return formatDirectoryLines(lines);
}

function getFileListSync(file, fAcl){
	return formatDirectoryLines({
		0: getDirectoryLineSync(path.dirname(file), path.basename(file), fAcl)
	});
}

function formatDirectoryLines(lines){
	var listString = '';
	var oLen = 0;
	var gLen = 0;
	var sLen = 0;
	var i;
	for(i in lines){
		if(oLen < lines[i][7]) oLen = lines[i][7];
		if(gLen < lines[i][8]) gLen = lines[i][8];
		if(sLen < lines[i][9]) sLen = lines[i][9];
	}
	var j = 0;
	for(j in lines) {
		var f = lines[j][6];
		if ( f.match(/^\./) ) {
			 continue;
		}
		listString += lines[j][0] + ' ' + lines[j][1] + ' ';
		var k, oStr = lines[j][2];
		for(k = 0; k < oLen; k++) oStr += ' ';
		listString += oStr.substr(0,oLen) + ' ';
		var gStr = lines[j][3];
		for(k = 0; k < gLen; k++) gStr += ' ';
		listString += gStr.substr(0,gLen) + ' ';
		var sStr = '';
		for(k = 0; k < sLen; k++) sStr += ' ';
		listString += (sStr + lines[j][4]).slice(-1 * sLen) + ' ' + 
						lines[j][5] + ' ' +	lines[j][6] + '\r\n';
	}
	return listString;
}

function getDirectoryLineSync(dir, fname, fAcl){

	var line = [];
	var stat = fs.statSync(path.join(dir, fname));
	var mode = stat['mode'];
	var d     = '';
	var owner = 'nobody';
	var urwx  = '';
    var group = 'nobody';
    var grwx  = '';
    var orwx  = '';
	var end = false;
	/* is directory */
    if( (mode & S_IFMT) == S_IFREG){
		d = "-";
		_formatLine(fAcl);
		return line;
	}

	if( (mode & S_IFMT) == S_IFDIR){
		d =   "d";
		_formatLine(acl.getAclOwnersSync(path.join(dir, fname)));
		return line;
    }
 
	return line;
	
	function _formatLine(_acl){
		if(_acl['owner']) {
			owner = _acl['owner'][0];
			(_acl['owner'][1].search(/r/) === -1)? urwx += '-' : urwx += 'r';
			(_acl['owner'][1].search(/w/) === -1)? urwx += '-' : urwx += 'w';
			(d === 'd')? urwx += 'x' : urwx += '-';
		}else{
			urwx = '---';
		}
		if(_acl['group']) {
			group = _acl['group'][0].substring(2);
			(_acl['group'][1].search(/r/) === -1)? grwx += '-' : grwx += 'r';
			(_acl['group'][1].search(/w/) === -1)? grwx += '-' : grwx += 'w';
			(d === 'd')? grwx += 'x' : grwx += '-';
		}else{
			grwx = '---';
		}
		if(_acl['other']) {
			(_acl['other'][1].search(/r/) === -1)? orwx += '-' : orwx += 'r';
			(_acl['other'][1].search(/w/) === -1)? orwx += '-' : orwx += 'w';
			(d === 'd')? orwx += 'x' : orwx += '-';
		}else{
			orwx = '---';
		}
		
		line[0] = d + urwx + grwx + orwx;
		line[1] = '1';
		line[2] = owner;
		line[3] = group;
		line[4] = stat['size'].toString(10);
		line[5] = formatDate(stat['mtime']);
		line[6] = fname;
		line[7] = line[2].length;
		line[8] = line[3].length;
		line[9] = line[4].length;
		
	}
}

/* class to treat static data as readable */
const Readable = require('stream').Readable;

class TextReader extends Readable { 

	constructor(data, opt){
		super(opt);
    	this._data   = data;
    	this._pos    = 0;
		this._encoding = 'utf8';
		this._length = data.length;
		debugLog('dataLen=' + this._length)
	}
	
	setEncoding(enc){
		this._encoding = enc;
	}

	_read() {
		if(this._pos < this._length){
			var chunk = Buffer.from(this._data, this._encoding);
			this.push(chunk);
			this._pos = this._length;
		}else{
			this.push(null);
		}
	}
}
/* end of class */

class FtpCommandInterpreter extends  emitter{
	constructor(opts){
		super();
		this.allowAnonymous = Boolean(opts && opts.allowAnonymous);
		this.list = {
			'quit': this.onQuit,
			'user': this.onUser,
			'pass': this.onPass,
			'port':	this.onPort,
			'eprt': this.onEprt,
			'pasv': this.onPasv,
			'epsv': this.onEpsv,
			'retr':	this.onRetr,
			'stor': this.onStor,
			'dele': this.onDele,
			'list': this.onList,
			'nlst': this.onNlst,
			'type': this.onType,
			'syst': this.onSyst,
			'noop':	this.onNoop,
			'pwd' : this.onPwd,
			'cwd' : this.onCwd,
			'cdup': this.onCdup,
			'mkd' : this.onMkd,
			'rmd' : this.onRmd,
			/* rfc 4217 */
			'auth': this.onAuth,
			'pbsz': this.onPbsz,
			'prot': this.onProt,
			'ccc' : undefined, 
			'feat': this.onFeat,
			'opts': this.onOpts
		};
	}

	disable(command){
		debugLog('disable command -> ' + command);
		if(command in this.list)
			this.list[command] = false;
	}
	enable(command, onFunc){
		debugLog('enable command -> ' + command);
		if(command in this.list)
			this.list[command] = onFunc;
	}
	applyPermissions(pLine){
		var p = pLine.split('|');
		var	cmds = p[1].split(',');
		var i = 0;
		var key = '';
		if(p[0] === 'allow'){
			for( i in cmds) this.disable(cmds[i]);
		}else if(p[0] === 'deny'){
			for (key in this.list) this.disable(key);
			for( i in cmds) this.enable(cmds[i]);
		}
	}
	/* QUIT */
	onQuit(session){
		var self = session.commands;
		self.emit('quit');
	}
	/* USER */
	onUser(session, param){
		if(!session.login){
			session.user = param;
			session.reply(331);
		}else{
			session.reply(503, 2);
		}
	}
	/* PASS */
	onPass(session, param){
		var self = session.commands;
		if(session.user && !session.login) {
			acl.authenticateFtpUser(session.user, param, self.allowAnonymous, function(uInf){
				if(uInf){
					session.login = true;
					session.user = uInf['user'];
					session.pwd = self.resolvePath(uInf['home'],
														session.pwd, 
														session.pathRoot);
					/* set command permission */
					if(uInf['permissions'].trim()){
						self.applyPermissions(uInf['permissions'].trim());
						session.reply(230);
					}else{
						acl.getGroupByGid(uInf['gid'], function(gInf){
							if(!gInf){
								session.login = false;
								session.reply(530);
								return;
							}
							self.applyPermissions(gInf['permissions'].trim());
							session.reply(230);
						});
					}
				}else{
					session.reply(530);
				}
			});
		}else{
			session.reply(503);
		}
	}
	/* PORT */
	onPort(session, param){
		var self = session.commands;
		if(!self.checkLogin(session)) return;
		if(self.checkEpsvAll(session)) return;
		
		var p = String(param || '').split(',');
		var port = (p[4] * 0x100) + ( 1 * p[5]);
		var address = p[0] +'.' + p[1] +'.' + p[2] +'.' + p[3];
		if(p[0] >= 0 && p[0] <= 255 && p[1] >= 0 && p[1] <= 255 &&
		   p[2] >= 0 && p[2] <= 255 && p[3] >= 0 && p[3] <= 255 &&
		   networkPolicy.isSafeActiveTarget(session.activeAddress, 1, address, port)) {

			session.activeAddress = address;
		    session.activePort    = port;

			debugLog('PORT -> ip: ' + session.activeAddress + 
							 				' port: ' + session.activePort);
			if(session.isPasv()){
				session.exitPasv();
			}
			session.reply(200, 1);
		}else{
			session.reply(501);
		}	
	}
	/* EPRT */
	onEprt(session, param){
		var self = session.commands;
		if(!self.checkLogin(session)) return;
		if(self.checkEpsvAll(session)) return;

		var ip = self.parseExtensions(param);
		if(networkPolicy.isSafeActiveTarget(session.activeAddress,
												ip['af'], ip['addr'], ip['port'])){
			session.activeAddress = ip['addr'];
			session.activePort    = ip['port'];
			debugLog('ip: ' + session.activeAddress + 
						' port: ' + session.activePort);
			session.reply(200, 2);
			return;
		}
		session.reply(522, 0, ['1,2']);
	}
	/* PASV */
	onPasv(session){
		var self = session.commands;
		if(!self.checkLogin(session)) return;
		if(self.checkEpsvAll(session)) return;

		session.enterPasv(function(conn){
			conn.listenServer(function(error, bind){
				if(error){
					debugLog('Cannot start passive server: ' + error.message);
					session.exitPasv();
					session.reply(425);
					return;
				}
				debugLog('Server address: ' + conn.serverAddr);
				var ips = session.splitIPv4Addr(
					session.trimIPv4MapAddr(conn.serverAddr)
				);
				if(ips[0] === 0 && ips[1] === 0 && ips[2] === 0 && ips[3] === 0) {
					session.exitPasv();
					session.reply(522, 1, ['2']);
					return;
				}
				session.reply(227, 0, [ips[0],ips[1],ips[2],ips[3],
					Math.floor(bind['port']/0x100), bind['port'] % 0x100]);
			});
		});
	}
	/* EPSV */
	onEpsv(session, param){
		var self = session.commands;
		if(!self.checkLogin(session)) return;

		if(!param || param == 1 || param == 2){
			session.enterPasv(function(conn){
				conn.listenServer(function(error, bind){
					if(error){
						debugLog('Cannot start passive server: ' + error.message);
						session.exitPasv();
						session.reply(425);
						return;
					}
					debugLog('server address: ' + conn.serverAddr);
					session.reply(229, 0, [bind['port']]);
				});
			});
			return;
		}
		if(String(param || '').search(/^all/i) != -1) {
			session.epsvAll = true;
			session.reply(200, 3);
			return;
		}
		session.reply(522, 0, ['1,2']);
	}
	/* RETR */
	onRetr(session, param){
		var self = session.commands;
		if(!self.checkLogin(session)) return;

        /* open file */
		var conn = session.getConnection();

		var recvFile = self.resolvePath(param, session.pwd,
												session.pathRoot);
		/* check access control list */
		acl.checkAcl(path.dirname(recvFile), session.user, function(rwx){
			if(rwx.search(/r/) == -1) {
				session.reply(550, 2);
				return;
			}

			var reader = fs.createReadStream(recvFile);
			function onInitialReadError(e){
		            debugLog("No such file: " + e.message );
		            session.reply(550, 1);
					if(conn) /* if passive mode */
						session.pasvConnection.closeServer();
		            return;
		    }
		    reader.once('error', onInitialReadError);
			reader.on('open',function(){
				reader.removeListener('error', onInitialReadError);
				if(conn) { /* if passive mode */
					conn.transmitPasv(reader, function(replyCode, branch){
						session.reply(replyCode, branch);
					});
				}else{
					session.createDataConnection(false).transmit(reader,
													function(replyCode, branch){
						session.reply(replyCode, branch);
					});
				}
			});
		});
	}
	/* STOR */
	onStor(session, param){
		var self = session.commands;
		if(!self.checkLogin(session)) return;

		/* file for write */
		var conn = session.getConnection();

		var storFile = self.resolvePath(param, session.pwd,
												session.pathRoot);

		/* check access control list */
		acl.checkAcl(path.dirname(storFile), session.user, function(rwx){
				if(rwx.search(/w/) == -1) {
					session.reply(550, 2);
					return;
				}
			var uploadTarget = new UploadTarget(storFile);
		    var writer = uploadTarget.createWriteStream();
			function onInitialWriteError(e){
		            debugLog("Cannot create file: "  + e.message );
					try { uploadTarget.cleanup(); } catch (cleanupError) {
						debugLog('Cannot remove partial upload: ' + cleanupError.message);
					}
		            session.reply(521);
					if(conn) /* if passive mode */
						session.pasvConnection.closeServer();
		            return;
		    }
		    writer.once('error', onInitialWriteError);

			writer.on('open',function(){
				writer.removeListener('error', onInitialWriteError);
				function onTransferReply(replyCode, branch, error){
					if(replyCode < 200){
						session.reply(replyCode, branch);
						return;
					}
					if(replyCode === 226){
						try {
							uploadTarget.commit(uploadFileMode);
							session.reply(226);
							session.emit('stored', session.user, storFile,
								writer.bytesWritten);
							return;
						} catch (commitError) {
							error = commitError;
							replyCode = 451;
						}
					}
					try { uploadTarget.cleanup(); } catch (cleanupError) {
						debugLog('Cannot remove partial upload: ' + cleanupError.message);
					}
					if(error) debugLog('Upload failed: ' + error.message);
					session.reply(replyCode, branch);
				}
				if(conn){ /* if passive mode */
					conn.receivePasv(writer, onTransferReply);
				}else{
					session.createDataConnection(false).receive(writer,
						onTransferReply);
				}
			});
		});
	}
	/* LIST */
	onList(session,param){
		/* Ignore only leading option tokens; hyphens inside paths are valid. */
		var d = String(param || '').trim().replace(/^(?:-\S+\s+)+/, '');
		if(/^\-\S+$/.test(d)) d = '';
		session.commands.onFileList(session, d,true);
	}
	onNlst(session,param){
		session.commands.onFileList(session,param,false);
	}
	/* if flag is true, LIST else NLST */
	onFileList(session, param, flag){
		var self = session.commands;
		if(!self.checkLogin(session)) return;

		/* Read a directory or a single path queried before an upload. */
		var conn = session.getConnection();

		var target = self.resolvePath(param, session.pwd,
												session.pathRoot);
		fs.stat(target, function(statError, stat){
			if(statError){
				debugLog('Cannot list path: ' + statError.message);
				session.reply(550);
				if(conn) conn.closeServer();
				return;
			}
			var isDirectory = stat.isDirectory();
			var aclDirectory = isDirectory ? target : path.dirname(target);
			/* Files inherit the ACL of their containing directory. */
			acl.checkAcl(aclDirectory, session.user, function(rwx){
				if(rwx.search(/r/) == -1) {
					session.reply(550, 2);
					if(conn) conn.closeServer();
					return;
				}
				var list = '';
				if(!flag){
					if(!isDirectory){
						_transmit(path.basename(target) + '\r\n');
						return;
					}
					fs.readdir(target , function(err,files){
						if(err){
							debugLog("Got error: " + err.message );
							session.reply('550');
							if(conn) conn.closeServer();
							return;
						}else{
							for( var i in files){
								if(!files[i].match(/^\./))
										list += files[i] + '\r\n';
							}
							_transmit(list);
							return;
						}
					});
				}else{
					acl.getAclOwners(aclDirectory,function(rcAcl){
						try{
							_transmit(isDirectory
								? getDirectoryListSync(target, rcAcl)
								: getFileListSync(target, rcAcl));
							return;
						}catch(e){
							debugLog("Got error: " + e.message );
							session.reply('550');
							if(conn) conn.closeServer();
							return;
						}
					});
				}
			});
		});

		function _transmit(list){
			if(!list) list = '\r\n';
			var reader = new TextReader(list);

			if(conn) { /* if passive mode */
				conn.transmitPasv(reader,function(replyCode, branch){
					session.reply(replyCode, branch);
				});
			}else{
				session.createDataConnection(false).transmit(reader,
											function(replyCode, branch){
					session.reply(replyCode, branch);
				});
			}

		}

	}
	/* DELE */
	onDele(session,param){
		var self = session.commands;
		if(!self.checkLogin(session)) return;

        /* open file */
		var conn = session.getConnection();

		var deleFile = self.resolvePath(param, session.pwd,
												session.pathRoot);
		/* check access control list */
		acl.checkAcl(path.dirname(deleFile), session.user, function(rwx){
			if(rwx.search(/w/) == -1) {
				session.reply(550, 2);
				return;
			}
			fs.unlink(deleFile,function(e){
				if(e){
					session.reply(550, 1);
					return;
				}
				session.reply(250, 0);
				return;
			});
		});
	}
	/* MKD */
	onMkd(session, param){
		var self = session.commands;
		if(!self.checkLogin(session)) return;

		/* Read directory */
		var conn = session.getConnection();

		var directory = self.resolvePath(param, session.pwd,
												session.pathRoot);
		/* check access control list */
		acl.checkAcl(path.dirname(directory), session.user, function(rwx){
			if(rwx.search(/w/) == -1) {
				session.reply(550, 2);
				return;
			}
			try{
				acl.mkdirAclSync(directory, session.user);
			}catch(e){
				debugLog('Cannot create directory. ' + e.message);
				session.reply(550, 1);
				return;
			}
			var displayPath = 
					 session.commands.chrootPath(directory, session.pathRoot);
			session.reply(257, 0, [ '\"' + displayPath + '\"' ]);

		});

	}
	/* RMD */
	onRmd(session, param){
		var self = session.commands;
		if(!self.checkLogin(session)) return;

		/* Read directory */
		var conn = session.getConnection();

		var directory = self.resolvePath(param, session.pwd,
												session.pathRoot);
		/* check access control list */
		acl.checkAcl(directory, session.user, function(rwx){
			if(rwx.search(/w/) == -1) {
				session.reply(550, 2);
				return;
			}
			try{
				acl.rmdirAclSync(directory, session.user);
			}catch(e){
				debugLog('Cannot remove directory. ' + e.message);
				session.reply(550, 1);
				return;
			}
			session.reply(250, 0);
		});
	}
	/* TYPE 
	 *
	 * always in ascii mode for LIST,NLST.
	 * always in binary mode for RETR,STOR.
	 * so always reply 200.
	**/
	onType(session, param){
		session.reply(200);
	}
	/* SYST */
	onSyst(session){
		session.reply(215, 0, [session.sysType]);
	}
	/* NOOP */
	onNoop(session, param){
		session.reply(200);
	}
	/* PWD  */
	onPwd(session){
		var self = session.commands;
		if(!self.checkLogin(session)) return;

		var displayPath = 
			session.commands.chrootPath(session.pwd, session.pathRoot);
		session.reply(257, 1, [ '\"' + displayPath + '\"' ] );
	}
	/* CWD  */
	onCwd(session, param){
		var self = session.commands;
		if(!self.checkLogin(session)) return;

		var chPath = self.resolvePath(param, session.pwd,
											session.pathRoot);
		/* check access control list */
		acl.checkAcl(chPath, session.user, function(rwx){
			if(rwx.search(/r/) == -1) {
				session.reply(550, 2);
				return;
			}
			fs.readdir(chPath , function(err,files){
				if(err){
					debugLog("No such directory: " + err.message );
					session.reply(521, 1);
					return;
				}

				session.pwd = chPath;
				debugLog('session.pwd = ' + chPath);
				var displayPath = 
						session.commands.chrootPath(chPath, session.pathRoot);
			 	session.reply(200, 4, [ '\"' + displayPath + '\"' ]);

			});
		});
	}
	/* CDUP */
	onCdup(session){
		var self = session.commands;
		if(!self.checkLogin(session)) return;

		var cdup = '..';
		if(session.pwd === session.pathRoot) cdup = '';
		self.onCwd(session, cdup);
	}
	/* AUTH(TLS) */
	onAuth(session, param){
		if(String(param || '').match(/^tls$/i)){
			session.holdCommand = true;
			session.commandQueue = [];
			session.emit('preparetls');
			session.reply(234, 0,['TLS']);
			session.tlsSocket = new tls.TLSSocket(session.socket, {
				isServer: true,
				secureContext: cred
			});
			var handshakeTimer = setTimeout(function(){
				session.tlsSocket.destroy(new Error('TLS handshake timed out'));
			}, 30000);
			session.tlsSocket.on('secure',function(){
				clearTimeout(handshakeTimer);
				debugLog('TLS negotiation completed.');
				session.enterTls();
			});
			session.tlsSocket.on('error', function(error){
				clearTimeout(handshakeTimer);
				debugLog('TLS negotiation failed: ' + error.message);
			});
			return;
		}
		session.reply(504);
	}
	/* PBSZ */
	onPbsz(session, param){
		if(session.isTls && String(param || '').match(/^0$/i)) {
			session.reply(200);
			return;
		}
		if(session.isTls){
			session.reply(501);
			return;
		}
		session.reply(503, 3);
	}
	/* PROT */
	onProt(session, param){
		if(session.isTls && String(param || '').match(/^p$/i)) {
			session.dataTls = true;
			session.reply(200);
			return;
		}
		if(session.isTls && String(param || '').match(/^c$/i)) {
			session.dataTls = false;
			session.reply(200);
			return;
		}
		if(session.isTls) { 
			session.reply(501);
			return;
		}
		session.reply(503, 3);
	}
	/* FEAT */
	onFeat(session) {
		session.reply(211, 1);
	}
	/* OPTS */
	onOpts(session, param){
		/* always in utf8 mode */
		var q = String(param || '').split(' ');
		if(q[0] && q[0].match(/utf8/i)){
			if(q[1] && q[1].match(/on/i)){
				session.reply(200);
				return;
			}
			session.reply(501);
			return;
		}
		session.reply(504);
	}
	/* utilities */
	checkLogin(session){
		if(!session.login)  { 
			session.reply(530);
		    return false;
		}
		return true;
	}
	checkEpsvAll(session){
		if(session.epsvAll) {
			session.reply(503, 1); 
			return true;
		}
		return false;
	}
	resolvePath(input, pwd, pathRoot){
		return safePath.resolveWithinRoot(pathRoot, pwd, input);
	}
	chrootPath(targetPath, rootPath){
		var r =  targetPath;
		/* for windows '\' -> '\\' */
		var re = new RegExp('^' + rootPath.replace(/\\/g,'\\\\'));
		debugLog(re);
		r = r.replace(re,'');
		if(r === '') r = '/';
		r = r.replace(/\\/g,'/'); /* for windows '\' -> '/' */
		debugLog('chroot path: ' + targetPath + ' -> ' + r);
		return r;
	}
	parseExtensions(cmd){ /* rfc 2428 */
		var p = String(cmd || '').split('|');
		if (p.length == 5)
			return {'af' : p[1], 'addr' : p[2], 'port' : Number(p[3])};
		else return {'af' : 0, 'addr' : 0, 'port' : 0}; /* parse error */
	}

}

class FtpDataConnection extends emitter {
	constructor(addr, port, opt){
		super();
		opt = opt || {};
		this.remoteAddr = addr;
		this.remotePort = port;
		this.isPasv = Boolean(opt['isPasv']);
		this.isTls = Boolean(opt['isTls']);
		this.af = opt['af'] || 1;
		this.serverAddr = opt['addr'] || '0.0.0.0';
		this.rangePort = opt['rangePort'] || {min: 30001, max: 39999};
		this.serverPort = this.isPasv ? this.randPort() : 0;
		this.timeoutMs = opt['timeoutMs'] || 30000;
		this.pasvServer = undefined;
		this.pasvClient = undefined;
		this.state = this.isPasv ? 'idle' : 'connecting';
	}

	transmit(reader, cbReply){
		var self = this;
		var terminal = this.onceTerminal(cbReply);
		cbReply(150);
		this.connectActive(function(error, socket){
			if(error){
				reader.destroy();
				return terminal(425, error);
			}
			self.runPipeline(reader, socket, terminal);
		});
	}

	receive(writer, cbReply){
		var self = this;
		var terminal = this.onceTerminal(cbReply);
		cbReply(150);
		this.connectActive(function(error, socket){
			if(error){
				writer.destroy();
				return terminal(425, error);
			}
			self.runPipeline(socket, writer, terminal);
		});
	}

	transmitPasv(reader, cbReply){
		var self = this;
		var terminal = this.onceTerminal(cbReply);
		cbReply(this.pasvClient ? 125 : 150);
		this.waitForPassiveClient(function(error, socket){
			if(error){
				reader.destroy();
				return terminal(425, error);
			}
			self.runPipeline(reader, socket, function(code, pipelineError){
				self.finishPassive();
				terminal(code, pipelineError);
			});
		});
	}

	receivePasv(writer, cbReply){
		var self = this;
		var terminal = this.onceTerminal(cbReply);
		cbReply(this.pasvClient ? 125 : 150);
		this.waitForPassiveClient(function(error, socket){
			if(error){
				writer.destroy();
				return terminal(425, error);
			}
			self.runPipeline(socket, writer, function(code, pipelineError){
				self.finishPassive();
				terminal(code, pipelineError);
			});
		});
	}

	connectActive(callback){
		var self = this;
		var completed = false;
		var socket = net.connect(this.remotePort, this.remoteAddr);
		var timer = setTimeout(function(){
			finish(new Error('Active data connection timed out'));
			socket.destroy();
		}, this.timeoutMs);
		function finish(error, connectedSocket){
			if(completed) return;
			completed = true;
			clearTimeout(timer);
			callback(error, connectedSocket);
		}
		socket.once('error', finish);
		socket.once('connect', function(){
			socket.removeListener('error', finish);
			socket.setTimeout(self.timeoutMs, function(){
				socket.destroy(new Error('Active data connection became idle'));
			});
			self.activeClient = socket;
			self.wrapTls(socket, function(error, connectedSocket){
				if(!error) self.activeClient = connectedSocket;
				finish(error, connectedSocket);
			});
		});
	}

	createServer(){
		var self = this;
		this.pasvServer = net.createServer(function(socket){
			if(networkPolicy.normalizeAddress(socket.remoteAddress) !==
				networkPolicy.normalizeAddress(self.remoteAddr) || self.pasvClient){
				socket.destroy();
				return;
			}
			self.stopListening();
			socket.setTimeout(self.timeoutMs, function(){
				socket.destroy(new Error('Passive data connection became idle'));
			});
			self.wrapTls(socket, function(error, connectedSocket){
				if(error){
					self.emit('connectionError', error);
					return;
				}
				self.pasvClient = connectedSocket;
				self.state = 'connected';
				self.emit('connect', connectedSocket);
			});
		});
	}

	listenServer(callback, attempts){
		var self = this;
		var remaining = attempts || 10;
		this.state = 'listening';
		function attempt(){
			function onError(error){
				self.pasvServer.removeListener('listening', onListening);
				if(error.code === 'EADDRINUSE' && remaining > 1){
					remaining--;
					self.serverPort = self.randPort();
					setImmediate(attempt);
					return;
				}
				self.state = 'failed';
				callback(error);
			}
			function onListening(){
				self.pasvServer.removeListener('error', onError);
				var address = self.pasvServer.address();
				self.serverPort = address.port;
				callback(undefined, address);
			}
			self.pasvServer.once('error', onError);
			self.pasvServer.once('listening', onListening);
			self.pasvServer.listen(self.serverPort, self.serverAddr);
		}
		attempt();
	}

	waitForPassiveClient(callback){
		var self = this;
		if(this.pasvClient){
			callback(undefined, this.pasvClient);
			return;
		}
		var completed = false;
		var timer = setTimeout(function(){
			finish(new Error('Passive data connection timed out'));
			self.closeServer();
		}, this.timeoutMs);
		function finish(error, socket){
			if(completed) return;
			completed = true;
			clearTimeout(timer);
			self.removeListener('connect', onConnect);
			self.removeListener('connectionError', onError);
			callback(error, socket);
		}
		function onConnect(socket){ finish(undefined, socket); }
		function onError(error){ finish(error); }
		this.once('connect', onConnect);
		this.once('connectionError', onError);
	}

	wrapTls(socket, callback){
		if(!this.isTls){
			callback(undefined, socket);
			return;
		}
		var completed = false;
		var secureSocket = new tls.TLSSocket(socket, {
			isServer: true,
			secureContext: cred
		});
		var timer = setTimeout(function(){
			secureSocket.destroy(new Error('TLS data handshake timed out'));
		}, this.timeoutMs);
		function finish(error){
			if(completed) return;
			completed = true;
			clearTimeout(timer);
			callback(error, error ? undefined : secureSocket);
		}
		secureSocket.once('secure', function(){ finish(); });
		secureSocket.once('error', function(error){
			finish(error);
		});
	}

	runPipeline(source, destination, callback){
		var self = this;
		this.state = 'transferring';
		pipeline(source, destination, function(error){
			self.activeClient = undefined;
			self.state = error ? 'failed' : 'completed';
			callback(error ? 426 : 226, error);
		});
	}

	onceTerminal(callback){
		var completed = false;
		return function(code, error){
			if(completed) return;
			completed = true;
			if(error) debugLog('Data transfer failed: ' + error.message);
			callback(code, undefined, error);
		};
	}

	stopListening(){
		if(this.pasvServer && this.pasvServer.listening){
			this.pasvServer.close(function(){});
		}
	}

	finishPassive(){
		this.stopListening();
		this.pasvClient = undefined;
		this.isPasv = false;
		this.state = 'completed';
	}

	closeServer(){
		if(this.isPasv && !this.pasvClient){
			this.emit('connectionError', new Error('Passive data connection closed'));
		}
		this.stopListening();
		if(this.pasvClient && !this.pasvClient.destroyed){
			this.pasvClient.destroy();
		}
		if(this.activeClient && !this.activeClient.destroyed){
			this.activeClient.destroy();
		}
		this.pasvClient = undefined;
		this.activeClient = undefined;
		this.isPasv = false;
		this.state = 'closed';
	}

	randPort(){
		return Math.floor(Math.random() *
			(this.rangePort['max'] - this.rangePort['min'] + 1)) +
			this.rangePort['min'];
	}
}

class FtpSession extends emitter {
	constructor(_socket, opt){
		super();
		/* Logger */
		if(opt && 'pathLog' in opt) {
			var writer = fs.createWriteStream(opt['pathLog'],
											  { flags: 'a',
  											    encoding: null,
  											    mode: parseInt("0644",8) });

			this.logger = new Logger(this, writer, opt['logLevel'],
											  			opt['logFormat']);
		}

		this.socket = _socket;
		this.clrSocket = this.socket;
		this.tlsSocket = undefined;
		this.isTls  = false;
		this.dataTls = false;
		this.controlParser = new ftpControl.FtpControlParser();
		this.commandQueue = [];
		this.commandInFlight = false;
		this.closing = false;
		this.holdCommand = false;
		this.user	= '';
		this.login  = false;
		if(opt && 'pathRoot' in opt)
			this.pathRoot = opt['pathRoot'];
		else this.pathRoot = '';
		this.pathRoot = path.resolve(this.pathRoot);
		this.pwd = this.pathRoot;
		this.epsvAll = false;
		/* active mode */
		this.af = 1;
		this.activeAddress = this.socket.remoteAddress;
		var ipv = this.detectAddress(this.socket.remoteAddress);
		if(ipv === 6) {	this.af = 2; }
		if(ipv === 4.6) {
		  this.activeAddress = this.trimIPv4MapAddr(this.socket.remoteAddress);
		}
		this.activePort = DEFAULT_DATA_PORT;
		/* passive mode */
		this.pasvConnection =undefined;
		this.activeDataConnection = undefined;
		this.dataConnectionTimeoutMs = opt && opt['dataConnectionTimeoutMs'];
		this.passivePortRange = opt && opt['passivePortRange'];
		this.cleanedUp = false;
		/* Command Interpreter */
		this.commands = new FtpCommandInterpreter({
			allowAnonymous: opt && opt['allowAnonymous']
		});
		if(opt && 'sysType' in opt)
			this.sysType = opt['sysType'];
		else this.sysType = os.type();

		var self = this;
		this.socket.on('error',function(e){
			debugLog('Got error: ' + e.message);
			self.onCleanUp();
		});

		this.socket.on('close',function(){
			self.onCleanUp();
		});

		this.commands.on('quit', function(){
			self.closing = true;
			self.commandQueue = [];
			self.reply(221);
			self.socket.end();
		});

		debugLog('Ftp session started. ');
		debugLog('  remoteAddress = ' +this.socket.remoteAddress);
		debugLog('  activeAddress = ' +this.activeAddress);
		debugLog('  rootPath ='  + this.pathRoot);
		debugLog('  pwd = ' +this.pwd);
		
		self.emit('log', 1, 'Ftp session started',
			self.activeAddress, self.user);
	}

	onCleanUp(){
		if(this.cleanedUp) return;
		this.cleanedUp = true;
		this.closing = true;
		this.commandQueue = [];
		debugLog('Session has been closed. clean up.');
		this.emit('log', 1, 'Ftp session ended' ,
						this.activeAddress, this.user);
		if(this.pasvConnection) {
			this.pasvConnection.closeServer();
		}
		if(this.activeDataConnection) {
			this.activeDataConnection.closeServer();
		}
		if(this.logger) this.logger.close();
	}

	shutdown(){
		this.onCleanUp();
		if(this.socket && !this.socket.destroyed){
			this.socket.end('421 Service shutting down.\r\n');
		}
	}

	parseClientReq(chunk) {
		var lines;
		try {
			lines = this.controlParser.push(chunk);
		} catch (e) {
			debugLog(e.message);
			this.closing = true;
			this.socket.end('421 FTP control input exceeded its limit.\r\n');
			return;
		}
		for(var i = 0; i < lines.length; i++) {
			this.commandQueue.push(lines[i]);
		}
		if(this.commandQueue.length > 100) {
			this.closing = true;
			this.commandQueue = [];
			this.socket.end('421 Too many queued FTP commands.\r\n');
			return;
		}
		this.processNextCommand();
	}

	processNextCommand(){
		if(this.commandInFlight || this.closing || this.commandQueue.length === 0) return;
		var line = this.commandQueue.shift();
		var logLine = ftpControl.redactCommandLine(line);
		debugLog('parseClientReq: ' + logLine);
		this.emit('log', 3, logLine, this.activeAddress, this.user);
		var parsed = ftpControl.parseCommandLine(line);
		this.commandInFlight = true;
		if(!parsed) {
			this.reply(500);
			return;
		}
		this.dispatchProccess(parsed.command, parsed.parameter);
	}
	
	dispatchProccess(_command, _param){
		for(var cmd in this.commands.list) {
			if(_command.search(new RegExp('^' + cmd, 'i')) != -1 &&
											this.commands.list[cmd]) {
				try {
					this.commands.list[cmd](this, _param);
				} catch (e) {
					if (e && e.code === 'ERR_PATH_OUTSIDE_ROOT') {
						debugLog(e.message);
						this.reply(550, 2);
						return;
					}
					throw e;
				}
				return;
			}
		}

		/* NOT IMPLEMENTTED */
		this.reply(502);
	}

	reply(code, branch, args) {
		if(this.cleanedUp) return;
		var x = 0;
		(branch) ? x = code*100 + branch : x = code;

		var re = /\%[ds]/;
		var replyStr = REPLY_CODES[x];
		if(args){
			for(var i in args){
				replyStr = replyStr.replace(re, args[i]);
			}
		}
		if(REPLY_CODES[x].match(/\r\n/)){
			this.socket.write(code + "-" + replyStr + 
							  code + " END\r\n");
		}else{
			this.socket.write(code + " " + replyStr + "\r\n");
		}
		this.emit('log', 3, code + " " + 
						replyStr.replace(/\r\n/g,'[CRCF]'),
							this.activeAddress, this.user);
		if(Number(code) >= 200 && this.commandInFlight && !this.holdCommand) {
			this.commandInFlight = false;
			var self = this;
			setImmediate(function(){ self.processNextCommand(); });
		}
		return;

	}
	/* Passive mode */
	isPasv(){
		if(this.pasvConnection && this.pasvConnection.isPasv) return true;
		return false;
	}
	enterPasv(cbfunc){
		if(!this.isPasv())  { 
			this.createDataConnection(true);		
		}
		cbfunc(this.pasvConnection);
	}
	exitPasv(cbfunc){
		this.pasvConnection.closeServer();
		this.pasvConnection = undefined;
	}
	createDataConnection(isPasv){
		var self = this;
		var opt = {'isPasv': isPasv ,
		           'isTls': this.dataTls,
		           'timeoutMs': this.dataConnectionTimeoutMs,
		           'rangePort': this.passivePortRange};
		if(this.af === 2 && this.detectAddress(this.socket.localAddress) > 4 ) {
			opt['af'] = 2;
			opt['addr'] = this.socket.localAddress;
		}else {
			opt['af'] = 1;
			opt['addr'] = this.trimIPv4MapAddr(this.socket.localAddress);
		} 
		
		var conn = new FtpDataConnection(this.activeAddress, 
													this.activePort, opt);
		
		if(isPasv) {
			this.pasvConnection = conn;
			this.pasvConnection.createServer();
		}
		else {
			this.activeDataConnection = conn;
		}
		/* event triggered */
		conn.on('stored',function(user,fname,bytes){
			self.emit('stored', user, fname, bytes);
		});
		return conn;
	}
	getConnection(){ 
		if(this.isPasv()) return this.pasvConnection;
		return undefined;
	}
	/* TLS */
	enterTls(){
		this.socket = this.tlsSocket;
		this.emit('starttls',this.tlsSocket);
		this.isTls = true;
		this.holdCommand = false;
		if(this.commandInFlight){
			this.commandInFlight = false;
			var self = this;
			setImmediate(function(){ self.processNextCommand(); });
		}
	}
	/* XXX */
	trimIPv4MapAddr(mapAddr){
		var x = this.detectAddress(mapAddr);
		if( x === 4.6) return mapAddr.split(':').pop();
		if( x === 4) return mapAddr;
		return '0.0.0.0';
	}
	splitIPv4Addr(ipAddr){
		if(this.detectAddress(ipAddr) === 4) return ipAddr.split('.');
		return [0, 0, 0, 0];
	}
	detectAddress(ipAddr){
		var reV4  = /^[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}$/;
		var reMap = 
			/^[0-9a-fA-F:]+:[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}$/;
		var reV6  = /^[0-9a-fA-F:]+$/;
		if(ipAddr.match(reV4)) return 4;
		if(ipAddr.match(reMap)) return 4.6;
		if(ipAddr.match(reV6)) return 6;
		return 0;
	}
}


var sessions = new Set();

function connectionListener(socket){
	debugLog('connect from client.');
	var session = new FtpSession(socket, optGlobal);
	sessions.add(session);

	session.on('stored',function(user, fname, bytes){
		debugLog('By ' + user + ', '+ fname +
					 ' has been stored. File size: ' + bytes + 'bytes');
		setImmediate(function() {
			uploadEventBus.publish({ user: user, path: fname, bytes: bytes });
		});
	});

	function soketOnData(chunk){
		session.parseClientReq(chunk);
	}
	session.on('preparetls',function(){
		socket.removeListener('data', soketOnData);
	});
	session.on('starttls',function(tlsSocket){
		tlsSocket.on('data', soketOnData);
	});

	session.reply(220);

	socket.on('data', soketOnData);
	socket.on('end',function(){
		debugLog(socket.remoteAddress + ' closed connection.');
	});
	socket.on('close',function(){
		sessions.delete(session);
	});
}


var server = net.createServer(connectionListener);
var triedAlternativePort = false;
ctrlPort = ctrlPort ? ctrlPort : DEFAULT_CTRL_PORT;
server.listen(ctrlPort);

server.on('listening',function(){
	debugLog('ftp server has started. listening on ' + 
						server.address()['port']);
});
server.on('error',function(e){
		console.error('Error: Cannot listen on port ' + ctrlPort + ': ' + e.message);
		if(!triedAlternativePort && ctrlPort !== ALT_CTRL_PORT){
			triedAlternativePort = true;
			ctrlPort = ALT_CTRL_PORT;
			console.error('       Trying alternative port ' + ALT_CTRL_PORT + '.');
			server.listen(ALT_CTRL_PORT);
			return;
		}
		process.exitCode = 1;
})

var shuttingDown = false;
function shutdown(){
	if(shuttingDown) return;
	shuttingDown = true;
	server.close();
	for(var session of sessions){
		session.shutdown();
	}
}
process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);
